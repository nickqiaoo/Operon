import { randomUUID } from 'node:crypto'
import {
  chooseApprovalOption,
  type ApprovalOption,
  type ApprovalSubject,
  type PermissionDecision,
  type RuntimeStreamPart,
  type RuntimeTextStreamPart,
} from '@operon/agent-runtime'
import {
  alwaysApproveComputerUseApp,
  approveComputerUseInChat,
  isComputerUseAppAlwaysApproved,
  isComputerUseAppBlocked,
  isComputerUseApprovedInChat,
  isComputerUseCapability,
  isComputerUseCapabilityAlwaysApproved,
  setComputerUseCapabilityApproved,
  type ComputerUseCapability,
} from '../computer-use-config.js'

export interface HostElicitationRequest {
  message: string
  form?: boolean
  /** Host-only validation runs synchronously before consuming the approval. */
  acceptAnswers?: (answers: Record<string, unknown> | undefined) => boolean
  meta?: unknown
}

export interface HostElicitationResult {
  action: 'accept' | 'decline' | 'cancel'
  content?: {
    answers?: Record<string, unknown>
    persist?: 'session' | 'always'
    source?: 'computer-use-persisted-state'
  }
  _meta?: {
    persist?: 'session' | 'always'
    site_write_confirmed?: boolean
    approvals_reviewer?: 'auto_review' | 'guardian_subagent'
  }
}

type StreamSink = (part: RuntimeTextStreamPart) => void
type ToolCallPart = Extract<RuntimeTextStreamPart, { type: 'tool-call' }>

interface StreamBinding {
  token: symbol
  emit: StreamSink
  activeToolCalls: Map<string, ToolCallPart>
}

interface PendingApproval {
  chatId: number
  toolCallId: string
  emit: StreamSink
  request: HostElicitationRequest
  resolve: (result: HostElicitationResult) => void
  /**
   * Set only when the card was synthesized here. A provider-owned call closes
   * itself when the tool returns; a synthesized one has no such owner, so the
   * decision has to close it or it stays "waiting for approval" forever.
   */
  synthesized?: ToolCallPart
}

const streams = new Map<number, StreamBinding>()
const pending = new Map<string, PendingApproval>()

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/**
 * A Computer Use approval request, recognised by its metadata. Two kinds: one
 * app (`tool_params.app`, a bundle id) or one cross-app capability such as a
 * whole-screen capture (`tool_params.capability`), which no app approval covers.
 */
type ComputerUseApproval = {
  /** Key stored for the conversation, namespaced so an app and a capability never collide. */
  key: string
  allowSession: boolean
  allowAlways: boolean
} & ({ kind: 'app'; app: string } | { kind: 'capability'; capability: ComputerUseCapability })

function computerUseApproval(request: HostElicitationRequest): ComputerUseApproval | undefined {
  const meta = asRecord(request.meta)
  if (meta?.connector_id !== 'computer-use') return undefined

  const persistence = Array.isArray(meta.persist)
    ? meta.persist.filter((value): value is string => typeof value === 'string')
    : []
  const allow = {
    allowSession: persistence.includes('session'),
    allowAlways: persistence.includes('always'),
  }

  const toolParams = asRecord(meta.tool_params)
  const app = typeof toolParams?.app === 'string' ? toolParams.app.trim() : ''
  if (app) return { kind: 'app', app, key: `app:${app.toLowerCase()}`, ...allow }
  const capability = toolParams?.capability
  if (isComputerUseCapability(capability)) {
    return { kind: 'capability', capability, key: `capability:${capability}`, ...allow }
  }
  return undefined
}

function isAlwaysApproved(approval: ComputerUseApproval): boolean {
  return approval.kind === 'app'
    ? isComputerUseAppAlwaysApproved(approval.app)
    : isComputerUseCapabilityAlwaysApproved(approval.capability)
}

/**
 * Answer from standing decisions without asking.
 *
 * A Settings block comes first and beats every approval, session or always.
 * This is where the block list is enforced: every Operon conversation asks
 * through here. An operon_cua_repl session with no conversation behind it asks its MCP
 * client instead, which fails closed when the client cannot ask.
 */
export function cachedComputerUseApproval(
  chatId: number,
  request: HostElicitationRequest,
): HostElicitationResult | undefined {
  const approval = computerUseApproval(request)
  if (!approval) return undefined

  if (approval.kind === 'app' && isComputerUseAppBlocked(approval.app)) {
    return { action: 'decline' }
  }

  const sessionApproved = approval.allowSession && isComputerUseApprovedInChat(chatId, approval.key)
  const alwaysApproved = approval.allowAlways && isAlwaysApproved(approval)
  if (!sessionApproved && !alwaysApproved) return undefined

  return {
    action: 'accept',
    content: { source: 'computer-use-persisted-state' },
    _meta: { persist: alwaysApproved ? 'always' : 'session' },
  }
}

export function rememberComputerUseApproval(
  chatId: number,
  request: HostElicitationRequest,
  persist: 'session' | 'always',
): void {
  const approval = computerUseApproval(request)
  if (!approval || !approval.allowSession) return

  // One or the other: a conversation copy of an "always" would outlive its
  // removal in Settings.
  if (persist !== 'always' || !approval.allowAlways) {
    approveComputerUseInChat(chatId, approval.key)
    return
  }
  if (approval.kind === 'app') alwaysApproveComputerUseApp(approval.app)
  else setComputerUseCapabilityApproved(approval.capability, true)
}

const DISPATCH_PREFIX = 'dispatch:'
const SITE_WRITE_PREFIX = 'site-write:'
const CREATOR_PREFIX = 'app-creator:'

export function isHostOnlyApproval(id: string): boolean {
  return id.startsWith(DISPATCH_PREFIX) || id.startsWith(SITE_WRITE_PREFIX) || id.startsWith(CREATOR_PREFIX)
}

const HOST_ONCE = 'allow-once'
const HOST_SESSION = 'allow-session'
const HOST_ALWAYS = 'allow-always'
const HOST_REJECT = 'reject'

/**
 * A host prompt's options, from what the asker says it can remember (`persist`
 * in its metadata): with `session`, Allow lasts the conversation; with `always`,
 * an "always" is offered and handed back as `persist: 'always'` for the asker to
 * keep — Computer Use keeps it in Settings › Computer Use, where it can be
 * revoked. An asker that names neither gets Allow and Deny. Forms are questions,
 * not approvals, and get none.
 */
export function hostApprovalOptions(request: HostElicitationRequest): ApprovalOption[] {
  const computerUse = computerUseApproval(request)
  const persistence = asRecord(request.meta)?.tool_name === 'confirm_site_write' ? [] : persistenceOf(request)
  const allowSession = computerUse ? computerUse.allowSession : persistence.includes('session')
  const allowAlways = computerUse ? computerUse.allowAlways : persistence.includes('always')
  const subject = approvalSubject(request)
  const covers = subject?.app?.name ?? (computerUse?.kind === 'capability' ? computerUse.capability : ruleOf(request))
  const rule = covers ? { rule: covers } : {}
  return [
    allowSession
      ? { id: HOST_SESSION, tone: 'allow', scope: 'session', ...rule }
      : { id: HOST_ONCE, tone: 'allow', scope: 'once' },
    ...(allowAlways
      ? [
          {
            id: HOST_ALWAYS,
            tone: 'allow',
            scope: 'user',
            ...rule,
            ...(computerUse ? { savedTo: 'Settings › Computer Use' } : {}),
          } satisfies ApprovalOption,
        ]
      : []),
    { id: HOST_REJECT, tone: 'reject' },
  ]
}

function persistenceOf(request: HostElicitationRequest): string[] {
  const persist = asRecord(request.meta)?.persist
  // The elicitation convention allows one scope as a bare string.
  if (typeof persist === 'string') return [persist]
  return Array.isArray(persist) ? persist.filter((value): value is string => typeof value === 'string') : []
}

/** What a lasting allow covers, when the parameters name it (a browser origin). */
function ruleOf(request: HostElicitationRequest): string | undefined {
  const params = asRecord(asRecord(request.meta)?.tool_params)
  const subject = params?.origin ?? params?.app
  return typeof subject === 'string' && subject ? subject : undefined
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

/** What a Browser or Computer Use prompt asks about; other askers' cards speak for themselves. */
export function approvalSubject(request: HostElicitationRequest): ApprovalSubject | undefined {
  const meta = asRecord(request.meta)
  if (meta?.connector_id === 'app-creator')
    return { kind: 'other', message: request.message, detail: text(meta.subtitle) }
  if (meta?.connector_id !== 'computer-use' && meta?.connector_id !== 'browser-use') return undefined
  const params = asRecord(meta.tool_params)
  const detail = text(meta.subtitle)
  const base = { message: request.message, ...(detail ? { detail } : {}) }

  const app = text(params?.app)
  if (meta.connector_id === 'computer-use') {
    if (!app) return { kind: 'other', ...base }
    const display: unknown = Array.isArray(meta.tool_params_display) ? meta.tool_params_display[0] : undefined
    return { kind: 'app', ...base, app: { id: app, name: text(asRecord(display)?.value) ?? app } }
  }
  if (meta.sensitive_data === 'browsing_history') return { kind: 'history', ...base }
  const origin = text(meta.origin)
  if (!origin) return { kind: 'other', ...base }
  const kind =
    meta.file_transfer === 'upload' || meta.file_transfer === 'download'
      ? meta.file_transfer
      : meta.tool_name === 'access_browser_origin'
        ? 'site'
        : 'other'
  return { kind, ...base, origin }
}

function isOperonReplToolCall(call: ToolCallPart): boolean {
  if (call.toolName.toLowerCase().includes('operon_cua_repl')) return true
  const input = asRecord(call.input)
  const delegatedName = input?.tool_name ?? input?.toolName
  return typeof delegatedName === 'string' && delegatedName.toLowerCase().includes('operon_cua_repl')
}

function approvalToolCall(stream: StreamBinding): ToolCallPart | undefined {
  const active = [...stream.activeToolCalls.values()]
  for (let index = active.length - 1; index >= 0; index -= 1) {
    if (isOperonReplToolCall(active[index])) return active[index]
  }
  return active.at(-1)
}

/**
 * Build a self-describing tool call when no provider call is available to host
 * the approval.
 *
 * This is the normal case, not an edge case. Browser/Computer Use ask from
 * inside operon_cua_repl while the outer tool is still running, and providers only
 * emit `tool-call` once that tool finishes (see the claude builder's
 * `emitToolCall` call sites). Waiting for a host would deadlock: the tool
 * cannot finish until the approval resolves.
 *
 * The elicitation's own metadata is richer than the outer call anyway — the
 * user is deciding about `access_browser_origin`, not about "operon_cua_repl is
 * running some JS" — so the synthesized card reads better than the host it
 * replaces. Mirrors what the codex emitter already does when an approval
 * arrives without a matching emitted call.
 */
function synthesizeToolCall(approvalId: string, request: HostElicitationRequest): ToolCallPart {
  const meta = asRecord(request.meta)
  const toolName =
    [meta?.tool_name, meta?.connector_id].find(
      (value): value is string => typeof value === 'string' && value.length > 0,
    ) ?? 'permission-request'
  const params = asRecord(meta?.tool_params) ?? {}

  return {
    type: 'tool-call',
    toolCallId: approvalId,
    toolName,
    input: params,
    providerExecuted: true,
    dynamic: true,
  } as ToolCallPart
}

function cancelPendingForChat(chatId: number): void {
  for (const [approvalId, approval] of pending) {
    if (approval.chatId !== chatId) continue
    pending.delete(approvalId)
    approval.resolve({ action: 'cancel' })
  }
}

/**
 * Attach the active agent-turn stream for one chat.
 *
 * Browser/Computer Use permissions originate inside operon_cua_repl, outside the
 * provider's own stream. Injecting them here keeps one provider-independent UI
 * path and also lets mobile/IM consumers observe the same approval parts.
 */
export function attachHostApprovalStream(chatId: number, emit: StreamSink): () => void {
  const token = Symbol(`host-approval-${chatId}`)
  const previous = streams.get(chatId)
  if (previous) cancelPendingForChat(chatId)
  streams.set(chatId, { token, emit, activeToolCalls: new Map() })

  return () => {
    if (streams.get(chatId)?.token !== token) return
    streams.delete(chatId)
    cancelPendingForChat(chatId)
  }
}

/**
 * Keep the host bridge correlated with provider-owned tool calls.
 *
 * Browser/Computer Use asks for approval from inside operon_cua_repl, after the outer
 * provider tool has started. The elicitation itself therefore has no provider
 * toolCallId. Tracking the still-running calls lets the approval update that
 * existing card instead of synthesizing a second "permission" tool card.
 */
export function observeHostApprovalStreamPart(chatId: number, part: RuntimeStreamPart): void {
  const stream = streams.get(chatId)
  if (!stream) return

  if (part.type === 'tool-call') {
    stream.activeToolCalls.set(part.toolCallId, part)
    return
  }

  if (
    part.type === 'tool-error' ||
    part.type === 'tool-output-denied' ||
    (part.type === 'tool-result' && !part.preliminary)
  ) {
    stream.activeToolCalls.delete(part.toolCallId)
    return
  }

  if (part.type === 'finish' || part.type === 'abort') {
    stream.activeToolCalls.clear()
  }
}

/**
 * Ask the Operon host UI instead of relying on an external MCP client's optional
 * `elicitation/create` support.
 */
export function requestHostElicitation(
  chatId: number,
  request: HostElicitationRequest,
): Promise<HostElicitationResult> {
  const cached = cachedComputerUseApproval(chatId, request)
  if (cached) return Promise.resolve(cached)

  const stream = streams.get(chatId)
  if (!stream) return Promise.resolve({ action: 'cancel' })

  const siteWrite = asRecord(request.meta)?.tool_name === 'confirm_site_write'
  const creator = asRecord(request.meta)?.connector_id === 'app-creator'
  const prefix = creator ? CREATOR_PREFIX : siteWrite ? SITE_WRITE_PREFIX : request.acceptAnswers ? DISPATCH_PREFIX : ''
  const approvalId = prefix + randomUUID()
  // Prefer the owning provider call so the approval updates that existing card.
  // When there is none, stand the request up on its own rather than failing
  // closed — an unanswerable prompt reads to the user as "denied" for a
  // decision they were never shown.
  // A site write needs its own card showing the exact destination and payload.
  const owningToolCall = request.form || siteWrite || creator ? undefined : approvalToolCall(stream)
  const ownerAlreadyAwaitingApproval =
    owningToolCall !== undefined &&
    [...pending.values()].some(
      (approval) => approval.chatId === chatId && approval.toolCallId === owningToolCall.toolCallId,
    )
  // AI SDK stores one current approval on each tool part. Reusing an owning call
  // for two concurrent host requests would overwrite the first approvalId and make
  // it impossible to answer. Keep the first request on the owner; give additional
  // concurrent requests their own self-describing cards.
  const toolCall =
    owningToolCall && !ownerAlreadyAwaitingApproval ? owningToolCall : synthesizeToolCall(approvalId, request)
  const synthesized = toolCall !== owningToolCall

  // Deliberately no timeout: the turn is blocked inside the tool call until the
  // user answers, and expiring on their behalf is indistinguishable from a
  // refusal. Abandoned approvals are still released by `cancelPendingForChat`
  // when the turn's stream detaches.
  return new Promise<HostElicitationResult>((resolve) => {
    pending.set(approvalId, {
      chatId,
      toolCallId: toolCall.toolCallId,
      emit: stream.emit,
      request,
      resolve,
      ...(synthesized ? { synthesized: toolCall } : {}),
    })
    // An approval attaches to an existing tool call — consumers look the id up
    // in the message assembled so far. The owning call has already travelled
    // the stream; a synthesized one has not, so emit it first exactly as a
    // provider would. Skipping this makes the SDK assembler throw
    // "No tool invocation found for tool call ID" and drop the turn.
    if (synthesized) stream.emit(toolCall)
    const options = request.form ? undefined : hostApprovalOptions(request)
    const subject = request.form ? undefined : approvalSubject(request)
    stream.emit({
      type: 'tool-approval-request',
      approvalId,
      toolCall,
      ...(options ? { options } : {}),
      ...(subject ? { subject } : {}),
    } as RuntimeTextStreamPart)
  })
}

/**
 * Resolve a host-originated approval before falling back to the provider's own
 * pending permission map.
 */
export function resolveHostApproval(chatId: number, approvalId: string, decision: PermissionDecision): boolean {
  const approval = pending.get(approvalId)
  if (!approval || approval.chatId !== chatId) return false
  const siteWrite = asRecord(approval.request.meta)?.tool_name === 'confirm_site_write'
  if (
    (siteWrite || approvalId.startsWith(CREATOR_PREFIX)) &&
    decision.type !== 'deny' &&
    (decision.type !== 'allow' || (decision.optionId !== undefined && decision.optionId !== HOST_ONCE))
  )
    return false
  if (decision.type !== 'deny' && approval.request.acceptAnswers) {
    if (decision.type !== 'allow' || !approval.request.acceptAnswers(asRecord(decision.updatedInput?.answers)))
      return false
  }
  pending.delete(approvalId)

  if (decision.type === 'deny') {
    closeSynthesizedCall(approval, 'deny')
    approval.resolve({ action: 'decline' })
    return true
  }

  if (approval.request.form) {
    closeSynthesizedCall(approval, 'allow')
    approval.resolve({ action: 'accept', content: { answers: asRecord(decision.updatedInput?.answers) } })
    return true
  }
  const option = chooseApprovalOption(hostApprovalOptions(approval.request), decision)
  const persist = option?.id === HOST_ALWAYS ? 'always' : 'session'
  rememberComputerUseApproval(chatId, approval.request, persist)
  closeSynthesizedCall(approval, 'allow')
  approval.resolve({ action: 'accept', _meta: siteWrite ? { site_write_confirmed: true } : { persist } })
  return true
}

/**
 * Settle a card this broker invented. The real work happens back inside the
 * still-running provider tool, so the card's only remaining job is to stop
 * reading as pending — hence a bare acknowledgement rather than a tool result.
 */
function closeSynthesizedCall(approval: PendingApproval, decision: 'allow' | 'deny'): void {
  const toolCall = approval.synthesized
  if (!toolCall) return

  if (decision === 'deny') {
    approval.emit({ type: 'tool-output-denied', toolCallId: toolCall.toolCallId } as RuntimeTextStreamPart)
    return
  }
  approval.emit({
    type: 'tool-result',
    toolCallId: toolCall.toolCallId,
    toolName: toolCall.toolName,
    input: toolCall.input,
    output: { approved: true },
    providerExecuted: true,
    dynamic: true,
  } as RuntimeTextStreamPart)
}

/** Test-only reset; intentionally not used by production lifecycle code. */
export function resetHostApprovalBroker(): void {
  for (const approval of pending.values()) {
    approval.resolve({ action: 'cancel' })
  }
  pending.clear()
  streams.clear()
}

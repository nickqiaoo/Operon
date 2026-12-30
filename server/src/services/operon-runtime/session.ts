import { joinInputs, QueuedFollowup, RuntimeInjectionUnavailableError, type QueuedInput } from '@operon/agent-runtime'
import type { ModelMessage } from 'ai'
import {
  SessionClosedError,
  SessionInterruptedError,
  type AgentInput,
  type ApprovalResponse,
  type HarnessSession,
  type ImageContent,
  type Message,
  type PermissionMode,
  type QuestionResult,
  type TextContent,
  type ThinkingLevel as EngineThinkingLevel,
} from 'operon-agents'
import type {
  AgentInput as RuntimeAgentInput,
  AgentSession,
  DetailedContextUsage,
  DetailedContextUsageCategory,
  GoalControl,
  InjectOptions,
  PermissionDecision,
  RuntimeBackgroundEvent,
  RuntimeGoal,
  RuntimeStreamPart,
  SendOptions,
  SessionPatch,
  SessionPatchApplied,
} from '@operon/agent-runtime'
import { OperonStreamMapper } from './message-mapper.js'
import { operonAgentControl } from './control.js'
import { modelRef } from './resolve-model.js'
import {
  clearPendingInjections,
  deletePendingInjection,
  listPendingInjections,
  markDriven,
  registerPendingInjection,
  restoreIdleHandlers,
  takePendingInjection,
  unmarkDriven,
} from './passive-observer.js'
import { answerPending, cancelPending, interactiveHandlers } from './interactive-handlers.js'
import { PartQueue } from './part-queue.js'
import { OperonBackgroundSubagents, readOperonSubagentTranscript } from './background-subagents.js'
import type { SubagentTranscript } from '../../../../shared/background-tasks.js'

/**
 * Build the framework `AgentInput` from the request's latest user message. The
 * engine is stateful and carries history, so we feed only the latest message.
 * Text-only → a plain string (unchanged). With image attachments → a `Message[]`
 * carrying both text and `ImageContent`, so vision models see the images.
 */
export function buildAgentInput(messages: ModelMessage[]): AgentInput {
  let latest: ModelMessage | undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      latest = messages[i]
      break
    }
  }
  if (!latest) return ''
  if (typeof latest.content === 'string') return expandSkillMarkers(latest.content)

  const text = expandSkillMarkers(
    latest.content
      .map((p) => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n'),
  )

  const images: ImageContent[] = []
  for (const part of latest.content) {
    const image = toImageContent(part)
    if (image) images.push(image)
  }
  if (images.length === 0) return text

  const content: (TextContent | ImageContent)[] = []
  if (text) content.push({ type: 'text', text })
  content.push(...images)
  const userMessage: Message = { role: 'user', content, timestamp: Date.now() }
  return [userMessage]
}

/**
 * The composer injects `[skill:name]` markers when a skill is picked from the `/`
 * menu (the same chip flow other providers use). A skill is just a tool the agent
 * can invoke, so we turn the marker into a plain instruction naming the skill(s)
 * and strip the raw token — the agent then calls the skill on the normal streamed
 * turn. No special activation path needed.
 */
function expandSkillMarkers(text: string): string {
  const names: string[] = []
  const stripped = text.replace(/\[skill:([\w-]+)\]/g, (_full, name: string) => {
    names.push(name)
    return ''
  })
  const unique = [...new Set(names)]
  if (unique.length === 0) return text
  const body = stripped.replace(/\s+/g, ' ').trim()
  const list = unique.map((n) => `"${n}"`).join(', ')
  const hint = `Use the ${unique.length > 1 ? 'skills' : 'skill'} ${list} to handle this request.`
  return body ? `${hint}\n\n${body}` : hint
}

/** The latest user message's text — used as the goal objective for `asGoal` turns. */
function latestUserText(messages: ModelMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m?.role !== 'user') continue
    if (typeof m.content === 'string') return m.content.trim()
    return m.content
      .map((p) => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  return ''
}

export interface ParsedSlashCommand {
  readonly name: string
  readonly args: string
}

/** Slash commands handled in-session (control-plane), advertised in the descriptor's slashCommands. */
const SUPPORTED_COMMANDS = new Set(['compact', 'plan'])

export function isSupportedCommand(name: string): boolean {
  return SUPPORTED_COMMANDS.has(name)
}

/** Parse a leading `/name args…` slash command from message text, or null if not one. */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const body = trimmed.slice(1)
  const firstSpace = body.search(/\s/)
  const name = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase()
  if (name.length === 0) return null
  const args = firstSpace === -1 ? '' : body.slice(firstSpace + 1).trim()
  return { name, args }
}

/** Engine `GoalSnapshot` (subset) → the runtime-agnostic `RuntimeGoal` the route/UI consume. */
function toRuntimeGoal(s: {
  objective: string
  status: string
  tokensUsed?: number
  wallClockMs?: number
  budget?: { tokenBudget?: number | null }
}): RuntimeGoal {
  return {
    objective: s.objective,
    status: s.status,
    tokenBudget: s.budget?.tokenBudget ?? null,
    tokensUsed: s.tokensUsed,
    timeUsedSeconds: s.wallClockMs != null ? Math.round(s.wallClockMs / 1000) : undefined,
  }
}

/** Convert an aisdk image/file message part to framework `ImageContent`, or undefined. */
function toImageContent(part: unknown): ImageContent | undefined {
  if (!part || typeof part !== 'object') return undefined
  const p = part as Record<string, unknown>
  if (p.type !== 'image' && p.type !== 'file') return undefined

  let mime = typeof p.mediaType === 'string' ? p.mediaType : typeof p.mimeType === 'string' ? p.mimeType : undefined
  const value = p.image ?? p.data ?? p.url
  let base64: string | undefined

  if (typeof value === 'string') {
    const dataUrl = value.match(/^data:([^;]+);base64,(.+)$/i)
    if (dataUrl) {
      mime = mime ?? dataUrl[1]
      base64 = dataUrl[2]
    } else if (/^https?:\/\//i.test(value)) {
      return undefined // remote URL — the framework can't fetch it
    } else {
      base64 = value.replace(/\s+/g, '') // already-raw base64
    }
  } else if (value instanceof Uint8Array) {
    base64 = Buffer.from(value).toString('base64')
  } else if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) {
    base64 = Buffer.from(new Uint8Array(value)).toString('base64')
  } else if (value instanceof URL) {
    const dataUrl = value.href.match(/^data:([^;]+);base64,(.+)$/i)
    if (!dataUrl) return undefined // remote URL — the framework can't fetch it
    mime = mime ?? dataUrl[1]
    base64 = dataUrl[2]
  } else if (value && typeof value === 'object') {
    const inner = value as Record<string, unknown>
    // ai@7 tags file data: `{ type: 'url', url: URL }` for a data: URL.
    if (inner.type === 'url') return toImageContent({ ...p, data: inner.url })
    const innerData = inner.data ?? inner.base64
    if (typeof innerData === 'string') base64 = innerData.replace(/\s+/g, '')
    mime =
      mime ??
      (typeof inner.mediaType === 'string'
        ? inner.mediaType
        : typeof inner.mimeType === 'string'
          ? inner.mimeType
          : undefined)
  }

  if (!base64) return undefined
  // A non-image file slipped through (operon turns those into text refs upstream) — skip.
  if (p.type === 'file' && mime && !mime.startsWith('image/')) return undefined
  return { type: 'image', data: base64, mimeType: mime ?? 'image/png' }
}

// operon mode id → engine permission mode. operon's mode ids are aligned 1:1 with the engine
// modes: manual / workspace / yolo / auto. `auto` is the LLM-judged tier (Claude-Code-style):
// the static chain runs first and any residual would-prompt action is handed to the
// `LlmAutoApprover` injected in buildHarness. Unknown ids fall back to `manual`.
// Lives here rather than in index.ts so both session creation and mid-stream
// `dynamicSet` read one table (index.ts already imports this module).
export const MODE_TO_PERMISSION: Record<string, PermissionMode> = {
  manual: 'manual',
  workspace: 'workspace',
  yolo: 'yolo',
  auto: 'auto',
}

/** Injector ids the engine reports; anything unlisted is title-cased as a fallback. */
const INJECTION_LABELS: Record<string, string> = {
  skill_catalog: 'Skills catalog',
  todo: 'Todos',
  task: 'Tasks',
  plan_mode: 'Plan mode',
  goal: 'Goal',
}

const injectionLabel = (id: string): string =>
  INJECTION_LABELS[id] ?? id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

/**
 * `AgentSession` backed by an in-process `operon-agents` HarnessSession.
 *
 * The HarnessSession is stateful (it persists its own conversation tree), so each
 * `stream()` feeds only the latest user message and lets the engine carry history.
 */
/** What only Operon's own agent offers: its harness control plane (MCP, cron, tasks, skills, …). */
export interface OperonSessionNative {
  control(method: string, params: unknown): Promise<unknown>
  /** The steps of the background sub-agent that call `toolUseId` launched (`Agent` with `run_in_background`). */
  subagentTranscript(toolUseId: string): Promise<SubagentTranscript | null>
}

export class OperonRuntimeSession implements AgentSession<OperonSessionNative> {
  private readonly harness: HarnessSession
  private currentModelId: string
  private currentModeId: string
  /** Framework steer id → caller's id, shared with passive turns on the same harness. */
  private readonly takeInjection = (steerId: string): { id: string; text: string } | undefined =>
    takePendingInjection(this.harness, steerId)
  /** Approval promises awaiting `resolvePermission(approvalId, …)`. */
  private readonly pendingApprovals = new Map<string, (response: ApprovalResponse) => void>()
  /**
   * AskUserQuestion promises awaiting an answer. Answers ride the SAME permission
   * round-trip as approvals — the UI submits `onPermissionDecide(approvalId, 'allow',
   * { answers })`, so they arrive at `resolvePermission` with `updatedInput.answers`.
   */
  private readonly pendingQuestions = new Map<string, (result: QuestionResult) => void>()

  /** Background sub-agents, reported between turns as the task list their cards read. */
  private readonly subagents: OperonBackgroundSubagents
  private backgroundListener: ((event: RuntimeBackgroundEvent) => void) | null = null

  constructor(harness: HarnessSession, modelId: string, modeId: string) {
    this.harness = harness
    this.currentModelId = modelId
    this.currentModeId = modeId
    this.subagents = new OperonBackgroundSubagents(harness, (tasks) =>
      this.backgroundListener?.({ type: 'tasks', tasks }),
    )
  }

  /**
   * Only the task list travels here. A reply the agent starts on its own (a
   * background agent's report waking it) is picked up by the passive observer,
   * which persists it onto the chat like any turn.
   */
  onBackground(listener: (event: RuntimeBackgroundEvent) => void): () => void {
    this.backgroundListener = listener
    this.subagents.start()
    // A resumed session may already have agents running (or finished) from before.
    const tasks = this.subagents.list()
    if (tasks.length > 0) listener({ type: 'tasks', tasks })
    return () => {
      if (this.backgroundListener !== listener) return
      this.backgroundListener = null
      this.subagents.stop()
    }
  }

  private readonly attachmentFollowups = new QueuedFollowup()
  /** Follow-ups accepted during the current `runTurn`; each is an engine run its stream waits for. */
  private followupsInTurn = 0

  send(input: RuntimeAgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart> {
    return this.attachmentFollowups.run(input, options, (next, opts) =>
      this.runTurn([{ role: 'user', content: next }], opts?.signal),
    )
  }

  readonly goal: GoalControl = {
    get: async () => {
      const snapshot = this.harness.goal.snapshot()
      return snapshot ? toRuntimeGoal(snapshot) : null
    },
    setStatus: async (status) => {
      const snapshot = status === 'paused' ? await this.harness.goal.pause() : await this.harness.goal.resume()
      return snapshot ? toRuntimeGoal(snapshot) : null
    },
    clear: async () => {
      await this.harness.goal.cancel()
    },
    run: (objective, options) =>
      this.runTurn([{ role: 'user', content: objective }], options?.signal, { asGoal: true }),
  }

  private async *runTurn(
    messages: ModelMessage[],
    turnSignal: AbortSignal | undefined,
    turn: { asGoal?: boolean } = {},
  ): AsyncIterable<RuntimeStreamPart> {
    // Slash commands (/compact, /plan …) are control-plane actions, not model turns:
    // run them against the session and stream a short confirmation instead of prompting.
    const command = parseSlashCommand(latestUserText(messages))
    if (command && isSupportedCommand(command.name)) {
      yield* this.streamCommand(command)
      return
    }

    const queue = new PartQueue()
    const mapper = new OperonStreamMapper(this.takeInjection, this.harness)

    // This turn is ours: the passive observer (peer-woken turns) must stay out of it.
    markDriven(this.harness.id)
    // A follow-up sent while this turn runs is its own engine run, queued right behind this one.
    // The caller's stream covers it too, so `finish` is held back and sent once, at the very end.
    this.followupsInTurn = 0
    let finish: RuntimeStreamPart | undefined
    const unsubscribe = this.harness.onEvent((event) => {
      for (const part of mapper.map(event)) {
        if (part.type === 'finish') finish = part
        else queue.push(part)
      }
    })

    // Approvals and AskUserQuestion: surface a request part, then block until respond().
    const handlers = interactiveHandlers({
      push: (part) => queue.push(part),
      mapper,
      approvals: this.pendingApprovals,
      questions: this.pendingQuestions,
      signal: turnSignal,
    })
    this.harness.setApprovalHandler(handlers.approval)
    this.harness.setQuestionHandler(handlers.question)

    // Goal turn: set an active thread goal first (emits `goal_updated` → the mapper turns
    // it into `goal` metadata, lighting up the banner), then run the pursuit turn.
    if (turn.asGoal) {
      const objective = latestUserText(messages)
      if (objective) await this.harness.goal.create({ objective })
    }

    const input = buildAgentInput(messages)
    const run = this.harness.prompt(input)
    void run
      .then(async () => {
        if (this.followupsInTurn > 0) await this.harness.whenIdle()
      })
      .catch((error) => queue.push({ type: 'error', error } as RuntimeStreamPart))
      .finally(() => {
        if (finish) queue.push(finish)
        this.rejectPending()
        queue.close()
      })

    try {
      for await (const part of queue) yield part
    } finally {
      unsubscribe()
      unmarkDriven(this.harness.id)
      // Not simply cleared: a run the harness starts on its own right after this one (a
      // finished background task waking it) may already be up, and it needs handlers too.
      restoreIdleHandlers(this.harness)
    }
  }

  /** Stream a slash command's result as a single assistant text message. */
  private async *streamCommand(command: ParsedSlashCommand): AsyncIterable<RuntimeStreamPart> {
    let text: string
    try {
      text = await this.executeCommand(command)
    } catch (error) {
      text = `Command /${command.name} failed: ${error instanceof Error ? error.message : String(error)}`
    }
    const id = 'cmd-0'
    yield { type: 'start' } as RuntimeStreamPart
    yield { type: 'start-step' } as RuntimeStreamPart
    yield { type: 'text-start', id } as RuntimeStreamPart
    yield { type: 'text-delta', id, text } as RuntimeStreamPart
    yield { type: 'text-end', id } as RuntimeStreamPart
    yield { type: 'finish-step' } as RuntimeStreamPart
    yield { type: 'finish', finishReason: 'stop' } as RuntimeStreamPart
  }

  /** Run a supported slash command against the session control plane. */
  private async executeCommand(command: ParsedSlashCommand): Promise<string> {
    switch (command.name) {
      case 'compact': {
        const sub = command.args.trim().toLowerCase()
        if (sub === 'status' || sub === 'pending') {
          const pending = this.harness.compaction.pending()
          return pending ? 'Compaction is pending — it runs before the next turn.' : 'No pending compaction.'
        }
        if (sub === 'cancel') {
          const cancelled = this.harness.compaction.cancel()
          return cancelled ? 'Cancelled the pending compaction.' : 'No pending compaction to cancel.'
        }
        const instruction = command.args.trim()
        this.harness.compaction.request(instruction.length > 0 ? { instruction } : {})
        return 'Compaction requested — it runs before the next turn.'
      }
      case 'plan': {
        const sub = command.args.trim().toLowerCase()
        if (sub === 'off' || sub === 'exit' || sub === 'clear') {
          await this.harness.plan.setEnabled(false)
          return 'Plan mode off — all tools are available again.'
        }
        if (sub === 'show' || sub === 'status') {
          return this.harness.plan.isActive ? 'Plan mode is on.' : 'Plan mode is off.'
        }
        await this.harness.plan.setEnabled(true)
        return 'Plan mode on — I will investigate read-only and present a plan for your approval before making changes.'
      }
      default:
        return `Unknown command: /${command.name}`
    }
  }

  abort(): void {
    this.attachmentFollowups.cancel()
    this.harness.cancel()
    this.rejectPending()
  }

  respond(approvalId: string, decision: PermissionDecision): boolean {
    return answerPending({ approvals: this.pendingApprovals, questions: this.pendingQuestions }, approvalId, decision)
  }

  async steer(text: RuntimeAgentInput, options?: InjectOptions) {
    // The engine steers text only; input with images waits for the current run instead.
    if (typeof text !== 'string') return this.followup(text, options)
    await this.deliverInput(text, options, 'steer')
    return { delivery: 'accepted' as const, mode: 'steer' as const, ...(options?.id ? { id: options.id } : {}) }
  }

  async followup(text: RuntimeAgentInput, options?: InjectOptions) {
    if (typeof text !== 'string') return this.attachmentFollowups.accept(text, options)
    await this.deliverInput(text, options, 'followup')
    return { delivery: 'accepted' as const, mode: 'followup' as const, ...(options?.id ? { id: options.id } : {}) }
  }

  async inject(content: string, options?: InjectOptions): Promise<void> {
    await this.steer(content, options)
  }

  async withdrawSteer(id: string): Promise<boolean> {
    // Input with images waits here, not in the engine (see `steer`).
    if (this.attachmentFollowups.withdraw(id)) return true
    const steerId = listPendingInjections(this.harness).find(([, entry]) => entry.id === id)?.[0]
    if (!steerId || !this.harness.withdrawSteer(steerId)) return false
    deletePendingInjection(this.harness, steerId)
    return true
  }

  /**
   * Cancelling a run also drops what the engine still had queued for it, so everything unread
   * is sent again as the input of the next run.
   */
  async sendSteerNow(id: string): Promise<boolean> {
    if (this.attachmentFollowups.continuing) return true
    const unread = listPendingInjections(this.harness)
    const withImages = this.attachmentFollowups.withdraw(id)
    if (!withImages && !unread.some(([, entry]) => entry.id === id)) return false
    for (const [steerId] of unread) deletePendingInjection(this.harness, steerId)

    const next: QueuedInput = {
      input: joinInputs([...unread.map(([, entry]) => entry.text), ...(withImages ? [withImages.input] : [])]),
      injected: [...unread.map(([, entry]) => entry), ...(withImages?.injected ?? [])],
    }
    // Our own turn goes on in the stream the caller is reading. A turn the agent started by
    // itself has no such stream: the passive observer shows the next run like it showed this one.
    const driven = this.attachmentFollowups.continueWith(() => next)
    this.harness.cancel()
    this.rejectPending()
    if (!driven) {
      for (const [, entry] of unread) {
        this.followupsInTurn++
        registerPendingInjection(this.harness, this.harness.followUp(entry.text).steerId, entry)
      }
    }
    return true
  }

  private async deliverInput(
    content: string,
    options: InjectOptions | undefined,
    mode: 'steer' | 'followup',
  ): Promise<void> {
    const trimmed = content.trim()
    if (!trimmed) return
    if (this.harness.status.state !== 'running') {
      throw new RuntimeInjectionUnavailableError('No active Operon turn to inject into')
    }
    let receipt
    try {
      receipt = mode === 'steer' ? this.harness.steer(trimmed) : this.harness.followUp(trimmed)
    } catch (error) {
      // Closed, or parked on an approval/question: nothing will consume the message now.
      if (error instanceof SessionClosedError || error instanceof SessionInterruptedError) {
        throw new RuntimeInjectionUnavailableError('No active Operon execution')
      }
      throw error
    }
    if (!receipt) throw new RuntimeInjectionUnavailableError('No active Operon execution')
    if (mode === 'followup') this.followupsInTurn++
    // Register before yielding: consumption can arrive before /inject responds.
    if (options?.id) registerPendingInjection(this.harness, receipt.steerId, { id: options.id, text: trimmed })
    try {
      await receipt.journaled
    } catch (error) {
      deletePendingInjection(this.harness, receipt.steerId)
      throw error
    }
  }

  /**
   * Switch model / permission mode / thinking effort on a live session, including
   * mid-stream — the engine applies them at the next turn boundary, so an in-flight
   * run picks the new mode up on its next tool call instead of having to be stopped.
   *
   * All three are settable here, which is what keeps an ordinary conversation off
   * the session-rebuild path entirely: those are the only settings that change once
   * a chat is under way.
   */
  async set(patch: SessionPatch): Promise<SessionPatchApplied> {
    const applied: SessionPatchApplied = []
    if (patch.model) {
      this.currentModelId = patch.model
      this.harness.setModel(modelRef(patch.model))
      applied.push('model')
    }
    if (patch.mode) {
      this.currentModeId = patch.mode
      await this.harness.setPermissionMode(MODE_TO_PERMISSION[patch.mode] ?? 'manual')
      applied.push('mode')
    }
    if (patch.effort) {
      this.harness.setThinking(patch.effort as EngineThinkingLevel)
      applied.push('effort')
    }
    return applied
  }

  state(): { currentModelId: string; currentModeId: string } {
    return { currentModelId: this.currentModelId, currentModeId: this.currentModeId }
  }

  /**
   * Context-window breakdown for the chat's usage panel.
   *
   * The engine snapshots this from each step's `{ system, tools, messages }` as it
   * is sent — after every `model.request` hook, so the MCP tools Code Mode hides are
   * not counted — and the buckets sum to the real request rather than to a separate
   * re-derivation. The numbers are ESTIMATES (the same
   * char/4 heuristic the compaction strategy runs on), not tokenizer output — fine
   * for "where are my tokens going", not for reconciling against billing.
   *
   * Returns null until the first turn has been prepared: the snapshot is taken on
   * the way into a turn, so a freshly opened session has nothing to report yet.
   */
  async contextUsage(): Promise<DetailedContextUsage | null> {
    const breakdown = this.harness.getContextBreakdown()
    if (!breakdown) return null

    const allCategories: DetailedContextUsageCategory[] = [
      { name: 'System prompt', tokens: breakdown.systemPrompt.tokens, color: 'system', kind: 'used' },
      { name: 'Tools', tokens: breakdown.toolsBuiltin.tokens, color: 'tools', kind: 'used' },
      { name: 'MCP tools', tokens: breakdown.toolsMcp.tokens, color: 'mcp', kind: 'used' },
      { name: 'Messages', tokens: breakdown.messages.tokens, color: 'messages', kind: 'used' },
      // Turn-boundary injections arrive largest-first and are already excluded from
      // `messages`, so listing them as siblings doesn't double-count.
      ...breakdown.injections.map((injection): DetailedContextUsageCategory => ({
        name: injectionLabel(injection.id),
        tokens: injection.tokens,
        color: 'injection',
        kind: 'used',
      })),
      { name: 'Compact buffer', tokens: breakdown.compactBuffer.tokens, color: 'compact', kind: 'buffer' },
      { name: 'Free space', tokens: breakdown.free.tokens, color: 'free', kind: 'free' },
    ]
    const categories = allCategories.filter((category) => category.tokens > 0)

    return {
      categories,
      totalTokens: breakdown.used,
      maxTokens: breakdown.contextWindow,
      rawMaxTokens: breakdown.contextWindow,
      percentage: breakdown.usedPercent,
      model: breakdown.model,
      // The engine reports no per-file memory attribution, and the panel hides the
      // section on an empty list.
      memoryFiles: [],
      isAutoCompactEnabled: breakdown.compactBuffer.tokens > 0,
      apiUsage: null,
    }
  }

  /**
   * The framework session id (= core session id). The route layer persists this on
   * the chat record and feeds it back as `resume` after the
   * in-memory session is evicted or the app restarts.
   */
  get id(): string | undefined {
    return this.harness.id
  }

  async close(): Promise<void> {
    this.subagents.stop()
    this.attachmentFollowups.cancel()
    this.abort()
    await this.harness.close()
    clearPendingInjections(this.harness)
  }

  private rejectPending(): void {
    cancelPending({ approvals: this.pendingApprovals, questions: this.pendingQuestions })
  }

  /** Agent runtime control (MCP / cron / tasks / skills / …) — delegates each
   *  method to this session's harness. See `control.ts`. */
  readonly native: OperonSessionNative = {
    control: (method, params) => operonAgentControl(this.harness, method, params),
    subagentTranscript: (toolUseId) => readOperonSubagentTranscript(this.harness, this.subagents, toolUseId),
  }
}

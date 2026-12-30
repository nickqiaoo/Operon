import { randomUUID } from 'node:crypto'
import { configuredWslCli, getCliPathConfig } from '../cli-path-config.js'
import { abortManagedChatTurn, clearTurnAssignment, isChatTurnBusy } from './chat-turn-lifecycle.js'
import { convertToModelMessages, type FileUIPart, type UIMessage } from 'ai'
import { getRuntime, getSessionManager, getChatStorage, getProjectStorage } from './state.js'
import { runSessionControl, supportsSessionControl } from './session-control.js'
import { createSteerUserMessage } from './helpers.js'
import { notifyTypedInput, pendingVoiceSave, withVoiceBackground } from '../voice/background.js'
import { persistInjectedUserMessage, removeInjectedUserMessage } from './persistence.js'
import { latestUserInput, normalizeUiMessagesFileAttachments } from './message-utils.js'
import { isAgentOwnedChat } from '../channel/agent-orchestrator.js'
import { resumeThread } from '../coordinator/thread-peers.js'
import { RuntimeInjectionUnavailableError, type AgentInput, type InputDeliveryReceipt } from '@operon/agent-runtime'
import type { AccountRateLimitsReadResult } from '@operon/agent-runtime/codex'
import type { AcpAccountUsage } from '@operon/agent-runtime/acp'
import type { DetailedContextUsage, SessionPatch, RuntimeGoal, RuntimeUsageLimits } from '@operon/agent-runtime'

// Throttles how often we actually poll, and nothing else — a cache hit still
// answers from the probe's live snapshot below, so a `rate_limit_event` that
// landed since the last poll is never withheld. Kept short anyway because the
// underlying read is ~1-4ms and a turn ending wants a real poll to pick up
// other clients' spend.
const CLAUDE_USAGE_CACHE_TTL_MS = 2_000

let claudeUsage: {
  cli?: string
  cached?: { data: RuntimeUsageLimits; fetchedAt: number }
  pending?: Promise<RuntimeUsageLimits | null>
} = {}

// Passive quota polling should not boot a distro. An open chat or an
// explicit Refresh is enough to opt in to a live reading.
function idleWsl(id: 'codex' | 'claude-code') {
  const path = configuredWslCli(id)
  if (!path) return false
  for (const session of getSessionManager().findByProvider(id)) {
    if (session.cliPath === path) return false
  }
  return true
}

export function handleSessionCleanup(chatId: number): boolean {
  const sessionManager = getSessionManager()
  // A tab only observes these agents; their workflow or task owns their lifecycle.
  const meta = getChatStorage()?.getChatMeta(chatId)
  if (
    meta?.tp === 'workflow-agent' ||
    meta?.metadata?.workflowAgent ||
    meta?.metadata?.externalAgent ||
    isAgentOwnedChat(chatId)
  ) {
    console.log(`[Adapter] Skipping cleanup for agent-owned session chatId=${chatId}`)
    return true
  }
  sessionManager.destroy(chatId).catch((err) => {
    console.error(`[Adapter] Failed to cleanup session ${chatId}:`, err)
  })
  return true
}

export function abortChat(chatId: number): boolean {
  const managed = abortManagedChatTurn(chatId)
  const sessionManager = getSessionManager()
  const session = sessionManager.get(chatId)
  if (!session) return managed
  try {
    const activeRequest = session.activeRequest
    if (activeRequest) {
      activeRequest.abortController.abort()
      sessionManager.finishRequest(chatId, activeRequest.requestId)
    }
    session.runtime.abort()
    return true
  } catch (err) {
    console.error(`[Adapter] Failed to abort ${chatId}:`, err)
    return false
  }
}

export interface ChatInjectionResult {
  success: boolean
  /** Provider acceptance is distinct from saving the local transcript. */
  delivery: 'accepted' | 'not-sent' | 'unknown'
  error?: string
  message?: UIMessage
}

export async function injectIntoChat(
  chatId: number,
  content: string,
  turnMessageId?: string,
  options?: {
    message?: UIMessage
    userFacing?: boolean
    expectedRequestId?: string
    beforeSend?: () => void
    /** Id for the steer message, chosen by the client so it can match the reply's `data-injected-input` part to it. */
    messageId?: string
    mode?: 'auto' | 'steer' | 'followup'
    /** Attachments sent with the steer, as the composer sends them with a turn (stored attachment URLs). */
    files?: FileUIPart[]
  },
): Promise<ChatInjectionResult> {
  const sessionManager = getSessionManager()
  if (getChatStorage()?.getChatMeta?.(chatId)?.metadata?.externalAgent?.assistantActivityId) {
    return { success: false, delivery: 'not-sent', error: 'Archived Assistant chats are read-only' }
  }
  const scope = getChatStorage()?.coordinators?.storage?.getChatScope?.(chatId)
  if (scope?.closedAt != null || (scope && options?.userFacing))
    return { success: false, delivery: 'not-sent', error: 'Managed chat' }
  const saving = options?.userFacing && pendingVoiceSave(chatId)
  if (saving) await saving
  const trimmed = content.trim()
  const files = options?.files ?? options?.message?.parts.filter((part) => part.type === 'file') ?? []
  if (!trimmed && files.length === 0) {
    return { success: false, delivery: 'not-sent', error: 'Message is empty' }
  }

  const session = sessionManager.get(chatId)
  if (!session) {
    console.warn(`[AI] injectIntoChat(${chatId}): session not found`)
    return { success: false, delivery: 'not-sent', error: 'Session not found' }
  }

  // A turn the agent started on its own (Claude answering a finished background
  // agent) runs on the same live session but through no `/chat` request, so it
  // has no `activeRequest`. It is still a turn on the chat, which is what the
  // open tab is streaming.
  if (!session.activeRequest && !isChatTurnBusy(chatId)) {
    console.warn(`[AI] injectIntoChat(${chatId}): no active request — session may have already finished`)
    return { success: false, delivery: 'not-sent', error: 'Session is not currently generating' }
  }

  const requested = options?.mode ?? 'steer'
  let mode: 'steer' | 'followup' = requested === 'auto' ? (session.runtime.steer ? 'steer' : 'followup') : requested
  const deliver = session.runtime[mode]
  if (!deliver) {
    console.warn(`[AI] injectIntoChat(${chatId}): provider does not support inject`)
    return { success: false, delivery: 'not-sent', error: `Current provider does not support ${mode}` }
  }

  if (options?.expectedRequestId && session.activeRequest?.requestId !== options.expectedRequestId) {
    return { success: false, delivery: 'not-sent', error: 'Active request changed' }
  }

  let accepted = false
  try {
    // The reply marks where the agent took it in with a part carrying this id.
    const steerId = options?.message?.id ?? options?.messageId ?? randomUUID()
    const base = createSteerUserMessage(trimmed, turnMessageId, steerId, files)
    // Attachments reach the agent the way a turn's own do: images inline, other files as path notes.
    const original: AgentInput =
      files.length === 0
        ? trimmed
        : latestUserInput(await convertToModelMessages(normalizeUiMessagesFileAttachments([base])))
    const userInput =
      options?.userFacing || (options?.message?.metadata as { source?: string } | undefined)?.source === 'voice'
    const background = userInput ? withVoiceBackground(getChatStorage(), chatId, steerId, original) : undefined
    if (scope && !getChatStorage()?.coordinators?.storage.getScopedChat(chatId)) throw new Error('Chat closed')
    const input = background?.input ?? original
    try {
      options?.beforeSend?.()
      const receipt: InputDeliveryReceipt | undefined = await deliver.call(session.runtime, input, { id: steerId })
      // A provider that can only steer text takes images as a followup and says so here.
      if (receipt?.mode) mode = receipt.mode
    } catch (error) {
      // 'auto' may try the other operation only after a definite pre-send rejection.
      if (
        requested !== 'auto' ||
        mode !== 'steer' ||
        !session.runtime.followup ||
        !(error instanceof RuntimeInjectionUnavailableError)
      )
        throw error
      mode = 'followup'
      await session.runtime.followup(input, { id: steerId })
    }
    accepted = true
    clearTurnAssignment(chatId)
    resumeThread(getChatStorage()?.coordinators, chatId, options?.message ?? base)
    background?.accepted?.()
    const generated = {
      ...base,
      metadata: { ...(base.metadata as Record<string, unknown> | undefined), deliveryMode: mode },
    }
    const steerMessage = options?.message
      ? { ...options.message, metadata: { ...(options.message.metadata ?? {}), ...(generated.metadata ?? {}) } }
      : generated
    if (userInput) notifyTypedInput(chatId, steerMessage)
    const persistResult = persistInjectedUserMessage(chatId, steerMessage)
    if (!persistResult.success) {
      return { success: false, delivery: 'accepted', error: persistResult.error ?? 'Failed to persist steer message' }
    }
    return { success: true, delivery: 'accepted', message: steerMessage }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to inject message'
    console.error(`[AI] Inject failed for chat ${chatId}:`, error)
    return {
      success: false,
      delivery: accepted ? 'accepted' : error instanceof RuntimeInjectionUnavailableError ? 'not-sent' : 'unknown',
      error: message,
    }
  }
}

/** `done: false` without an error: the agent had already read the message. */
export type SteerControlResult = { success: true; done: boolean } | { success: false; error: string }

/**
 * Act on a steer the agent has not read yet: take it back, or interrupt the
 * agent so it reads it now. Passed straight to the provider; one that has no such
 * operation does not offer it (`features.steerWithdraw` / `features.steerSendNow`).
 */
export async function controlSteer(
  chatId: number,
  messageId: string,
  action: 'withdraw' | 'send-now',
): Promise<SteerControlResult> {
  const runtime = getSessionManager().get(chatId)?.runtime
  if (!runtime) return { success: false, error: 'Session not found' }
  const control = action === 'withdraw' ? runtime.withdrawSteer : runtime.sendSteerNow
  if (!control) return { success: false, error: 'Current provider does not support this' }
  try {
    const done = await control.call(runtime, messageId)
    if (done && action === 'withdraw') removeInjectedUserMessage(chatId, messageId)
    return { success: true, done }
  } catch (error) {
    console.error(`[AI] Steer ${action} failed for chat ${chatId}:`, error)
    return { success: false, error: error instanceof Error ? error.message : 'Failed to update the message' }
  }
}

/**
 * Get detailed context usage breakdown from an active Claude Code session.
 */
export async function getContextUsage(
  chatId: number,
): Promise<{ success: boolean; data?: DetailedContextUsage; error?: string }> {
  const sessionManager = getSessionManager()
  const session = sessionManager.get(chatId)
  if (!session) return { success: false, error: 'No active session' }
  if (typeof session.runtime.contextUsage !== 'function') {
    return { success: false, error: 'Provider does not support context usage' }
  }
  try {
    const data = await session.runtime.contextUsage()
    if (!data) return { success: false, error: 'No context usage available' }
    return { success: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] getContextUsage failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

/**
 * Read Claude subscription quota. The value is account-scoped and comes from a
 * dedicated chat-less probe process, so it needs no open conversation and never
 * competes with a live message stream. The cache and single-flight here only
 * keep N polling clients from stacking control requests on that one probe.
 *
 * `force` is the Refresh button: it skips every cache between here and the API,
 * including the probe's backoff. Without it the button is a no-op for as long
 * as the shortest cache in the chain, which is exactly when a user reaches for
 * it — they press because the number on screen looks wrong, and every layer
 * that answers from memory can only repeat it.
 */
export async function getClaudeUsageLimits(options?: { force?: boolean }): Promise<{
  success: boolean
  data?: RuntimeUsageLimits
  error?: string
}> {
  const force = options?.force === true

  if (!force && idleWsl('claude-code')) return { success: true }
  const cli = process.platform === 'win32' ? getCliPathConfig('claude-code') : undefined
  if (claudeUsage.cli !== cli) claudeUsage = { cli }
  const state = claudeUsage
  if (!force && state.cached && Date.now() - state.cached.fetchedAt < CLAUDE_USAGE_CACHE_TTL_MS) {
    // Prefer the probe's current snapshot over the object this cache captured:
    // pushes fold into it between polls, so the cached copy can be behind a
    // number the client has already been shown, and serving it would step the
    // badge backwards. `peek` is an in-memory read of that same snapshot.
    return { success: true, data: getRuntime().native('claude-code').peekAccountUsage() ?? state.cached.data }
  }

  if (!force && state.pending) {
    try {
      const data = await state.pending
      return data ? { success: true, data } : { success: false, error: 'No Claude usage data available' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return state.cached ? { success: true, data: state.cached.data } : { success: false, error: message }
    }
  }

  const request = getRuntime()
    .native('claude-code')
    .accountUsage(force ? { force: true } : undefined)
  state.pending = request
  try {
    const data = await request
    if (!data) {
      return state.cached
        ? { success: true, data: state.cached.data }
        : { success: false, error: 'No Claude usage data available' }
    }
    state.cached = { data, fetchedAt: Date.now() }
    return { success: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[AI] getClaudeUsageLimits failed:', message)
    return state.cached ? { success: true, data: state.cached.data } : { success: false, error: message }
  } finally {
    if (state.pending === request) {
      state.pending = undefined
    }
  }
}

/**
 * Read Codex subscription quota. Account-scoped like the Claude one, but with
 * no dedicated process behind it: the app-server answers `account/rateLimits/read`
 * on whichever connection is already open (see `providers/codex/usage-probe.ts`).
 *
 * The read itself is cached in the runtime, so this adds only a stampede guard
 * for concurrent clients.
 *
 * `force` reaches past that runtime cache, whose TTL is a minute — long enough
 * that pressing Refresh right after a window resets would otherwise hand back
 * the spent number it was pressed to get rid of.
 */
export async function getCodexUsageLimits(options?: { force?: boolean }): Promise<{
  success: boolean
  data?: AccountRateLimitsReadResult
  error?: string
}> {
  const force = options?.force === true

  if (!force && idleWsl('codex')) return { success: true }
  // Each app-server already coalesces reads. Keep that cache scoped to the current selection.
  try {
    const data = await getRuntime()
      .native('codex')
      .accountUsage(force ? 0 : undefined)
    return data ? { success: true, data } : { success: false, error: 'No Codex usage data available' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[AI] getCodexUsageLimits failed:', message)
    return { success: false, error: message }
  }
}

/**
 * Read Antigravity quota. ACP has no quota method, so the runtime runs the CLI's
 * own `agy usage` (never the agent's credentials against its backend). Temporary
 * failures without cached data are retryable. Null means signed out, not
 * installed or no quota to show.
 */
export async function getAntigravityUsageLimits(options?: { force?: boolean }): Promise<{
  success: boolean
  data?: AcpAccountUsage | null
  error?: string
}> {
  try {
    const data = await getRuntime()
      .native('antigravity')
      .accountUsage(options?.force ? { force: true } : undefined)
    return { success: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[AI] getAntigravityUsageLimits failed:', message)
    return { success: false, error: message }
  }
}

/**
 * Read Grok quota through the agent's own `x.ai/billing` ACP method: no turn,
 * no quota spent. Rides on a running Grok process when there is one, otherwise
 * starts a short-lived one; re-read only while Grok is running. Null (signed
 * out, not installed) is not an error, just nothing to show.
 */
export async function getGrokUsageLimits(options?: { force?: boolean }): Promise<{
  success: boolean
  data?: AcpAccountUsage | null
  error?: string
}> {
  try {
    const data = await getRuntime()
      .native('grok')
      .accountUsage(options?.force ? { force: true } : undefined)
    return { success: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[AI] getGrokUsageLimits failed:', message)
    return { success: false, error: message }
  }
}

/**
 * Invoke a provider-supported runtime-control method on the chat's session.
 * Generic method+params in, JSON result out — the desktop Session panel drives
 * this over an HTTP route.
 */
export async function agentControl(
  chatId: number,
  method: string,
  params: unknown,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const sessionManager = getSessionManager()
  const session = sessionManager.get(chatId)
  if (!session) return { success: false, error: 'No active session' }
  if (!supportsSessionControl(session.runtime)) {
    return { success: false, error: 'Current provider does not support agent control' }
  }
  try {
    const data = await runSessionControl(session.runtime, method, params)
    return { success: true, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] agentControl(${method}) failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

/**
 * Dynamically switch model / permission mode on a live session.
 *
 * Named for Claude Code because it shipped first, but gated on the capability
 * rather than the provider id — every runtime implementing `set` (Claude,
 * Operon, Copilot, OpenCode, ACP) can take the switch mid-turn.
 */
export async function handleCCDynamicSet(
  chatId: number,
  payload: SessionPatch,
): Promise<{ success: boolean; error?: string }> {
  const sessionManager = getSessionManager()
  const session = sessionManager.get(chatId)
  if (!session) return { success: false, error: 'No active session' }

  try {
    if (typeof session.runtime.set !== 'function') {
      return { success: false, error: 'This provider does not support dynamic updates' }
    }
    const applied = await session.runtime.set(payload)
    // Keep the reuse fingerprint in step, or the next turn rebuilds the session
    // we just switched in place (and reconnects every MCP server with it). Fields
    // the runtime could not apply stay stale on purpose, so that rebuild still
    // happens for them.
    sessionManager.applyDynamicParams(chatId, payload, applied)
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] CC dynamic set failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

/** Goal state belongs to the persisted Codex thread, even after the live session was closed. */
async function goalSessionForChat(chatId: number) {
  const manager = getSessionManager()
  const live = manager.get(chatId)
  if (live) return live
  const meta = getChatStorage()?.getChatMeta(chatId)
  if (meta?.providerId !== 'codex' || !meta.sessionId) return undefined
  const workspace = meta.workspaceId ? getProjectStorage()?.getWorkspace(meta.workspaceId) : undefined
  // Construct only the runtime handle; goal/get reads stored state without
  // resuming the thread or starting autonomous work.
  return manager.getOrCreate(chatId, 'codex', {
    cwd: workspace?.worktreePath ?? process.cwd(),
    resume: meta.sessionId,
    model: meta.model,
    effort: meta.thinkingLevel,
  })
}

/**
 * Read the current thread goal for a chat (for rehydrating the goal banner).
 * Returns goal: null when there is no session or no goal.
 */
export async function getChatGoal(
  chatId: number,
): Promise<{ success: boolean; goal?: RuntimeGoal | null; error?: string }> {
  const session = await goalSessionForChat(chatId)
  if (!session) return { success: true, goal: null }
  const goalControl = session.runtime.goal
  if (!goalControl) {
    return { success: false, error: 'Current provider does not support goals' }
  }
  try {
    const goal = await goalControl.get()
    return { success: true, goal }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] getChatGoal failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

/**
 * Clear the thread goal and abort any in-flight goal pursuit (toggle off /
 * delete from the banner).
 */
export async function clearChatGoal(chatId: number): Promise<{ success: boolean; error?: string }> {
  const sessionManager = getSessionManager()
  const session = await goalSessionForChat(chatId)
  if (!session) return { success: true }
  const goalControl = session.runtime.goal
  if (!goalControl) {
    return { success: false, error: 'Current provider does not support goals' }
  }
  try {
    // Clear first so an abort cannot race a delayed pause against goal/clear.
    await goalControl.clear()
    if (session.activeRequest) {
      session.activeRequest.abortController.abort()
      sessionManager.finishRequest(chatId, session.activeRequest.requestId)
    }
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] clearChatGoal failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

/**
 * Set the thread-goal status without streaming (used by the banner's pause
 * button). Resume (active) is driven through the chat stream instead.
 */
export async function setChatGoalStatus(
  chatId: number,
  status: 'active' | 'paused',
): Promise<{ success: boolean; goal?: RuntimeGoal | null; error?: string }> {
  const sessionManager = getSessionManager()
  const session = await goalSessionForChat(chatId)
  if (!session) return { success: false, error: 'No active session' }
  const goalControl = session.runtime.goal
  if (!goalControl) {
    return { success: false, error: 'Current provider does not support goals' }
  }
  try {
    const goal = await goalControl.setStatus(status)
    if (status === 'paused' && session.activeRequest) {
      // Persist the pause before stopping the stream and acknowledging success.
      session.activeRequest.abortController.abort()
      sessionManager.finishRequest(chatId, session.activeRequest.requestId)
    }
    return { success: true, goal }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AI] setChatGoalStatus failed for chat ${chatId}:`, message)
    return { success: false, error: message }
  }
}

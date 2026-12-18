/**
 * Channel, thread, task and IM sessions share Chat lifecycle management.
 * Platform adapters decide which messages should wake an idle session.
 */

import type { ScopedChatStorageAdapter } from '../storage/interface.js'
import type { ScopedChat } from '../types/scoped-chat.js'
import { deliverToChat } from './message-router.js'
import { registerAgentFinishCallback } from './ai.js'
import { cancelDebounce } from './channel/debounce-manager.js'

const DEBOUNCE_MS = 3000
/** Max consecutive wake-ups without unread decrease before giving up. */
export const MAX_IDLE_RETRIES = 3

type DriverStorage = ScopedChatStorageAdapter

/**
 * Per-binding circuit breaker. Counts consecutive finishes where the unread
 * count failed to decrease; trips after MAX_IDLE_RETRIES so a looping provider
 * error can't pin a binding in an endless active/wake cycle. Keyed by the
 * Chat id, so a single shared instance is safe across
 * platforms.
 */
class RetryTracker {
  private counters = new Map<number, { count: number; lastUnreadCount: number }>()

  /** Record a finish that still has `unreadCount` pending. Returns true if the breaker tripped. */
  record(executionChatId: number, unreadCount: number): boolean {
    const tracker = this.counters.get(executionChatId)
    if (tracker && unreadCount >= tracker.lastUnreadCount) {
      tracker.count++
      if (tracker.count >= MAX_IDLE_RETRIES) {
        this.counters.delete(executionChatId)
        return true
      }
    } else {
      this.counters.set(executionChatId, { count: 1, lastUnreadCount: unreadCount })
    }
    return false
  }

  clear(executionChatId: number): void {
    this.counters.delete(executionChatId)
  }
}

const retryTracker = new RetryTracker()

/** Clear a binding's retry/breaker state (e.g. on user-invoked /reset). */
export function clearChatRetry(executionChatId: number): void {
  retryTracker.clear(executionChatId)
}

/**
 * Policy for a scoped chat.
 * Adapter methods read their orchestrator's module-level storage at call time,
 * so they may be constructed before init runs.
 */
export interface ChatPlatformAdapter {
  /** Scope kinds this adapter owns. */
  readonly scopeKinds: ReadonlySet<ScopedChat['scopeKind']>
  /** Log prefix, e.g. 'Orchestrator'. */
  readonly logTag: string
  /** Notification text injected into a running turn when the binding is active. */
  buildInjectNotification(binding: ScopedChat, count: number): string
  /**
   * Provision / look up the workspace_id for an offline binding. Returns null
   * to skip the wake.
   */
  ensureWorkspace?(binding: ScopedChat): Promise<number | null>
  /**
   * Start a turn in this Chat and return its id. Owns
   * system-prompt assembly, MCP tool wiring, drain start, and wake-prompt
   * selection (cold vs warm). MUST NOT mutate binding status / firstStartedAt —
   * the driver owns that.
   */
  startChat(binding: ScopedChat, workspaceId: number | null): Promise<number>
  /** How many unread messages remain for this binding's stream. */
  getUnreadCount(binding: ScopedChat): number
  /**
   * Optional: with unread pending at turn end, decide whether it warrants
   * another turn (e.g. the channel caps wakes caused only by other agents).
   * Omitted = always re-wake. May settle skipped inbox entries.
   */
  planRewake?(binding: ScopedChat): boolean
  /** Side effect when the breaker trips (post a system / IM notice). */
  onBreakerTrip(binding: ScopedChat, unreadCount: number): void | Promise<void>
  /** Side effect when the binding settles idle (e.g. emit agent_status). */
  onIdle(binding: ScopedChat): void
}

/**
 * Deliver an inbound message event to a binding via the shared 3-state router.
 * The wake prompt is owned by `adapter.startChat`, so the router's wakePrompt
 * field is an unused placeholder here.
 */
export async function deliverScopedChat(
  storage: DriverStorage,
  adapter: ChatPlatformAdapter,
  binding: ScopedChat,
): Promise<void> {
  const ensureWorkspace = adapter.ensureWorkspace
  await deliverToChat(
    storage,
    {
      binding,
      injectNotification: (count) => adapter.buildInjectNotification(binding, count),
      wakePrompt: '', // adapter.startChat owns prompt selection
      ensureWorkspace: ensureWorkspace && (() => ensureWorkspace(binding)),
      startChat: (_prompt, workspaceId) => adapter.startChat(binding, workspaceId),
    },
    { logTag: adapter.logTag, debounceMs: DEBOUNCE_MS },
  )
}

/**
 * Run the shared finish loop for a binding whose chat turn just ended:
 * cancel any pending inject debounce, re-wake if unread remains (guarded by the
 * retry breaker), otherwise settle idle. Platform specifics go through `adapter`.
 */
export async function handleScopedChatFinish(
  storage: DriverStorage,
  adapter: ChatPlatformAdapter,
  executionChatId: number,
): Promise<void> {
  // Stale inject payload — the turn has drained. We either re-wake (the fresh
  // prompt already says "check_messages") or settle idle (no chat to inject).
  cancelDebounce(`binding:${executionChatId}`)

  const binding = storage.getScopedChat(executionChatId)
  if (!binding || !adapter.scopeKinds.has(binding.scopeKind)) {
    retryTracker.clear(executionChatId)
    return
  }

  const unreadCount = adapter.getUnreadCount(binding)

  if (unreadCount > 0 && (adapter.planRewake?.(binding) ?? true)) {
    const workspaceId = binding.workspaceId
    if (workspaceId == null && adapter.ensureWorkspace) {
      console.warn(
        `[${adapter.logTag}] handleScopedChatFinish: binding=${executionChatId} has unread but no workspace — idling`,
      )
      storage.updateScopedChat(executionChatId, { status: 'idle' })
      adapter.onIdle(binding)
      return
    }

    if (retryTracker.record(executionChatId, unreadCount)) {
      console.warn(
        `[${adapter.logTag}] handleScopedChatFinish: binding=${executionChatId} failed to process ` +
          `${unreadCount} unread after ${MAX_IDLE_RETRIES} attempts — idling to prevent loop`,
      )
      storage.updateScopedChat(executionChatId, { status: 'idle' })
      await adapter.onBreakerTrip(binding, unreadCount)
      adapter.onIdle(binding)
      return
    }

    // Re-wake immediately for this binding.
    storage.updateScopedChat(executionChatId, { status: 'active' })
    try {
      await adapter.startChat(binding, workspaceId)
      storage.updateScopedChat(executionChatId, { firstStartedAt: Date.now() })
    } catch (err) {
      console.error(`[${adapter.logTag}] re-wake error for binding=${executionChatId}:`, err)
      storage.updateScopedChat(executionChatId, { status: 'idle' })
    }
  } else {
    retryTracker.clear(executionChatId)
    console.log(
      `[${adapter.logTag}] handleScopedChatFinish: binding=${executionChatId} ` +
        `${unreadCount > 0 ? `${unreadCount} unread, no re-wake planned` : 'no unread'} — idling`,
    )
    storage.updateScopedChat(executionChatId, { status: 'idle' })
    adapter.onIdle(binding)
  }
}

// ---- Adapter registry + unified finish dispatch ----

const adapterRegistry: ChatPlatformAdapter[] = []
let _dispatchInstalled = false
/** The storage the installed callback reads at fire time: the latest init wins. */
let _dispatchStorage: DriverStorage | undefined

function sameScopeKinds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const k of a) if (!b.has(k)) return false
  return true
}

/**
 * Register a platform adapter so the unified finish dispatch can route a
 * finished turn to it by scope kind. Idempotent per scope-kind set (re-init
 * replaces rather than duplicates).
 */
export function registerChatAdapter(adapter: ChatPlatformAdapter): void {
  const i = adapterRegistry.findIndex((a) => sameScopeKinds(a.scopeKinds, adapter.scopeKinds))
  if (i >= 0) adapterRegistry[i] = adapter
  else adapterRegistry.push(adapter)
}

function adapterFor(scopeKind: ScopedChat['scopeKind']): ChatPlatformAdapter | undefined {
  return adapterRegistry.find((a) => a.scopeKinds.has(scopeKind))
}

/**
 * Install the single agent-finish callback that dispatches every finished turn
 * to the registered adapter for its binding's scope kind. Idempotent — only the
 * first call wires the callback; adapters resolve at fire time, so registration
 * order across orchestrators does not matter. Each call points the callback at
 * its storage, so a re-init (a new app over a new database) never leaves it
 * reading one that was closed.
 */
export function initChatFinishDispatch(storage: DriverStorage): void {
  _dispatchStorage = storage
  if (_dispatchInstalled) return
  _dispatchInstalled = true
  registerAgentFinishCallback((chatId) => {
    const storage = _dispatchStorage
    if (!storage) return
    const binding = storage.getScopedChat(chatId)
    if (!binding) return
    const adapter = adapterFor(binding.scopeKind)
    if (!adapter) return
    handleScopedChatFinish(storage, adapter, binding.id).catch((err) => {
      console.error(`[ScopedChatDriver] finish error binding=${binding.id}:`, err)
    })
  })
}

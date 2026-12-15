/**
 * Route an arrival by the receiving Chat's state. Active chats get a
 * debounced nudge. An idle chat starts a turn. A cold chat may also need
 * a workspace. No runtime or timer owns the underlying pending messages.
 */

import type {
  ScopedChatStorageAdapter,
} from '../storage/interface.js'
import type { FileUIPart } from 'ai'
import type { ScopedChat } from '../types/scoped-chat.js'
import { injectIntoChat } from './ai.js'
import { debounceNotify } from './channel/debounce-manager.js'

const DEFAULT_DEBOUNCE_MS = 3000

export interface ScopedChatDelivery {
  /** Target binding. Status field decides which path runs. */
  binding: ScopedChat
  /** Notification text injected when active. Receives debounced event count. */
  injectNotification: (count: number) => string
  /** User message used to start a fresh turn for idle / offline bindings. */
  wakePrompt: string
  /**
   * Provision (or look up) the worktree workspace_id for this binding.
   * Called only when offline. Return null to skip the wake.
   */
  ensureWorkspace?: () => Promise<number | null>
  /**
   * Start a turn in this Chat with the wake prompt as the user
   * message. Returns the receiving Chat ID. Platform owns system prompt assembly,
   * MCP tool injection, drain start, and any error surfacing.
   */
  startChat: (prompt: string, workspaceId: number | null) => Promise<number>
  /**
   * Files (stored attachment URLs) that go with the message — injected along with
   * the notification when active. A wake passes them itself, in its `startChat`.
   */
  files?: FileUIPart[]
}

export interface RouteOptions {
  /** Override debounce window (default 3000ms). */
  debounceMs?: number
  /** Optional log prefix (e.g. 'Orchestrator', 'Inbox'). */
  logTag?: string
}

// One caller per recipient. Startup is serialized before workspace creation.
export async function deliverToChat(
  storage: ScopedChatStorageAdapter,
  delivery: ScopedChatDelivery,
  options: RouteOptions = {},
): Promise<void> {
  const binding = storage.getScopedChat(delivery.binding.id)
  if (!binding) return
  delivery = { ...delivery, binding }
  const tag = options.logTag ?? 'MessageRouter'
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const debounceKey = `binding:${binding.id}`

  if (binding.status === 'active' && binding.firstStartedAt != null) {
    const chatId = binding.id
    debounceNotify(debounceKey, debounceMs, (count) => {
      const text = delivery.injectNotification(count)
      if (!text) return // Already read while the notification was debounced.
      injectIntoChat(chatId, text, undefined, { mode: 'auto', files: delivery.files })
        .then((result) => {
          if (result.delivery === 'not-sent') {
            console.warn(
              `[${tag}] inject failed for binding=${binding.id} chat=${chatId}: ${result.error} — falling back to wake`,
            )
            // Session ended between status check and inject — reset and retry as wake.
            storage.updateScopedChat(binding.id, { status: 'idle' })
            wakeAndStart(storage, delivery, tag).catch((err) => {
              console.error(`[${tag}] fallback wake error for binding=${binding.id}:`, err)
            })
          }
        })
        .catch((err) => {
          console.error(`[${tag}] inject error for binding=${binding.id}:`, err)
        })
    })
    return
  }

  // idle / offline / completed — wake.
  await wakeAndStart(storage, delivery, tag)
}

/**
 * Wake an idle/offline binding: ensure workspace if needed, then start a chat.
 * Status is set 'active' before startChat (so a concurrent message routes via
 * inject path) and reverted to 'idle' on failure.
 */
const starting = new Map<number, Promise<void>>()
function wakeAndStart(storage: ScopedChatStorageAdapter, delivery: ScopedChatDelivery, tag: string): Promise<void> {
  const id = delivery.binding.id
  const pending = starting.get(id)
  if (pending) return pending
  const start = Promise.resolve().then(() => startOnce(storage, delivery, tag)).finally(() => starting.delete(id))
  starting.set(id, start)
  return start
}

async function startOnce(
  storage: ScopedChatStorageAdapter,
  delivery: ScopedChatDelivery,
  tag: string,
): Promise<void> {
  const binding = storage.getScopedChat(delivery.binding.id)
  if (!binding) return
  let workspaceId = binding.workspaceId

  if (workspaceId == null && delivery.ensureWorkspace) {
    try {
      workspaceId = await delivery.ensureWorkspace()
    } catch (err) {
      console.error(
        `[${tag}] ensureWorkspace failed for binding=${binding.id} agent=${binding.agentId}:`,
        err,
      )
      return
    }
    if (workspaceId == null) {
      // Platform signalled "do not wake".
      return
    }
    if (!storage.getScopedChat(binding.id)) return
    storage.updateScopedChat(binding.id, { workspaceId })
  }

  // Mark active before startChat so a fresh inbound message routes via inject path.
  storage.updateScopedChat(binding.id, { status: 'active' })

  try {
    await delivery.startChat(delivery.wakePrompt, workspaceId)
  } catch (err) {
    console.error(
      `[${tag}] startChat failed for binding=${binding.id} agent=${binding.agentId}:`,
      err,
    )
    storage.updateScopedChat(binding.id, { status: 'idle' })
    throw err
  }
  storage.updateScopedChat(binding.id, { firstStartedAt: Date.now() })
}

/**
 * Reset a binding's status to 'idle' on chat finish. Caller (orchestrator)
 * is responsible for checking unread messages afterwards and re-waking if
 * needed — that logic stays platform-specific because the unread query
 * differs per stream (channel_messages vs inbox).
 */
export function markChatIdle(
  storage: ScopedChatStorageAdapter,
  executionChatId: number,
): void {
  storage.updateScopedChat(executionChatId, { status: 'idle' })
}

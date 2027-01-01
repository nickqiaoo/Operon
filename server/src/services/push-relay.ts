// Relays inbox notifications to the user's phones as APNs / FCM pushes.
//
// This machine is the only one that knows a turn finished or a task moved, but
// it holds no APNs or FCM credentials — those are per-developer-account secrets
// and cannot be handed to every machine running operon — and it does not know
// which phones the account owns. The broker has both, so the node posts the
// message there with its node token and the broker fans it out. See
// broker/apns.go.
//
// Entirely best-effort. A machine that never connected to the SaaS has no
// broker URL or node token and simply skips.

import type { NotificationSeverity } from '../types/notification.js'
import { getSaasConfig } from '../gateway/saas/config.js'
import { BROKER_URL } from '../gateway/saas/broker.js'
import { brokerHttpBase } from '../../../tunnel-agent/src/saasConfig.js'
import { isDesktopUserPresent } from './desktop-presence.js'
import { brokerUsable } from './direct-link.js'

export interface PushMessage {
  icon?: import('../../../shared/notification-sender.js').NotificationIcon
  severity: NotificationSeverity
  /** The inbox row's coalescing key ('chat:42'); the broker reuses it as the
   *  APNs collapse-id so repeats replace the banner instead of stacking. */
  sourceKey: string
  title: string
  body?: string
  chatId?: number
  taskId?: number
  /** Needed on the phone to switch context before opening the target. */
  projectId?: number
  workspaceId?: number
  kind?: string
}

/** Timeout so a slow broker can never hold up a chat turn's completion path. */
const PUSH_TIMEOUT_MS = 5_000

/**
 * Floor on how often one source may buzz a phone. The inbox has no such limit —
 * it is a list you choose to look at — but a notification is an interruption,
 * and a source that fires in a tight loop would otherwise ring once per event.
 * Backstop only: the callers are expected not to produce bursts in the first
 * place (see the `first` flag in chat-pending-input.ts).
 */
const PUSH_MIN_INTERVAL_MS = 60_000

const lastPushBySource = new Map<string, number>()

// These stay informational in Focus. Callers check visibility and quiet hours.
const PUSHED_INFO_KINDS: ReadonlySet<string> = new Set(['chat_complete', 'assistant_message', 'bot_message'])

/**
 * Recheck held notifications until the user steps away or handles them.
 * The desktop presence probe already accounts for the idle threshold.
 */
const DEFERRED_RECHECK_MS = 30_000

/** Matches the broker's apns-expiration: past this the push would not be delivered anyway. */
const DEFERRED_MAX_MS = 60 * 60_000

/** One held push per source; a newer event for the same source replaces it. */
const deferredBySource = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Deliver to the user's phones, if this is worth interrupting them for.
 *
 * `stillPending` reports whether the event still needs the user (inbox row
 * unread, approval unanswered). It is consulted only when the push was held
 * because the user was at the desktop; omitting it means "always still pending".
 */
export function relayPush(message: PushMessage, stillPending?: () => boolean): void {
  if (message.severity !== 'action' && !PUSHED_INFO_KINDS.has(message.kind ?? '')) return
  if (!message.title) return
  // Pushes go out through Broker: none while it is not used.
  if (!brokerUsable()) return

  cancelDeferred(message.sourceKey)
  if (!isDesktopUserPresent()) {
    logPush('sending now, user not at desktop', message)
    sendPush(message)
    return
  }

  logPush('holding, user at desktop', message)
  const heldAt = Date.now()
  const recheck = () => {
    deferredBySource.delete(message.sourceKey)
    if (stillPending && !stillPending()) {
      logPush('dropped, handled while held', message)
      return
    }
    if (Date.now() - heldAt >= DEFERRED_MAX_MS) {
      logPush('dropped, held past expiration', message)
      return
    }
    if (isDesktopUserPresent()) {
      schedule()
      return
    }
    logPush('sending after hold, user left desktop', message)
    sendPush(message)
  }
  const schedule = () => {
    const timer = setTimeout(recheck, DEFERRED_RECHECK_MS)
    timer.unref?.()
    deferredBySource.set(message.sourceKey, timer)
  }
  schedule()
}

/**
 * Deliver at once, also while the user is at this desktop: for what a phone can
 * answer and that will not wait for them to walk away.
 */
export function relayPushNow(message: PushMessage): void {
  if (!brokerUsable()) return
  logPush('sending now, answerable on the phone', message)
  sendPush(message)
}

/** One line per decision, so "why did my phone buzz" can be answered from operon.log. */
function logPush(decision: string, message: PushMessage): void {
  console.log(`[Push] ${decision}: source=${message.sourceKey} kind=${message.kind ?? '-'}`)
}

function cancelDeferred(sourceKey: string): void {
  const timer = deferredBySource.get(sourceKey)
  if (timer === undefined) return
  clearTimeout(timer)
  deferredBySource.delete(sourceKey)
}

function sendPush(message: PushMessage): void {
  const cfg = getSaasConfig()
  if (!cfg.nodeToken) return

  const now = Date.now()
  // A reply must never throttle a subsequent approval in the same chat.
  const isReply = message.kind === 'chat_complete'
  const throttleKey = isReply ? `reply:${message.sourceKey}` : message.sourceKey
  const last = lastPushBySource.get(throttleKey)
  if (last !== undefined && now - last < PUSH_MIN_INTERVAL_MS) {
    logPush('skipped, throttled', message)
    return
  }
  pruneThrottleMap(now)
  lastPushBySource.set(throttleKey, now)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS)

  void fetch(`${brokerHttpBase(BROKER_URL)}/agent/push`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.nodeToken}`,
    },
    // Push alerts pass through the broker outside the encrypted chat channel.
    // Keep the deep link, but leave the chat title and reply preview in Focus.
    body: JSON.stringify(isReply ? { ...message, title: 'Operon', body: 'Your agent replied.' } : message),
    signal: controller.signal,
  })
    .catch(() => {
      // Offline, broker down, or push not configured on the broker. The inbox
      // row is already written either way, so the user still sees it in-app.
    })
    .finally(() => clearTimeout(timer))
}

/** Drop entries that can no longer suppress anything, so a long-lived process
 *  does not accumulate one row per chat it ever notified about. */
function pruneThrottleMap(now: number): void {
  if (lastPushBySource.size < 64) return
  for (const [key, at] of lastPushBySource) {
    if (now - at >= PUSH_MIN_INTERVAL_MS) lastPushBySource.delete(key)
  }
}

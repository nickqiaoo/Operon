/**
 * A running session receives nudges. Its inbox entries remain pending
 * until a read, a held send, or a successful wake settles that exact batch.
 *
 *  - `nudgeActivePeers` — an agent posted: tell every *running* peer session
 *    in the channel that new messages are waiting (steer only, debounced).
 *    Idle peers are not woken by it; they see it on their next wake. (Members
 *    an agent @mentions in the main channel are woken — `routeChannelMentions`
 *    in threads.ts — within the same follow-up bound.)
 *  - `selectHeldMessages` — send_message's soft gate: if others posted since
 *    the sender last read, return those instead of posting.
 *  - `planRewake` — on turn end, re-wake for unread human messages, but only a
 *    bounded number of times for agent-only messages. The count lives in the
 *    binding's metadata so a restart doesn't reset it.
 */

import type { ScopedChatStorageAdapter, ChannelStorageAdapter } from '../../storage/interface.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { ChannelMessage } from '../../types/channel.js'
import { injectIntoChat } from '../ai.js'
import { cancelDebounce, debounceNotify } from './debounce-manager.js'
import { canWake, streamOfChat, streamTarget, unreadIn } from './session-stream.js'

/** Agent-only follow-up wakes allowed before a human speaks again. */
export const MAX_AGENT_FOLLOW_UPS = 5

const PEER_NUDGE_DEBOUNCE_MS = 3000
const FOLLOW_UPS_KEY = 'peerFollowUps'

// ---- send_message soft gate ----

/**
 * Messages that should hold the agent's send. `unread` already excludes the
 * agent's own messages. System notices alone never hold a send; when something
 * else does, they are shown alongside it.
 */
export function selectHeldMessages(unread: ChannelMessage[]): ChannelMessage[] {
  return unread.some(canWake) ? unread.filter((m) => !m.deferUntilNextTurn) : []
}

// Reserve space for what woke this session, then include the latest
// accompanying posts. Delivery timing never changes their chronological order.
export function selectWakeMessages(unread: ChannelMessage[], limit: number) {
  const priority = (m: ChannelMessage) => canWake(m) && (m.important || m.senderType === 'human')
  const shown = unread.filter(priority).slice(0, limit)
  const others = unread.filter((m) => !priority(m))
  // An ordinary peer post can itself cause a bounded follow-up.
  if (!shown.length && limit > 0) {
    const trigger = others.findIndex(canWake)
    if (trigger >= 0) shown.push(...others.splice(trigger, 1))
  }
  const omitted = others.splice(0, Math.max(0, others.length + shown.length - limit))
  shown.push(...others)
  shown.sort((a, b) => a.id - b.id)
  return { shown, omitted }
}

// ---- Turn-end re-wake planning ----

export type RewakePlan =
  { kind: 'wake'; followUp: number } | { kind: 'skip'; reason: 'nothing-new' | 'follow-up-limit' }

/**
 * Decide whether a finished turn should be followed by another one.
 * `followUp` is 0 for a wake caused by a human message, N for the Nth
 * consecutive wake caused only by other agents' messages.
 */
export function planRewake(
  unread: ChannelMessage[],
  priorFollowUps: number,
  maxFollowUps = MAX_AGENT_FOLLOW_UPS,
): RewakePlan {
  if (unread.some((m) => canWake(m) && m.senderType === 'human')) return { kind: 'wake', followUp: 0 }
  if (!unread.some((m) => canWake(m) && m.senderType === 'agent')) return { kind: 'skip', reason: 'nothing-new' }
  const followUp = priorFollowUps + 1
  if (followUp > maxFollowUps) return { kind: 'skip', reason: 'follow-up-limit' }
  return { kind: 'wake', followUp }
}

type FollowUpStorage = Pick<ScopedChatStorageAdapter, 'getScopedChat' | 'updateScopedChat'>

export function readFollowUps(binding: Pick<ScopedChat, 'metadata'> | null | undefined): number {
  const n = binding?.metadata?.[FOLLOW_UPS_KEY]
  return typeof n === 'number' && n > 0 ? n : 0
}

export function getFollowUps(storage: FollowUpStorage, executionChatId: number): number {
  return readFollowUps(storage.getScopedChat(executionChatId))
}

export function setFollowUps(storage: FollowUpStorage, executionChatId: number, n: number): void {
  const binding = storage.getScopedChat(executionChatId)
  if (!binding || readFollowUps(binding) === Math.max(n, 0)) return
  const metadata = { ...(binding.metadata ?? {}) }
  if (n > 0) metadata[FOLLOW_UPS_KEY] = n
  else delete metadata[FOLLOW_UPS_KEY]
  storage.updateScopedChat(executionChatId, { metadata: Object.keys(metadata).length > 0 ? metadata : null })
}

// ---- Nudges ----

/** "from Alice, agent-b and 2 others" — who the unread messages are from (system notices skipped). */
export function describeSenders(messages: ChannelMessage[]): string {
  const names = [...new Set(messages.filter((m) => m.senderType !== 'system').map((m) => m.senderName))]
  if (names.length === 0) return ''
  if (names.length <= 3) return ` from ${names.join(', ')}`
  return ` from ${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
}

/** `where` is the stream's target: '#general' or '#general:0000002a'. */
export function buildPeerNudge(count: number, where: string, senders: string): string {
  return (
    `[System notification: ${count} new message(s) in ${where}${senders}. ` +
    `Unread messages are available through check_messages.]`
  )
}

type PeerStorage = Pick<
  ScopedChatStorageAdapter,
  'listChatsInScope' | 'getScopedChat' | 'findScopedChat' | 'settleStream' | 'hasWakeMessage'
> &
  Pick<
    ChannelStorageAdapter,
    'getThread' | 'getChannelMessage' | 'getUnreadChannelMessages' | 'getUnreadThreadMessages'
  >

const debounceKey = (executionChatId: number) => `peer:${executionChatId}`

/** Drop a binding's pending peer nudge (its turn ended; re-wake planning covers it). */
export function cancelPeerNudge(executionChatId: number): void {
  cancelDebounce(debounceKey(executionChatId))
}

/**
 * An agent posted: nudge every other session reading where it posted — the
 * channel sessions for a main-channel message, the thread's sessions for a
 * thread reply — that is currently running. Fire-and-forget.
 */
export function nudgeActivePeers(
  storage: PeerStorage,
  channel: { id: number; name: string },
  message: ChannelMessage,
): void {
  if (message.senderType !== 'agent') return
  const sessions =
    message.threadRootId != null
      ? storage.listChatsInScope('thread', String(message.threadRootId))
      : storage.listChatsInScope('app', String(channel.id))
  for (const binding of sessions) {
    if (isSender(binding, message)) continue
    if (binding.status !== 'active' || binding.firstStartedAt == null) continue
    if (!storage.hasWakeMessage(binding.id, message.id)) continue
    const executionChatId = binding.id
    const chatId = binding.id
    debounceNotify(debounceKey(executionChatId), PEER_NUDGE_DEBOUNCE_MS, () => {
      flushPeerNudge(storage, executionChatId, chatId, channel).catch((err) => {
        console.error(`[PeerAwareness] nudge failed binding=${executionChatId}:`, err)
      })
    })
  }
}

async function flushPeerNudge(
  storage: PeerStorage,
  executionChatId: number,
  chatId: number,
  channel: { id: number; name: string },
): Promise<void> {
  // The turn may have ended (or a new one started) during the quiet period.
  const binding = storage.getScopedChat(executionChatId)
  if (!binding || binding.status !== 'active' || binding.id !== chatId) return

  const stream = streamOfChat(storage, binding)
  if (!stream) return
  // Already read (check_messages / a held send) during the quiet period.
  const unread = unreadIn(storage, binding.agentId, stream).filter(canWake)
  if (unread.length === 0) return

  // Steer only, and no wake on failure: a follow-up would queue a whole extra
  // turn, bypassing the follow-up limit. Turn-end planning covers the rest.
  const where = streamTarget(channel.name, stream)
  const receipt = await injectIntoChat(
    chatId,
    buildPeerNudge(unread.length, where, describeSenders(unread)),
    undefined,
    {
      mode: 'steer',
    },
  )
  if (receipt.delivery === 'not-sent') {
    console.log(`[PeerAwareness] nudge not delivered binding=${executionChatId}: ${receipt.error ?? 'unknown'}`)
  }
}

/** Whether `binding` is the session that posted `message` (older rows carry no binding: the agent then). */
export function isSender(binding: Pick<ScopedChat, 'id' | 'agentId'>, message: ChannelMessage): boolean {
  if (message.senderChatId != null) return message.senderChatId === binding.id
  return message.senderType === 'agent' && message.senderId === binding.agentId
}

/**
 * Which messages an agent session reads. An agent has one session per channel
 * (an 'app' binding) and one per thread it works in (a 'thread' binding):
 *
 *   channel stream — the main channel, plus replies in threads nobody owns yet
 *   thread stream  — the replies in that one thread
 *
 * Pending deliveries, receipts and "what to call it in a prompt" all follow from the
 * stream, so every caller goes through here instead of reading binding.scopeKey.
 */

import type { ScopedChatStorageAdapter, ChannelStorageAdapter } from '../../storage/interface.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { ChannelMessage } from '../../types/channel.js'
import { toShortId } from '../agent-comm/channel-message-format.js'

export type SessionStream =
  { kind: 'channel'; channelId: number } | { kind: 'thread'; channelId: number; rootMessageId: number }

type StreamStorage = Pick<
  ChannelStorageAdapter,
  'getThread' | 'getChannelMessage' | 'getUnreadChannelMessages' | 'getUnreadThreadMessages'
> &
  Pick<ScopedChatStorageAdapter, 'findScopedChat' | 'settleStream'>

/** The stream a binding's session reads, or null for bindings that are not channel sessions (task, IM…). */
export function streamOfChat(
  storage: Pick<ChannelStorageAdapter, 'getThread' | 'getChannelMessage'>,
  binding: Pick<ScopedChat, 'scopeKind' | 'scopeKey'>,
): SessionStream | null {
  const key = Number(binding.scopeKey)
  if (!Number.isFinite(key)) return null
  if (binding.scopeKind === 'app') return { kind: 'channel', channelId: key }
  if (binding.scopeKind === 'thread') {
    const channelId = storage.getThread(key)?.channelId ?? storage.getChannelMessage(key)?.channelId
    return channelId != null ? { kind: 'thread', channelId, rootMessageId: key } : null
  }
  return null
}

export function unreadIn(storage: StreamStorage, agentId: number, stream: SessionStream): ChannelMessage[] {
  return stream.kind === 'channel'
    ? storage.getUnreadChannelMessages(agentId, stream.channelId)
    : storage.getUnreadThreadMessages(agentId, stream.rootMessageId)
}

/** Only these entries can trigger a notification, hold, retry or recovery. */
export function canWake(message: ChannelMessage): boolean {
  return !message.deferUntilNextTurn && message.senderType !== 'system'
}

export function markReadIn(
  storage: StreamStorage,
  agentId: number,
  stream: SessionStream,
  messages: ChannelMessage[],
): void {
  const chat =
    stream.kind === 'channel'
      ? storage.findScopedChat('app', String(stream.channelId), agentId)
      : storage.findScopedChat('thread', String(stream.rootMessageId), agentId)
  if (chat)
    storage.settleStream(
      chat.id,
      messages.map((m) => m.id),
    )
}

/** How a prompt or tool names the stream: '#general' or '#general:0000002a'. */
export function streamTarget(channelName: string, stream: SessionStream): string {
  return stream.kind === 'channel' ? `#${channelName}` : `#${channelName}:${toShortId(stream.rootMessageId)}`
}

/** The thread target for a root message. */
export function threadTarget(channelName: string, rootMessageId: number): string {
  return `#${channelName}:${toShortId(rootMessageId)}`
}

import { parseCommand } from '../../gateway/im/interactive/parse-command.js'
import type { ThreadStorage } from './threads.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { Agent, Channel, ChannelMessage, ChannelThread } from '../../types/channel.js'
import { threadTarget } from './session-stream.js'

function memberAgents(storage: ThreadStorage, channelId: number): Agent[] {
  return storage
    .listMembers(channelId)
    .map((m) => storage.getAgent(m.agentId))
    .filter((a): a is Agent => a != null)
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Channel members @mentioned in `content`, in the order they appear. */
export function mentionedMembers(storage: ThreadStorage, channelId: number, content: string): Agent[] {
  const found: Array<{ agent: Agent; at: number }> = []
  for (const agent of memberAgents(storage, channelId)) {
    const re = new RegExp(`(^|[^\\w@])@${escapeRegExp(agent.name)}(?![\\w-])`, 'i')
    const m = re.exec(content)
    if (m) found.push({ agent, at: m.index })
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.agent)
}

/** null keeps the ordinary broadcast / peer notification rules. */
export function wakeTargets(
  message: ChannelMessage,
  mentions: number[],
  ownerId: number | null,
  purpose: 'post' | 'thread-brief',
): Set<number> | null {
  if (mentions.length) return new Set(mentions)
  if (ownerId != null && (message.senderType === 'human' || purpose === 'thread-brief')) {
    return new Set([ownerId])
  }
  return null
}

// ---- Sessions ----

/** One independent Bot session per channel, created on first delivery. */
export function ensureChannelSession(
  storage: ThreadStorage,
  channel: Pick<Channel, 'id' | 'name' | 'projectId'>,
  agentId: number,
): ScopedChat {
  const existing = storage.findScopedChat('app', String(channel.id), agentId)
  if (existing) return existing
  return storage.ensureScopedChat({
    agentId,
    scopeKind: 'app',
    scopeKey: String(channel.id),
    scopeDisplayName: `#${channel.name}`,
    channelKind: 'channel',
    projectId: channel.projectId,
    status: 'offline',
  })
}

export function ensureThreadChat(storage: ThreadStorage, thread: ChannelThread, agentId: number): ScopedChat {
  const existing = storage.findScopedChat('thread', String(thread.rootMessageId), agentId)
  if (existing) return existing
  const channel = storage.getChannel(thread.channelId)
  return storage.ensureScopedChat({
    agentId,
    scopeKind: 'thread',
    scopeKey: String(thread.rootMessageId),
    scopeDisplayName: channel ? `${threadTarget(channel.name, thread.rootMessageId)}` : null,
    channelKind: 'channel',
    projectId: channel?.projectId ?? null,
    workspaceId: thread.workspaceId ?? null,
    status: 'offline',
  })
}

/** Strip leading `@name` mentions off the text; return the mentioned names + the remainder. */
export function splitLeadingMentions(text: string): { mentions: string[]; rest: string } {
  const mentions: string[] = []
  let rest = text.trimStart()
  const re = /^@(\S+)\s*/
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    mentions.push(m[1])
    rest = rest.slice(m[0].length)
  }
  return { mentions, rest }
}

export function isResetCommand(content: string): boolean {
  const parsed = parseCommand(splitLeadingMentions(content).rest)
  return parsed.isCommand && parsed.commandName === 'reset'
}

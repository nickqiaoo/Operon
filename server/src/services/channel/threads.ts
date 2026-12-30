/**
 * Channel threads as units of work.
 *
 * A thread hangs off one root message and has an owner: the agent doing the
 * work there. Each agent working in a thread does so in its own *thread
 * session* (a 'thread' binding), separate from its channel session:
 *
 *   - the channel session takes work on with open_thread: it claims the thread,
 *     posts a brief there and the owner's thread session starts on it;
 *   - the thread session reads only that thread, works, and reports back with
 *     update_thread (status / summary, optionally a message in the main channel).
 *
 * Everything that passes between sessions is an ordinary message someone can
 * read — the brief, a follow-up forwarded into the thread, the result posted
 * back — so there is no hidden channel between them.
 *
 * History belongs to the whole thread. The inbox stores wake eligibility
 * separately for each session when the message is inserted.
 *
 * Routing a thread reply:
 *   human → named members, else the owner, else all remaining participants
 *   human, no members, no owner→ the channel sessions (whoever takes it calls open_thread)
 *   agent from inside the thread → nudge running participants; wake mentioned members (bounded)
 *   agent forwarding from a channel session → mentions, otherwise the owner
 *
 * Starting sessions lives in the orchestrator; it registers the two delivery
 * functions here at init, so the agent-facing tools need not import it.
 */

import type { ProjectStorageAdapter, ScopedChatStorageAdapter, ChannelStorageAdapter } from '../../storage/interface.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type {
  Channel,
  ChannelMessage,
  ChannelThread,
  ChannelThreadStatus,
  ChannelThreadView,
  WaitingSession,
} from '../../types/channel.js'
import { emitChannelEvent, publishChannelMessage, publishChannelUnread } from '../channel-bus.js'
import { listPendingApprovals } from '../ai/chat-pending-input.js'
import { getFollowUps, MAX_AGENT_FOLLOW_UPS, nudgeActivePeers, setFollowUps } from './peer-awareness.js'
import { getHeadSha } from '../git.js'
import { provisionWorkspace } from '../workspace-provision.js'
import { threadTarget } from './session-stream.js'

export type ThreadStorage = ChannelStorageAdapter & ScopedChatStorageAdapter

interface ThreadDelivery {
  /** Deliver to a thread session (inject when running, else wake it). */
  toThreadSession(binding: ScopedChat): Promise<void>
  /** Deliver a message to every member's channel session. */
  toChannelSessions(channelId: number, message: ChannelMessage): Promise<void>
  /** Wake one channel session for what is unread in its channel. */
  toChannelSession(binding: ScopedChat): Promise<void>
}

let delivery: ThreadDelivery | null = null

export function registerThreadDelivery(d: ThreadDelivery): void {
  delivery = d
}

// ---- Reading ----

export function threadView(storage: ThreadStorage, thread: ChannelThread): ChannelThreadView {
  const sessions = storage.listChatsInScope('thread', String(thread.rootMessageId))
  return {
    ...thread,
    participantAgentIds: sessions.map((b) => b.agentId),
    activeAgentIds: sessions.filter((b) => b.status === 'active').map((b) => b.agentId),
    waiting: waitingSessions(sessions),
  }
}

/**
 * Which of these sessions are blocked on a person (an approval or a question).
 * Nobody watches an agent's own chat, so the channel shows these where the
 * session lives — in its thread, or above the channel's composer.
 */
export function waitingSessions(sessions: ScopedChat[]): WaitingSession[] {
  const waiting: WaitingSession[] = []
  for (const b of sessions) {
    if (b.firstStartedAt == null) continue
    const pending = listPendingApprovals(b.id)
    if (pending.length > 0)
      waiting.push({ agentId: b.agentId, chatId: b.id, approvalIds: pending.map((p) => p.approvalId) })
  }
  return waiting
}

/** The channel sessions of a channel that are waiting on a person. */
export function channelSessionsWaiting(storage: ThreadStorage, channelId: number): WaitingSession[] {
  return waitingSessions(storage.listChatsInScope('app', String(channelId)))
}

/**
 * A chat's pending input changed: if it is a channel or thread session's chat,
 * tell that channel's viewers so the approval shows where the session lives.
 */
export function onSessionInputChanged(storage: ThreadStorage, chatId: number): void {
  const binding = storage.getScopedChat(chatId)
  if (!binding) return
  if (binding.scopeKind === 'thread') {
    emitThreadUpdated(storage, Number(binding.scopeKey))
  } else if (binding.scopeKind === 'app') {
    const channelId = Number(binding.scopeKey)
    emitChannelEvent(channelId, { type: 'sessions_waiting', data: channelSessionsWaiting(storage, channelId) })
    // The sidebar's amber count, for channels not on screen.
    publishChannelUnread(storage, channelId)
  }
}

/** Push the thread's current state to the channel's viewers. */
export function emitThreadUpdated(storage: ThreadStorage, rootMessageId: number): void {
  const thread = storage.getThread(rootMessageId)
  if (!thread) return
  emitChannelEvent(thread.channelId, { type: 'thread_updated', data: threadView(storage, thread) })
  // Its sessions' approvals and its status feed the channel's amber count.
  publishChannelUnread(storage, thread.channelId)
}

/**
 * The root message a thread in `channelId` hangs off, or an error saying why
 * `rootId` can't be one. Threads cannot be nested, so a reply is never a root.
 */
export function resolveThreadRoot(
  storage: Pick<ChannelStorageAdapter, 'getChannelMessage'>,
  channelId: number,
  rootId: number,
): { root: ChannelMessage } | { error: string } {
  if (!Number.isFinite(rootId) || rootId <= 0) return { error: 'Invalid message id.' }
  const root = storage.getChannelMessage(rootId)
  if (!root || root.channelId !== channelId) return { error: 'No such message in this channel.' }
  if (root.threadRootId != null) return { error: 'That message is itself a thread reply; threads cannot be nested.' }
  if (root.senderType === 'system') return { error: 'Threads cannot be started on system notices.' }
  return { root }
}

import { mentionedMembers, ensureChannelSession, ensureThreadChat } from './stream-targets.js'
export { mentionedMembers, ensureChannelSession, ensureThreadChat }

/** Ensure the thread row for a root a human is replying under; the root's agent author owns it. */
export function ensureThreadForHumanReply(storage: ThreadStorage, root: ChannelMessage): ChannelThread {
  const existing = storage.getThread(root.id)
  if (existing) return existing
  const authorIsMember =
    root.senderType === 'agent' &&
    root.senderId != null &&
    storage.listMembers(root.channelId).some((m) => m.agentId === root.senderId)
  const thread = storage.ensureThread({
    rootMessageId: root.id,
    channelId: root.channelId,
    ownerAgentId: authorIsMember ? root.senderId : null,
    createdByType: 'human',
  })
  emitThreadUpdated(storage, root.id)
  return thread
}

// ---- Agent tools ----

export type OpenThreadResult =
  | { status: 'opened'; target: string; owner: string; messageId: number; branch?: string }
  /**
   * Someone else owns it; `latest` is what the thread says so far (the owner's
   * brief first), so the caller can tell whether it has anything to add.
   */
  | { status: 'taken'; target: string; owner: string; latest: ThreadExcerpt[] }
  /** The owner already has a session working this thread: nothing was posted. */
  | { status: 'exists'; target: string; owner: string }

/** A thread reply as shown to an agent that didn't get the thread. */
export interface ThreadExcerpt {
  sender: string
  content: string
}

const TAKEN_EXCERPT_COUNT = 3
const TAKEN_EXCERPT_CHARS = 1500

/** The thread's first reply (normally the owner's brief) and its latest ones, trimmed. */
function threadExcerpt(storage: ThreadStorage, rootMessageId: number): ThreadExcerpt[] {
  const replies = storage.listThreadReplies(rootMessageId).filter((m) => m.senderType !== 'system')
  const picked =
    replies.length <= TAKEN_EXCERPT_COUNT ? replies : [replies[0], ...replies.slice(-(TAKEN_EXCERPT_COUNT - 1))]
  return picked.map((m) => ({
    sender: m.senderName,
    content: m.content.length > TAKEN_EXCERPT_CHARS ? `${m.content.slice(0, TAKEN_EXCERPT_CHARS)}…` : m.content,
  }))
}

/**
 * open_thread: take on the work under `root` — claim the thread for `ownerId`
 * (default: the caller), post the caller's brief there, and start the owner's
 * thread session on it. One thread per message: if another agent already owns
 * it, nothing is posted and the result says who, with what the thread says so
 * far — the caller may still have something to pass on to the owner.
 */
export async function openThread(
  storage: ThreadStorage & Pick<ProjectStorageAdapter, 'getProject' | 'createWorkspace'>,
  input: {
    channel: Channel
    root: ChannelMessage
    callerAgentId: number
    callerChatId: number | null
    ownerAgentId: number
    worktree?: 'shared' | 'new'
    directory?: 'shared' | 'new'
    brief: string
  },
): Promise<OpenThreadResult> {
  const { channel, root } = input
  const target = threadTarget(channel.name, root.id)
  const ownerName = storage.getAgent(input.ownerAgentId)?.name ?? `Agent ${input.ownerAgentId}`

  let thread = storage.getThread(root.id)
  const separate = input.directory === 'new'
  if (separate && input.worktree === 'new') throw new Error('Choose a new folder or a Git worktree, not both.')
  const canClaim = thread?.ownerAgentId == null || thread.ownerAgentId === input.ownerAgentId
  const changeDirectory =
    (separate && !thread?.separateDirectory) || (input.worktree === 'new' && thread?.workspaceId == null)
  if (canClaim && changeDirectory) {
    if (
      thread?.workspaceId != null ||
      thread?.separateDirectory ||
      storage.listChatsInScope('thread', String(root.id)).length
    ) {
      throw new Error('This thread already started. Open a new thread to use a separate directory.')
    }
  }
  let workspace
  if (canClaim && input.worktree === 'new' && thread?.workspaceId == null) {
    const project = channel.projectId != null && storage.getProject(channel.projectId)
    if (!project) throw new Error('A new worktree requires a channel linked to a repository.')
    const base = await getHeadSha(project.rootPath)
    if (!base) throw new Error('Cannot determine the linked repository HEAD.')
    workspace = await provisionWorkspace(storage, {
      projectId: project.id,
      name: `#${channel.name} · thread ${root.id}`,
      branch: `operon/thread-${root.id}`,
      base,
    })
    // Git yields to other messages. Never move an already running thread or
    // deliver a brief after the channel or either membership has gone away.
    thread = storage.getThread(root.id)
    const members = storage.listMembers(channel.id)
    if (
      storage.getChannel(channel.id)?.projectId !== project.id ||
      ![input.callerAgentId, input.ownerAgentId].every((id) => members.some((m) => m.agentId === id)) ||
      (input.callerChatId != null && !storage.getScopedChat(input.callerChatId)) ||
      (thread?.ownerAgentId != null && thread.ownerAgentId !== input.ownerAgentId) ||
      storage.listChatsInScope('thread', String(root.id)).length
    ) {
      throw new Error(
        `Thread changed during setup. Nothing was posted. Worktree retained at ${workspace.worktreePath}.`,
      )
    }
  }
  thread ??= storage.ensureThread({
    rootMessageId: root.id,
    channelId: channel.id,
    ownerAgentId: null,
    createdByType: 'agent',
    createdById: input.callerAgentId,
  })
  if (thread.ownerAgentId == null) thread = storage.claimThread(root.id, input.ownerAgentId) ?? thread
  if (thread.ownerAgentId !== input.ownerAgentId) {
    const current = thread.ownerAgentId != null ? storage.getAgent(thread.ownerAgentId)?.name : null
    return { status: 'taken', target, owner: current ?? 'someone else', latest: threadExcerpt(storage, root.id) }
  }
  // Already being worked by its owner's session (a second open_thread arriving
  // late, or a repeat): posting the brief again would reopen a finished thread
  // and wake its session on a duplicate. Follow-ups go in with send_message.
  if (storage.findScopedChat('thread', String(root.id), input.ownerAgentId) != null) {
    return { status: 'exists', target, owner: ownerName }
  }
  if (separate || workspace || thread.status !== 'open') {
    thread = storage.updateThread(root.id, {
      status: 'open',
      workspaceId: workspace?.id,
      separateDirectory: separate || undefined,
    })!
  }

  const caller = storage.getAgent(input.callerAgentId)
  // The brief is the caller's channel session's message — never "the owner's
  // own", or a thread the caller keeps would hide it from its own thread session.
  const callerChatId = input.callerChatId ?? ensureChannelSession(storage, channel, input.callerAgentId).id
  const brief = storage.createMessage(
    {
      channelId: channel.id,
      threadRootId: root.id,
      senderType: 'agent',
      senderId: input.callerAgentId,
      senderName: caller?.name ?? String(input.callerAgentId),
      content: input.brief,
      senderChatId: callerChatId,
    },
    'thread-brief',
  )
  publishChannelMessage(storage, brief)
  nudgeActivePeers(storage, channel, brief)

  const session = ensureThreadChat(storage, thread, input.ownerAgentId)
  // Handed work by a channel session: a fresh start, not an agent follow-up.
  setFollowUps(storage, session.id, 0)
  emitThreadUpdated(storage, root.id)
  // Starting a session can take a while; the tool call doesn't wait for it.
  void deliverToSession(session)
  return {
    status: 'opened',
    target,
    owner: ownerName,
    messageId: brief.id,
    ...(workspace && { branch: workspace.branchName }),
  }
}

/**
 * update_thread: the owner reports the thread's state. `channelMessage` also
 * posts a message in the main channel — a report, so it wakes only the members
 * it @mentions: the other channel sessions read it with their next messages.
 */
export function reportThread(
  storage: ThreadStorage,
  input: {
    thread: ChannelThread
    channel: Channel
    agentId: number
    executionChatId: number | null
    status?: ChannelThreadStatus
    summary?: string
    channelMessage?: string
  },
): { channelMessageId: number | null } {
  const { thread, channel } = input
  storage.updateThread(thread.rootMessageId, {
    ...(input.status ? { status: input.status } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
  })
  let channelMessageId: number | null = null
  if (input.channelMessage?.trim()) {
    const agent = storage.getAgent(input.agentId)
    const message = storage.createMessage({
      channelId: channel.id,
      senderType: 'agent',
      senderId: input.agentId,
      senderName: agent?.name ?? String(input.agentId),
      content: input.channelMessage,
      senderChatId: input.executionChatId,
    })
    publishChannelMessage(storage, message)
    void routeChannelMentions(storage, channel, message).catch((err) => {
      console.error('[Threads] channel mention routing failed:', err)
    })
    channelMessageId = message.id
  }
  emitThreadUpdated(storage, thread.rootMessageId)
  return { channelMessageId }
}

/**
 * An agent posted in the main channel: wake the channel session of each member
 * it @mentions. Nobody else is woken — running sessions already got a nudge
 * (`nudgeActivePeers`), idle ones read it on their next wake — so a mention is
 * what makes an agent's message reach a member who isn't running. Bounded like
 * every agent-to-agent wake, so agents mentioning each other can't keep each
 * other running; a human speaking resets the count.
 */
export async function routeChannelMentions(
  storage: ThreadStorage,
  channel: Channel,
  message: ChannelMessage,
): Promise<void> {
  if (message.senderType !== 'agent' || message.threadRootId != null || !delivery) return
  for (const agent of mentionedMembers(storage, channel.id, message.content)) {
    if (agent.id === message.senderId) continue
    const session = storage.findScopedChat('app', String(channel.id), agent.id)
    if (!session || !storage.hasWakeMessage(session.id, message.id)) continue
    // Running: the nudge already told it; its turn-end re-wake picks this up.
    if (session.status === 'active') continue
    const n = getFollowUps(storage, session.id)
    if (n >= MAX_AGENT_FOLLOW_UPS) {
      console.log(`[Threads] channel mention: binding=${session.id} at follow-up limit, leaving message unread`)
      continue
    }
    setFollowUps(storage, session.id, n + 1)
    try {
      await delivery.toChannelSession(session)
    } catch (err) {
      console.error(`[Threads] channel mention delivery to binding=${session.id} failed:`, err)
    }
  }
}

/**
 * Take an agent out of a thread: its thread session stops and goes, so it no
 * longer hears the thread (an @mention brings it back, with the thread so far).
 * If it owned the thread, the thread is nobody's until someone takes it.
 */
export async function removeThreadMember(
  storage: ThreadStorage,
  rootMessageId: number,
  agentId: number,
  stop: (binding: ScopedChat) => Promise<void>,
): Promise<boolean> {
  const thread = storage.getThread(rootMessageId)
  if (!thread) return false
  const binding = storage.findScopedChat('thread', String(rootMessageId), agentId)
  const wasOwner = thread.ownerAgentId === agentId
  if (!binding && !wasOwner) return false
  // Revoke membership and ownership before yielding to runtime shutdown.
  if (binding) storage.closeScopedChat(binding.id)
  if (wasOwner) storage.updateThread(rootMessageId, { ownerAgentId: null })
  emitThreadUpdated(storage, rootMessageId)
  if (binding) await stop(binding)
  return true
}

// ---- Routing ----

async function deliverToSession(binding: ScopedChat): Promise<void> {
  if (!delivery) return
  try {
    await delivery.toThreadSession(binding)
  } catch (err) {
    console.error(`[Threads] delivery to binding=${binding.id} failed:`, err)
  }
}

/**
 * Route a reply in a thread to the sessions it is for (see the table at the
 * top). Called after the message is stored and emitted; `nudgeActivePeers` for
 * agent messages is the sender's business (workspace chat already does it).
 */
export async function routeThreadMessage(
  storage: ThreadStorage,
  channel: Channel,
  message: ChannelMessage,
): Promise<void> {
  const rootId = message.threadRootId
  if (rootId == null) return
  const thread = storage.getThread(rootId)
  if (!thread) {
    console.warn(`[Threads] route: no thread row for root=${rootId}`)
    return
  }

  if (message.senderType === 'human') {
    // Membership, ownership and individual wake flags were committed with the post.
    if (thread.status !== 'open') storage.updateThread(rootId, { status: 'open' })
    const sessions = storage.listChatsInScope('thread', String(rootId))
    emitThreadUpdated(storage, rootId)
    if (!sessions.length && thread.ownerAgentId == null) {
      await delivery?.toChannelSessions(channel.id, message)
      return
    }
    for (const session of sessions) {
      if (!storage.hasWakeMessage(session.id, message.id)) continue
      setFollowUps(storage, session.id, 0)
      await deliverToSession(session)
    }
    return
  }

  if (message.senderType !== 'agent') return
  const mentioned = mentionedMembers(storage, channel.id, message.content).filter((a) => a.id !== message.senderId)

  const sender = message.senderChatId != null ? storage.getScopedChat(message.senderChatId) : null
  let delivered = false

  // Passed on by a channel session (something came up in the main channel): it
  // is for the owner, and it is a handoff — like open_thread, not an agent
  // follow-up, since what prompted it was usually a human in the main channel.
  // An agent's channel session posting into its own thread that has no session
  // yet (details under its answer, a thread it just opened by posting) starts
  // nothing: the thread session starts when someone replies there.
  const selfWithoutSession =
    sender?.agentId === thread.ownerAgentId &&
    storage.findScopedChat('thread', String(rootId), sender?.agentId ?? -1) == null
  if (sender?.scopeKind === 'app' && thread.ownerAgentId != null && !selfWithoutSession) {
    const session = ensureThreadChat(storage, thread, thread.ownerAgentId)
    if (session.id !== message.senderChatId && storage.hasWakeMessage(session.id, message.id)) {
      setFollowUps(storage, session.id, 0)
      await deliverToSession(session)
      delivered = true
    }
  }

  for (const agent of mentioned) {
    if (sender?.scopeKind === 'app' && agent.id === thread.ownerAgentId) continue
    const session = storage.findScopedChat('thread', String(rootId), agent.id)
    if (!session || !storage.hasWakeMessage(session.id, message.id)) continue
    // Agent-to-agent wakes are bounded the same way as at turn end, so two
    // agents mentioning each other can't keep each other running.
    const n = getFollowUps(storage, session.id)
    if (n >= MAX_AGENT_FOLLOW_UPS) {
      console.log(`[Threads] route: binding=${session.id} at follow-up limit, leaving message unread`)
      continue
    }
    setFollowUps(storage, session.id, n + 1)
    await deliverToSession(session)
    delivered = true
  }
  if (delivered) emitThreadUpdated(storage, rootId)
}

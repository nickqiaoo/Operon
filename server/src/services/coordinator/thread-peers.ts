import type { UIMessage } from 'ai'
import { threadMessageOf } from '@shared/thread-message'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import type { ChatMeta } from '../../types/chat.js'
import type { ChatTurnFinished } from '../ai/chat-turn-lifecycle.js'
import { extractAssistantText } from '../ai/message-utils.js'
import { selfNodeId } from '../local-identity.js'
import { providerLabel } from './handoff.js'
import { chatBinding } from './role.js'
import { childDirectory, coordinatorRoot } from './runtime.js'

/**
 * Threads of one Project on this machine: who is there and what a turn one of
 * them started counts for. A thread is any chat linked to the project,
 * dispatched by its main chat or added by hand, so membership is read from the
 * link and not from a coordinator role, which a chat added by hand does not
 * have. Every chat turn reads this file, so it imports nothing that starts one;
 * what the tools do is in thread-messages.ts.
 */

/** The names a thread is told up front. The rest are in project_thread_list. */
const MAX_ROSTER = 20

export interface ProjectThread {
  chatId: number
  linkId: string
  projectId: string
  /** The project's main chat. */
  parent: number
  meta: ChatMeta
  title: string
  agent: string
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** The chat as a thread of a project here, or undefined when it cannot talk to others. */
export function projectThread(
  store: CoordinatorStore,
  chatId: number,
  nodeId = selfNodeId(),
): ProjectThread | undefined {
  const link = store.wakes.thread(nodeId, chatId)
  if (!link || link.nodeId !== nodeId) return
  const meta = store.storage.getChatMeta(chatId)
  if (!meta || store.owner(chatId) || store.storage.getChatScope(chatId)) return
  const bound = chatBinding(meta)
  if (bound.kind === 'thread') {
    if (link.origin !== 'dispatched' || bound.binding.remoteParent || bound.binding.parentChatId !== link.parent) return
  } else if (
    bound.kind !== 'none' ||
    link.origin !== 'manual' ||
    meta.tp !== 'chat' ||
    meta.metadata?.workflowAgent ||
    meta.metadata?.assistantSpec
  )
    return
  const owner = store.owner(link.parent)
  if (
    owner?.kind !== 'project' ||
    owner.logicalProjectId !== link.projectId ||
    store.get(nodeId, link.projectId).archived
  )
    return
  const binding = bound.kind === 'thread' ? bound.binding : undefined
  const bot = binding?.botId != null ? store.storage.getAgent(binding.botId)?.name : undefined
  return {
    chatId,
    linkId: link.linkId,
    projectId: link.projectId,
    parent: link.parent,
    meta,
    title: oneLine(binding?.description || meta.title || 'Conversation'),
    agent: bot || (meta.providerId ? providerLabel(meta.providerId) : 'Agent'),
  }
}

/**
 * The thread that started this chat as its helper, to review its card for example.
 * A helper reads the project's board as that thread does and talks to nobody.
 */
export function helpedThread(
  store: CoordinatorStore,
  chatId: number,
  nodeId = selfNodeId(),
): ProjectThread | undefined {
  const bound = chatBinding(store.storage.getChatMeta(chatId))
  if (bound.kind !== 'thread' || bound.binding.operationId || bound.binding.remoteParent) return
  return projectThread(store, bound.binding.parentChatId, nodeId)
}

/** The project's other threads, in the order they joined it. */
export function threadPeers(store: CoordinatorStore, self: ProjectThread, nodeId = selfNodeId()): ProjectThread[] {
  return store
    .get(nodeId, self.projectId)
    .links.flatMap(({ target }) =>
      target.kind === 'chat' && target.nodeId === nodeId && target.id !== self.chatId
        ? (projectThread(store, target.id, nodeId) ?? [])
        : [],
    )
}

/**
 * Who else is on the project, for the agent's standing context. Titles only: a
 * state would change all the time, and every change is told to the agent.
 * Never empty, so the instructions around it stay the same when a peer appears.
 */
export function threadRoster(store: CoordinatorStore, self: ProjectThread, nodeId = selfNodeId()): string {
  const peers = threadPeers(store, self, nodeId)
  if (!peers.length) {
    return 'Other threads working on this project: none right now. Threads may start later: check project_thread_list before deciding there is nobody to ask.'
  }
  const older = peers.length - MAX_ROSTER
  return [
    'Other threads working on this project:',
    ...peers.slice(-MAX_ROSTER).map((peer) => `- ${JSON.stringify(peer.title)} (${peer.agent})`),
    ...(older > 0 ? [`- and ${older} older, in project_thread_list`] : []),
    'Ask them about their part when the code does not answer it. Threads may have started since: check project_thread_list before deciding there is nobody to ask.',
  ].join('\n')
}

/** Where a thread works. */
export function threadPlace(store: CoordinatorStore, { chatId, meta, projectId }: ProjectThread) {
  const workspace = meta.workspaceId ? store.storage.getWorkspace(meta.workspaceId) : undefined
  if (workspace) return { branch: workspace.branchName || undefined, directory: workspace.worktreePath }
  const binding = meta.metadata?.externalAgent
  if (!binding) return {}
  const owner = { kind: 'project', logicalProjectId: projectId } as const
  return { directory: binding.separateDirectory ? childDirectory(owner, chatId) : coordinatorRoot(owner) }
}

/**
 * Whether the user stopped this thread. Written where they stop it, not read
 * from how the last turn ended: a turn a new message replaced ends the same way.
 */
export function pauseThread(store: CoordinatorStore | undefined, chatId: number) {
  if (!store || !store.wakes.thread(selfNodeId(), chatId)) return
  const meta = store.storage.getChatMeta(chatId)
  if (meta && !meta.metadata?.peerPaused)
    store.storage.updateChatMetadata(chatId, { ...meta.metadata, peerPaused: true })
}

/** The user or the main chat spoke to it again. */
export function resumeThread(store: CoordinatorStore | undefined, chatId: number, message: UIMessage | undefined) {
  if (!store || message?.role !== 'user' || !fromPerson(message)) return
  const meta = store.storage.getChatMeta(chatId)
  if (!meta?.metadata?.peerPaused) return
  const { peerPaused: _, ...rest } = meta.metadata
  store.storage.updateChatMetadata(chatId, rest)
}

/** Written by the user or the project's main chat, rather than a peer or a sub-agent's result. */
export function fromPerson(message: UIMessage) {
  return (
    !threadMessageOf(message) &&
    !(message.metadata as { externalAgentResults?: unknown } | undefined)?.externalAgentResults
  )
}

/** A turn another thread's message started, that ended well with nothing to say: it only answered. */
export function silentPeerTurn(turn: Pick<ChatTurnFinished, 'status' | 'prompt' | 'message'>) {
  return (
    turn.status === 'completed' &&
    !!threadMessageOf(turn.prompt) &&
    !(turn.message && extractAssistantText(turn.message))
  )
}

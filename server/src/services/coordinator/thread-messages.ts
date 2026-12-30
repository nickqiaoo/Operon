import { randomUUID } from 'node:crypto'
import type { UIMessage } from 'ai'
import { formatThreadMessage, threadMessageOf } from '@shared/thread-message'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { listPendingApprovals } from '../ai/chat-pending-input.js'
import { getChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { enqueueDirect, sendDirect, type PeerSend } from '../direct-messages.js'
import { selfNodeId } from '../local-identity.js'
import { CoordinatorService } from './service.js'
import { fromPerson, projectThread, threadPeers, threadPlace, type ProjectThread } from './thread-peers.js'

/** What a project's thread can do through the project_threads tools: read the board, see its peers, send one a message. */

/** Messages a thread takes from its peers in a row, with nothing from the user or the main chat in between. */
export const MAX_PEER_MESSAGES = 5
export const MAX_PEER_MESSAGE_CHARS = 8000

export class ThreadPeerError extends Error {}

function threadState({ chatId, meta }: ProjectThread) {
  if (listPendingApprovals(chatId).length) return 'needs_input'
  if (getChatTurnStatus(chatId).active) return 'working'
  if (meta.metadata?.peerPaused) return 'stopped'
  const last = meta.metadata?.externalAgent?.lastTurn?.status
  return last === 'completed' || last === 'failed' ? last : 'idle'
}

export function listThreadPeers(store: CoordinatorStore, self: ProjectThread, nodeId = selfNodeId()) {
  return threadPeers(store, self, nodeId).map((peer) => ({
    thread_id: peer.linkId,
    title: peer.title,
    agent: peer.agent,
    state: threadState(peer),
    ...threadPlace(store, peer),
  }))
}

/** Cards of this project and the thread working on each. */
export function listThreadTasks(store: CoordinatorStore, self: ProjectThread, nodeId = selfNodeId()) {
  const tasks = new CoordinatorService(store, nodeId).work(self.parent).tasks ?? []
  return tasks
    .filter((task) => !task.archived)
    .map((task) => {
      const thread =
        task.chatId != null && task.chatId !== self.chatId ? projectThread(store, task.chatId, nodeId) : undefined
      return {
        task_id: task.id,
        number: task.number,
        title: task.title,
        status: task.status,
        ...(task.parentTaskId != null && { parent_task_id: task.parentTaskId }),
        ...(task.chatId === self.chatId
          ? { yours: true }
          : thread?.projectId === self.projectId
            ? { thread_id: thread.linkId }
            : {}),
      }
    })
}

export function readThreadTask(store: CoordinatorStore, self: ProjectThread, taskId: number, nodeId = selfNodeId()) {
  const task = listThreadTasks(store, self, nodeId).find((item) => item.task_id === taskId)
  const stored = task && store.storage.taskGet(taskId)
  if (!stored) throw new ThreadPeerError('No such card on this project. Use a task_id from project_task_list.')
  const parent = stored.parentTaskId != null ? store.storage.taskGet(stored.parentTaskId) : undefined
  return {
    ...task,
    description: stored.description,
    ...(parent && {
      parent: { task_id: parent.id, number: parent.number, title: parent.title, description: parent.description },
    }),
  }
}

/** Peer messages since the user or the main chat last spoke, those still on their way included. */
function peerStreak(store: CoordinatorStore, chatId: number) {
  const saved = new Set<string>()
  let count = 0
  // A long reply can be many messages on some providers, so look well past the limit.
  const messages = (store.storage.getChatMessages(chatId, { limit: 200 })?.messages ?? []) as UIMessage[]
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue
    if (threadMessageOf(message)) {
      saved.add(message.id)
      count += 1
    } else if (fromPerson(message)) break
  }
  const waiting = store.db
    .prepare(
      `SELECT json_extract(payload,'$.message.id') FROM agent_inbox
    WHERE recipient_chat_id=? AND policy='direct' AND state IN ('pending','claimed') AND json_extract(payload,'$.kind')='peer'`,
    )
    .pluck()
    .all(chatId) as string[]
  return count + waiting.filter((id) => !saved.has(id)).length
}

function assertPeer(store: CoordinatorStore, from: number, linkId: string, nodeId: string) {
  const self = projectThread(store, from, nodeId)
  if (!self) throw new ThreadPeerError('This conversation is not a thread of a project.')
  const peer = threadPeers(store, self, nodeId).find((item) => item.linkId === linkId)
  if (!peer)
    throw new ThreadPeerError('No such thread on this project any more. Use a thread_id from project_thread_list.')
  if (listPendingApprovals(peer.chatId).length) {
    throw new ThreadPeerError(
      `"${peer.title}" is waiting for the user to approve or answer something, so it cannot take a message now. Say in your final answer what you needed from it.`,
    )
  }
  if (peer.meta.metadata?.peerPaused && !getChatTurnStatus(peer.chatId).active) {
    throw new ThreadPeerError(
      `The user stopped "${peer.title}", so only they can start it again. Say in your final answer what you needed from it.`,
    )
  }
  return { self, peer }
}

export async function sendThreadMessage(
  store: CoordinatorStore,
  from: number,
  linkId: string,
  text: string,
  nodeId = selfNodeId(),
) {
  // The limit is checked in the write that queues the message, so two senders cannot both take the last place.
  const { peer, key, data } = store.write(() => {
    const { self, peer } = assertPeer(store, from, linkId, nodeId)
    if (peerStreak(store, peer.chatId) >= MAX_PEER_MESSAGES) {
      throw new ThreadPeerError(
        `"${peer.title}" already took ${MAX_PEER_MESSAGES} messages from other threads since the user last spoke to it. Do not try again: say in your final answer what is still open.`,
      )
    }
    const data: PeerSend = {
      kind: 'peer',
      mode: 'auto',
      from,
      linkId,
      node: nodeId,
      message: {
        id: randomUUID(),
        role: 'user',
        parts: [
          {
            type: 'text',
            text: formatThreadMessage({
              from: self.title,
              threadId: self.linkId,
              branch: threadPlace(store, self).branch,
              text,
            }),
          },
        ],
        metadata: { threadMessage: { fromChatId: from, linkId: self.linkId, title: self.title } },
      },
    }
    return { peer, key: enqueueDirect(store, peer.chatId, data), data }
  })
  const { delivery } = await deliverPeer(store, peer.chatId, key, data)
  if (delivery === 'cancelled') throw new ThreadPeerError(`"${peer.title}" was stopped before it got the message.`)
  if (delivery === 'unknown')
    return { sent: 'unconfirmed', to: peer.title, note: 'It may have arrived. Do not send it again.' }
  return { sent: true, to: peer.title, delivery }
}

/** Sends a queued message, checking the rules again: both threads may have changed while it waited. */
export function deliverPeer(store: CoordinatorStore, chatId: number, key: string, data: PeerSend) {
  return sendDirect(store, chatId, key, data, () => {
    if (assertPeer(store, data.from, data.linkId, data.node).peer.chatId !== chatId)
      throw new ThreadPeerError('The thread changed.')
  })
}

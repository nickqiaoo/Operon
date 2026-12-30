import type { UIMessage } from 'ai'
import type { WorkActionInput } from '@shared/coordinators'
import { AgentInbox } from '../storage/agent-inbox.js'
import type { CoordinatorStore } from '../storage/coordinators.js'
import type { ExternalAgentOwner } from './external-agent.js'
import { deliverChatMessage, type ChatDelivery } from './ai/chat-delivery.js'
import { getChatStorage } from './ai/state.js'

type DirectMessage = {
  message: UIMessage
  mode: 'auto' | 'steer' | 'followup'
} & (
  | { kind: 'external'; owner: ExternalAgentOwner; agentId: string; operationId?: string }
  | { kind: 'action'; parent: number; source?: string; node: string; input: WorkActionInput }
  /** One thread of a project to another; `linkId` is the receiver's (coordinator/thread-messages.ts). */
  | { kind: 'peer'; from: number; linkId: string; node: string }
)

export function enqueueDirect(store: CoordinatorStore, chat: number, data: DirectMessage) {
  const key =
    data.kind === 'external'
      ? 'external/' + (data.operationId ?? data.message.id)
      : data.kind === 'peer'
        ? 'peer/' + data.message.id
        : 'action/' + JSON.stringify([data.source ?? data.node, data.input.operationId])
  if (!new AgentInbox(store.db).enqueue('direct', chat, key, data)) throw new Error('Duplicate delivery')
  return key
}

export async function sendDirect(
  store: CoordinatorStore,
  chat: number,
  key: string,
  data: DirectMessage,
  validate: () => void,
  onReceipt?: (result: ChatDelivery) => void,
): Promise<ChatDelivery> {
  const inbox = new AgentInbox(store.db)
  const id = data.message.id
  if (!inbox.claim('direct', chat, id, 1, { key }).length) throw new Error('Message is no longer pending')
  let sending = false
  try {
    const result = await deliverChatMessage(chat, data.message, id, data.mode, validate, (mode) => {
      if (mode !== 'rejected') validate()
      if (!inbox.mark('direct', chat, id, mode)) throw new Error('Message revoked')
      sending = mode !== 'rejected'
    })
    store.write(() => {
      inbox.settle(
        'direct',
        chat,
        id,
        result.delivery === 'unknown' ? 'uncertain' : result.delivery === 'cancelled' ? 'cancelled' : 'done',
      )
      onReceipt?.(result)
    })
    return result
  } catch (error) {
    if (store.db.open) inbox.settle('direct', chat, id, sending ? 'uncertain' : 'failed')
    throw error
  }
}

export async function sendChildMessage(
  chat: number,
  data: Extract<DirectMessage, { kind: 'external' }>,
  validate: () => void,
) {
  const store = getChatStorage()?.coordinators
  if (!store) throw new Error('Message storage unavailable')
  return sendDirect(store, chat, enqueueDirect(store, chat, data), data, validate)
}

export async function recoverDirect(store: CoordinatorStore, node: string) {
  const chats = new AgentInbox(store.db).recover('direct')
  for (const chat of chats) {
    if (!store.db.open) return
    const rows = store.db
      .prepare(
        `SELECT event_key,payload FROM agent_inbox WHERE recipient_chat_id=?
      AND policy='direct' AND state='pending' ORDER BY id`,
      )
      .all(chat) as { event_key: string; payload: string }[]
    for (const row of rows) {
      if (!store.db.open) return
      const data = JSON.parse(row.payload) as DirectMessage
      if (data.kind === 'action') {
        const { CoordinatorService } = await import('./coordinator/service.js')
        await new CoordinatorService(store, node).sendQueued(row.event_key, data)
      } else if (data.kind === 'peer') {
        const { deliverPeer } = await import('./coordinator/thread-messages.js')
        await deliverPeer(store, chat, row.event_key, data).catch(() =>
          console.warn('[Inbox] Thread message recovery failed', chat),
        )
      } else {
        const { ownedExternalAgent } = await import('./external-agent.js')
        await sendDirect(store, chat, row.event_key, data, () => {
          const current = ownedExternalAgent(data.owner, data.agentId)
          if (
            current.childChatId !== chat ||
            (typeof data.owner === 'number' &&
              (!store.storage.getChatMeta(data.owner) || store.storage.getChatScope(data.owner)?.closedAt != null))
          ) {
            throw new Error('Parent no longer owns this conversation')
          }
        }).catch(() => console.warn('[Inbox] Child message recovery failed', chat))
      }
    }
  }
}
export type QueuedAction = Extract<DirectMessage, { kind: 'action' }>
export type PeerSend = Extract<DirectMessage, { kind: 'peer' }>

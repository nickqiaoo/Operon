import { AgentInbox, type InboxState } from '../storage/agent-inbox.js'
import { createHash, randomUUID } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { CoordinatorStore } from '../storage/coordinators.js'
import { deliverChatMessage } from './ai/chat-delivery.js'
import { getChatStorage, getSessionManager } from './ai/state.js'
import { isChatTurnBusy, isChatTurnStarting, onChatTurnFinished, onChatTurnReady } from './ai/chat-turn-lifecycle.js'

// Only timer handles and in-flight exclusion are local. The queue survives shutdown.
const timers = new Map<number, ReturnType<typeof setTimeout>>()
const flushing = new Set<number>()

export function enqueueExternalAgentResult(
  chatId: number,
  message: UIMessage,
  store = getChatStorage()?.coordinators,
  key = message.id,
): void {
  if (!store) throw new Error('Result storage unavailable')
  const closed = store.storage.getChatScope(chatId)?.closedAt != null || !store.storage.getChatMeta(chatId)
  new AgentInbox(store.db).enqueue('interactive', chatId, key, message, closed ? 'recipient_closed' : undefined)
  if (!closed) schedule(chatId)
}

export function recoverExternalResults(store: CoordinatorStore): void {
  // A saved user message proves history inclusion only. Without a send mark the
  // provider has never seen it. Ambiguous injections are never replayed.
  const parents = new AgentInbox(store.db).recover('interactive')
  for (const id of parents) schedule(id)
}

function schedule(chatId: number): void {
  if (flushing.has(chatId) || timers.has(chatId)) return
  const store = getChatStorage()?.coordinators
  if (
    !store?.db?.open ||
    !store.db
      .prepare(
        `SELECT 1 FROM agent_inbox WHERE recipient_chat_id=?
    AND policy='interactive' AND state='pending' LIMIT 1`,
      )
      .get(chatId)
  )
    return
  const timer = setTimeout(() => {
    timers.delete(chatId)
    if (store.db.open && store === getChatStorage()?.coordinators)
      void flush(chatId, store).catch((error) => console.warn('[external-agent] delivery failed', error))
  }, 100)
  timer.unref?.()
  timers.set(chatId, timer)
}

function batchMessage(messages: UIMessage[]): UIMessage {
  if (messages.length === 1) return messages[0]
  const digest = createHash('sha256')
    .update(JSON.stringify(messages.map((m) => m.id)))
    .digest('hex')
  return {
    id: 'external-results-' + digest,
    role: 'user',
    parts: [
      {
        type: 'text',
        text: messages
          .map((message) =>
            message.parts
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('\n'),
          )
          .join('\n\n'),
      },
    ],
    metadata: { externalAgentResults: messages.map((message) => message.metadata) },
  }
}

async function flush(chatId: number, store: CoordinatorStore): Promise<void> {
  if (flushing.has(chatId) || isChatTurnStarting(chatId)) return
  const session = getSessionManager().get(chatId)
  if (session?.activeRequest ? !session.runtime.steer && !session.runtime.followup : isChatTurnBusy(chatId)) return
  const { db, storage } = store
  const valid = () => storage.getChatMeta(chatId) && storage.getChatScope(chatId)?.closedAt == null
  if (!valid()) {
    db.prepare(
      `UPDATE agent_inbox SET state='cancelled',reason='recipient_closed',payload=NULL
      WHERE policy='interactive' AND state='pending' AND recipient_chat_id=?`,
    ).run(chatId)
    return
  }
  const inbox = new AgentInbox(db)
  const message = db
    .transaction(() => {
      const claim = randomUUID()
      const batch = inbox.claim('interactive', chatId, claim, 20)
      if (!batch.length) return
      const msg = batchMessage(batch.map((row) => JSON.parse(row.payload) as UIMessage))
      // Injection receipts in chat_messages use the stable batch message id.
      db.prepare("UPDATE agent_inbox SET claim_id=? WHERE policy='interactive' AND claim_id=? AND state='claimed'").run(
        msg.id,
        claim,
      )
      return msg
    })
    .immediate()
  if (!message) return
  flushing.add(chatId)
  const beforeSend = (mode: 'injection' | 'turn' | 'rejected') => {
    if (!valid() || !inbox.mark('interactive', chatId, message.id, mode)) throw new Error('Result delivery revoked')
  }
  let state: InboxState = 'uncertain'
  try {
    const result = await deliverChatMessage(chatId, message, message.id, 'auto', undefined, beforeSend)
    if (result.delivery === 'cancelled') state = 'cancelled'
    else if (result.delivery !== 'unknown' && !result.error) state = 'done'
  } finally {
    flushing.delete(chatId)
    if (db.open) {
      inbox.settle('interactive', chatId, message.id, state)
      schedule(chatId)
    }
  }
}

onChatTurnReady(schedule)
onChatTurnFinished(({ chatId }) => schedule(chatId))

export function clearExternalAgentNotifications(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
}

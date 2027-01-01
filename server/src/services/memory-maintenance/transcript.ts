import type { MemoryMaintenanceStorageAdapter } from '../../storage/interface.js'

export interface LoadedMessage {
  messageIndex: number
  payload: {
    id?: string
    role?: string
    parts?: unknown[]
    metadata?: unknown
  }
}

/**
 * Load chat messages strictly above the watermark, ordered ascending by
 * message_index. A soft cap prevents pathological one-shot loads on
 * chats with hundreds of thousands of messages — in that case we process
 * the first `limit` incremental messages and let the next maintenance
 * run pick up the rest.
 */
export function loadMessagesAfter(
  storage: MemoryMaintenanceStorageAdapter,
  chatId: number,
  afterIndex: number | null,
  limit = 2000,
): LoadedMessage[] {
  const rows = storage.getChatMessagesWithIndex(chatId, { afterIndex, limit })
  return rows.map((row) => ({
    messageIndex: row.messageIndex,
    payload: (row.payload as LoadedMessage['payload']) ?? {},
  }))
}

/**
 * When a conversation said what it says up to a message: the time of the last turn until
 * there that has one. Turns from before times were kept have none.
 */
export function saidAt(messages: LoadedMessage[], lastIndex: number): number | undefined {
  return messages.reduce<number | undefined>(
    (latest, { messageIndex, payload }) => (messageIndex > lastIndex ? latest : (turnTime(payload.metadata) ?? latest)),
    undefined,
  )
}

/** The end of the turn, so that what the agent wrote to memory during it does not count as later. */
function turnTime(metadata: unknown): number | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined
  const { turnEndedAt, turnStartedAt } = metadata as Record<string, unknown>
  return [turnEndedAt, turnStartedAt].find((time) => typeof time === 'number')
}

import { create } from 'zustand'
import { chatKey, replaceNodeEntries, type ChatKey, type ChatRef, type NodeKey } from '@/lib/chat-ref'

export interface RunningTurn {
  botId?: number
  /** null suppresses background checks in Focus, absent on older hosts. */
  workTitle?: string | null
  /** Where it works; null outside any workspace. */
  workspaceId?: number | null
  startedAt?: number | null
}

/**
 * Chats the server reports as running a turn right now, mirrored from the
 * chat status stream (see `lib/chat-status-events.ts`). Unlike the streaming
 * store, which only knows the chat panels that are mounted, this covers every
 * chat — a lead woken in another workspace, a turn started from the phone.
 *
 * Keyed by `ChatKey`: each machine whose stream is open reports its own chats.
 */
export const useChatRunningStore = create<{
  runningChats: ReadonlySet<ChatKey>
  turns: ReadonlyMap<ChatKey, RunningTurn>
  /** One machine's full list (its stream's `sync` frame). */
  sync: (node: NodeKey, turns: (RunningTurn & { chatId: number })[]) => void
  set: (chat: ChatRef, running: boolean, turn?: RunningTurn) => void
}>((set) => ({
  runningChats: new Set(),
  turns: new Map(),
  sync: (node, snapshot) =>
    set((state) => {
      const turns = replaceNodeEntries(
        state.turns,
        node,
        snapshot.map((turn) => [turn.chatId, turn]),
      )
      return { turns, runningChats: new Set(turns.keys()) }
    }),
  set: (chat, running, turn) =>
    set((state) => {
      const key = chatKey(chat)
      if (!running && !state.turns.has(key)) return state
      const turns = new Map(state.turns)
      if (running) turns.set(key, turn ?? {})
      else turns.delete(key)
      return { turns, runningChats: new Set(turns.keys()) }
    }),
}))

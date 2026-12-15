import { create } from "zustand"
import { chatKey, replaceNodeEntries, type ChatKey, type ChatRef, type NodeKey } from "@/lib/chat-ref"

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
  botByChat: ReadonlyMap<ChatKey, number>
  /** One machine's full list (its stream's `sync` frame). */
  sync: (node: NodeKey, turns: { chatId: number; botId?: number }[]) => void
  set: (chat: ChatRef, running: boolean, botId?: number) => void
}>((set) => ({
  runningChats: new Set(),
  botByChat: new Map(),
  sync: (node, turns) =>
    set((state) => {
      const entries = turns.map(({ chatId }): [number, true] => [chatId, true])
      const map = new Map([...state.runningChats].map((key): [ChatKey, true] => [key, true]))
      const bots: [number, number][] = []
      for (const turn of turns) if (turn.botId != null) bots.push([turn.chatId, turn.botId])
      return { runningChats: new Set(replaceNodeEntries(map, node, entries).keys()),
        botByChat: replaceNodeEntries(state.botByChat, node, bots) }
    }),
  set: (chat, running, botId) =>
    set((state) => {
      const key = chatKey(chat)
      if (state.runningChats.has(key) === running && state.botByChat.get(key) === botId) return state
      const botByChat = new Map(state.botByChat)
      if (running && botId != null) botByChat.set(key, botId)
      else botByChat.delete(key)
      const next = new Set(state.runningChats)
      if (running) next.add(key)
      else next.delete(key)
      return { runningChats: next, botByChat }
    }),
}))


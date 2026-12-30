// Codex's next-prompt guesses. Claude Code pushes its own; Codex only guesses when
// asked, and each guess is an extra request on the user's usage, so one is made
// only when it could be used: the switch is on (Settings → Codex), the reply
// completed, the chat is the user's own conversation, and a client is connected
// to show it. A new turn cancels a guess still being made.

import { onChatTurnFinished, onChatTurnStatus, isChatTurnBusy } from './chat-turn-lifecycle.js'

export interface CodexPromptSuggestionHost {
  enabled(): boolean
  /** Whether any client is listening for suggestions. */
  hasViewers(): boolean
  /** The chat's kind (`ChatMeta.tp`); only `chat` is a conversation the user types in. */
  chatKind(chatId: number): string | undefined
  session(
    chatId: number,
  ): { providerId: string; runtime: { suggestPrompt?(signal?: AbortSignal): Promise<string | null> } } | undefined
  publish(chatId: number, text: string): void
}

/** Returns the unsubscribe. */
export function startCodexPromptSuggestions(host: CodexPromptSuggestionHost): () => void {
  const pending = new Map<number, AbortController>()

  const cancel = (chatId: number) => {
    pending.get(chatId)?.abort()
    pending.delete(chatId)
  }

  const suggest = async (chatId: number) => {
    if (!host.enabled() || !host.hasViewers() || isChatTurnBusy(chatId)) return
    const session = host.session(chatId)
    if (session?.providerId !== 'codex' || !session.runtime.suggestPrompt) return
    if (host.chatKind(chatId) !== 'chat') return
    const controller = new AbortController()
    pending.set(chatId, controller)
    try {
      const text = await session.runtime.suggestPrompt(controller.signal)
      // Switched off meanwhile: do not offer what the user no longer wants.
      if (text && !controller.signal.aborted && host.enabled()) host.publish(chatId, text)
    } finally {
      if (pending.get(chatId) === controller) pending.delete(chatId)
    }
  }

  const unsubscribeStatus = onChatTurnStatus((status) => {
    if (status.active) cancel(status.chatId)
  })
  const unsubscribeFinished = onChatTurnFinished((event) => {
    if (event.status !== 'completed') return
    cancel(event.chatId)
    suggest(event.chatId).catch((error: unknown) => {
      console.warn(`[PromptSuggestions] Codex suggestion for chat ${event.chatId} failed:`, error)
    })
  })
  return () => {
    unsubscribeStatus()
    unsubscribeFinished()
    for (const chatId of [...pending.keys()]) cancel(chatId)
  }
}

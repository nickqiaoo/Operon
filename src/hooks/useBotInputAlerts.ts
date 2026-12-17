import { useEffect } from "react"
import { toast } from "sonner"
import { inputLabel, reviewBotInput } from "@/lib/bot-input"
import { chatKey, type ChatRef } from "@/lib/chat-ref"
import { onNewPendingInput } from "@/lib/chat-status-events"
import { useChatPendingInputStore } from "@/stores/chat-pending-input-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { useNotificationStore } from "@/stores/notification-store"
import type { PendingInputSummary } from "@shared/pending-input"

async function alertBotInput(chat: ChatRef, input: PendingInputSummary) {
  const { bot, approvalId } = input
  const prefs = useNotificationStore.getState()
  if (!bot || bot.quiet || !input.userFacing || !prefs.enabled || !prefs.notifyOnApproval) return
  const api = window.electronAPI
  const focused = api ? await api.isWindowFocused() : document.hasFocus()
  const key = chatKey(chat)
  const pending = () => useChatPendingInputStore.getState().pendingByChat.get(key)?.some(p => p.approvalId === approvalId)
  if (!pending()) return

  const review = { ...chat, botId: bot.id, approvalId }
  const title = bot.name
  const body = inputLabel(input)
  if (!focused && api) {
    // Never copy the command or question contents to the lock screen.
    await api.showNotification({ title, body, review })
    return
  }
  const { main, pages } = useNavigationStore.getState()
  if (!pages.length) {
    if (main.kind === "bot" && main.botId === bot.id && main.nodeId === chat.nodeId) return
    if (Array.from(document.querySelectorAll<HTMLElement>("[data-visible-chat]")).some(el => el.dataset.visibleChat === key)) return
  }
  const id = toast(title, {
    description: [bot.threadTitle, body].filter(Boolean).join(" · "),
    action: { label: "Review", onClick: () => reviewBotInput(review) },
    onDismiss: () => unsubscribe(),
    onAutoClose: () => unsubscribe(),
  })
  const unsubscribe = useChatPendingInputStore.subscribe(() => {
    if (pending()) return
    unsubscribe()
    toast.dismiss(id)
  })
}

export function useBotInputAlerts() {
  useEffect(() => onNewPendingInput((chat, input) => {
    void alertBotInput(chat, input).catch(error => console.warn("Bot alert failed", error))
  }), [])
}

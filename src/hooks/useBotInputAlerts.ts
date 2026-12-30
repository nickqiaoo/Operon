import { useEffect } from 'react'
import { notificationIcon } from '@shared/notification-sender'
import { inputLabel } from '@/lib/bot-input'
import { chatKey, type ChatRef } from '@/lib/chat-ref'
import { onNewPendingInput } from '@/lib/chat-status-events'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useNotificationStore } from '@/stores/notification-store'
import type { PendingInputSummary } from '@shared/pending-input'

async function alertBotInput(chat: ChatRef, input: PendingInputSummary) {
  const { bot, approvalId } = input
  const prefs = useNotificationStore.getState()
  if (!bot || bot.quiet || !input.userFacing || !prefs.enabled || !prefs.notifyOnApproval) return
  const api = window.electronAPI
  // The sidebar and Bot input bar already surface pending requests in the foreground.
  if (!api || (await api.isWindowFocused())) return
  const pending = useChatPendingInputStore.getState().pendingByChat.get(chatKey(chat))
  if (!pending?.some((p) => p.approvalId === approvalId)) return

  // Keep command and question contents off the lock screen.
  await api.showNotification({
    title: bot.name,
    icon: notificationIcon(bot),
    body: inputLabel(input),
    review: { ...chat, botId: bot.id, approvalId },
  })
}

export function useBotInputAlerts() {
  useEffect(
    () =>
      onNewPendingInput((chat, input) => {
        void alertBotInput(chat, input).catch((error) => console.warn('Bot alert failed', error))
      }),
    [],
  )
}

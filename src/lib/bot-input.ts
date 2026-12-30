import { useMemo } from 'react'
import type { PendingInputSummary } from '@shared/pending-input'
import type { BotReview } from '@/types/tray'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { chatKey, chatKeyId, chatKeyNode, nodeIdOf } from './chat-ref'

export type BotInput = PendingInputSummary & BotReview & { bot: NonNullable<PendingInputSummary['bot']> }

export function useBotInputs() {
  const pending = useChatPendingInputStore((s) => s.pendingByChat)
  return useMemo(() => {
    const inputs: BotInput[] = []
    for (const [key, items] of pending) {
      for (const item of items) {
        if (!item.bot || !item.userFacing) continue
        inputs.push({
          ...item,
          bot: item.bot,
          botId: item.bot.id,
          nodeId: nodeIdOf(chatKeyNode(key)),
          chatId: chatKeyId(key),
        })
      }
    }
    return inputs.sort((a, b) => a.requestedAt - b.requestedAt)
  }, [pending])
}

export function inputLabel({ toolName, approvalId }: PendingInputSummary) {
  if (toolName === 'AskUserQuestion' || toolName === 'ask_user') return 'Question for you'
  if (toolName === 'ExitPlanMode' || approvalId.startsWith('plan-approval-')) return 'Plan ready for review'
  return 'Approval required'
}

export function reviewBotInput({ botId, nodeId, chatId, approvalId }: BotReview) {
  const nav = useNavigationStore.getState()
  nav.closePage('settings')
  nav.showMain({ kind: 'bot', botId, nodeId })
  useNavigationStore.setState({ botReview: { botId, nodeId, chatId, approvalId } })
}

export function reviewPendingChat(chatId: number, nodeId?: string) {
  const pending = useChatPendingInputStore.getState().pendingByChat.get(chatKey({ chatId, nodeId }))
  const item = pending?.find((p) => p.bot && p.userFacing)
  if (!item?.bot) return false
  reviewBotInput({ botId: item.bot.id, nodeId, chatId, approvalId: item.approvalId })
  return true
}

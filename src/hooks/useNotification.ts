import { useEffect, useRef } from 'react'
import { useNotificationStore } from '@/stores/notification-store'
import {
  botNotificationText,
  botReplyText,
  notificationIcon,
  type NotificationBot,
  type NotificationIcon,
} from '@shared/notification-sender'
import type { UIMessage } from 'ai'
import { useLatest } from '@/hooks/useLatest'

type ChatStatus = 'submitted' | 'streaming' | 'ready' | 'error'

async function sendNotification(title: string, body: string, icon?: NotificationIcon) {
  try {
    const focused = await window.electronAPI?.isWindowFocused()
    if (focused) return
    await window.electronAPI?.showNotification({ title, body, icon })
  } catch {
    // Notification not available (e.g. in browser dev mode)
  }
}

interface NotificationContext {
  botWorker?: boolean
  botHome?: boolean
  bot?: NotificationBot
  botName?: string
  providerId?: string | null
  modelLabel?: string
  providerGroup?: string
}

/**
 * Monitors chat status and messages to fire native notifications
 * when the LLM finishes responding or needs user approval.
 */
export function useChatNotifications(status: ChatStatus, messages: UIMessage[], context?: NotificationContext) {
  const enabled = useNotificationStore((s) => s.enabled)
  const notifyOnComplete = useNotificationStore((s) => s.notifyOnComplete)
  const notifyOnApproval = useNotificationStore((s) => s.notifyOnApproval)
  const prevStatusRef = useRef<ChatStatus>(status)
  const notifiedApprovalIdsRef = useRef<Set<string>>(new Set())
  const contextRef = useLatest(context)

  // Notify when LLM response completes
  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = status

    if (!enabled || !notifyOnComplete || contextRef.current?.botWorker) return
    if ((prev === 'streaming' || prev === 'submitted') && status === 'ready') {
      const ctx = contextRef.current
      if (ctx?.bot || ctx?.botHome) {
        const text = botReplyText(messages.at(-1))
        if (text)
          void sendNotification(
            ctx.bot?.name || ctx.botName || 'Bot',
            botNotificationText(text),
            notificationIcon(ctx.bot),
          )
        return
      }
      const who = ctx?.modelLabel ? `${ctx.modelLabel}${ctx.providerGroup ? ` (${ctx.providerGroup})` : ''}` : 'AI'
      void sendNotification(
        'Response Complete',
        `${who} has finished its response.`,
        notificationIcon(undefined, ctx?.providerId),
      )
    }
  }, [status, messages, enabled, notifyOnComplete, contextRef])

  // Notify when approval is requested
  // Include `status` in deps so the effect re-runs when streaming state changes,
  // since AI SDK may mutate part.state in-place without changing the messages reference.
  useEffect(() => {
    // Bot permissions are announced from the global status stream, even with no mounted tab.
    if (!enabled || !notifyOnApproval || contextRef.current?.botHome || contextRef.current?.botWorker) return

    const lastMessage = messages[messages.length - 1]
    if (!lastMessage || lastMessage.role !== 'assistant') return

    for (const part of lastMessage.parts) {
      if (!('type' in part)) continue
      const partType = part.type as string
      // AI SDK v5: tool parts are either `dynamic-tool` or `tool-<toolName>`
      if (partType !== 'dynamic-tool' && !partType.startsWith('tool-')) continue

      const record = part as Record<string, unknown>
      const id =
        (typeof record.toolCallId === 'string' && record.toolCallId) ||
        (typeof record.toolInvocationId === 'string' && record.toolInvocationId) ||
        undefined
      if (!id) continue
      if (notifiedApprovalIdsRef.current.has(id)) continue

      const toolName =
        (typeof record.toolName === 'string' && record.toolName) ||
        (partType.startsWith('tool-') ? partType.slice(5) : 'tool')
      const state = typeof record.state === 'string' ? record.state : undefined
      const isApproval = state === 'approval-requested'
      const isQuestion = toolName === 'AskUserQuestion' || toolName === 'ask_user'
      const needsInput = isQuestion && state !== undefined && state !== 'output-available'

      if (isApproval || needsInput) {
        notifiedApprovalIdsRef.current.add(id)
        const ctx = contextRef.current
        if (ctx?.bot) {
          void sendNotification(
            ctx.bot.name,
            isQuestion ? 'Question for you' : 'Approval required',
            notificationIcon(ctx.bot),
          )
          continue
        }
        const who = ctx?.providerGroup ?? 'AI'
        const title = isQuestion ? 'Question from Agent' : 'Approval Required'
        const body = isQuestion ? `${who} is asking a question.` : `${who}: "${toolName}" needs your permission.`
        void sendNotification(title, body, notificationIcon(undefined, ctx?.providerId))
      }
    }
  }, [messages, status, enabled, notifyOnApproval, contextRef])
}

import { useCallback, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useInboxStore } from '@/stores/inbox-store'
import { hasAppFocus, onAppFocusChange } from '@/lib/app-foreground'
import { apiOn, onNode } from '@/lib/chat-api-context'
import { applyInboxEventToUnread, inboxKeys, inboxUnreadQuery } from '@/lib/inbox-queries'
import { registerViewedChat } from '@/lib/viewed-chats-reporter'
import type { Notification } from '@/types/notification'

interface VisibleChatReadState {
  chatId: number | undefined
  surfaceVisible: boolean
  documentVisible: boolean
  windowFocused: boolean
}

export function shouldMarkVisibleChatRead({
  chatId,
  surfaceVisible,
  documentVisible,
  windowFocused,
}: VisibleChatReadState): boolean {
  return chatId != null && surfaceVisible && documentVisible && windowFocused
}

/** This chat's own row, or its task's "agent replied" row (which the chat shows). */
function isAboutChat(item: Notification, chatId: number): boolean {
  return (
    item.readAt == null &&
    (item.sourceKey === `chat:${chatId}` || (item.kind === 'task_reply' && item.chatId === chatId))
  )
}

/**
 * Keep Inbox read state aligned with what the user can actually see:
 * the active chat is read on activation/focus and whenever a reply reaches
 * the local inbox stream or the machine's Focus list.
 * The visible chat is also reported to the server, which then skips the
 * "finished responding" row for it altogether.
 */
export function useVisibleChatInboxRead(chatId: number | undefined, surfaceVisible: boolean, nodeId?: string): void {
  const client = useQueryClient()
  const findUnread = useCallback(
    (items: Notification[]) =>
      surfaceVisible && chatId != null ? items.find((item) => isAboutChat(item, chatId)) : undefined,
    [chatId, surfaceVisible],
  )
  // Focus can refresh independently of the local inbox stream. For another
  // machine, its query is the only place the new notification appears.
  const { data: cachedUnread } = useQuery({
    ...inboxUnreadQuery(nodeId),
    enabled: false,
    subscribed: surfaceVisible && chatId != null,
    select: findUnread,
  })
  const liveUnread = useInboxStore((state) => (nodeId ? undefined : findUnread(state.items)))

  const markIfVisible = useCallback(
    (onlyUnread = false) => {
      if (
        chatId == null ||
        !shouldMarkVisibleChatRead({
          chatId,
          surfaceVisible,
          documentVisible: document.visibilityState === 'visible',
          windowFocused: hasAppFocus(),
        })
      ) {
        return
      }
      const inbox = useInboxStore.getState()
      const cached = client.getQueryData<Notification[]>(onNode(inboxKeys.unread(), nodeId)) ?? []
      const rows = cached.filter((item) => isAboutChat(item, chatId))
      const live = nodeId ? [] : inbox.items.filter((item) => isAboutChat(item, chatId))
      if (onlyUnread && !rows.length && !live.length) return

      // A read echo can be delayed or missed. Remove just the rows on screen now.
      if (rows.length)
        applyInboxEventToUnread(client, { type: 'notification_read', ids: rows.map((row) => row.id) }, nodeId)
      const sourceKeys = [`chat:${chatId}`]
      const replies = [
        ...new Set([...rows, ...live].filter((item) => item.kind === 'task_reply').map((item) => item.id)),
      ]
      if (nodeId) {
        void apiOn(nodeId)
          .inboxMarkRead({ sourceKeys, ids: replies })
          .catch(() => {})
      } else {
        void inbox.markReadBySourceKeys(sourceKeys)
        if (replies.length) void inbox.markRead(replies)
      }
    },
    [chatId, nodeId, client, surfaceVisible],
  )

  useEffect(() => {
    if (chatId == null || !surfaceVisible) return
    const activate = () => markIfVisible()
    activate()
    return onAppFocusChange(activate)
  }, [chatId, surfaceVisible, markIfVisible])

  useEffect(() => {
    if (liveUnread || cachedUnread) markIfVisible(true)
  }, [markIfVisible, liveUnread, cachedUnread])

  // Report the chat as on screen so a turn finishing here never becomes a row.
  useEffect(() => {
    if (chatId == null || !surfaceVisible) return
    return registerViewedChat(chatId, nodeId)
  }, [chatId, nodeId, surfaceVisible])
}

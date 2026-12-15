import { useActiveAttentionCounts } from "@/components/active/ActiveConversations"
import { attentionOf, hasUnread, useChannelUnreadMap } from "@/lib/channel-queries"

/** Things waiting on the user (`action`) and replies they have not read (`count`). */
export interface Attention {
  action: number
  count: number
}

/**
 * The Channels entry's badge: amber with what waits on you (approvals, a
 * "waiting" thread you haven't read) when there is any, else the number of
 * channels with unread agent messages.
 */
export function useChannelsAttention(): Attention {
  const unread = useChannelUnreadMap()
  let count = 0
  let action = 0
  for (const u of unread.values()) {
    if (hasUnread(u)) count += 1
    action += attentionOf(u)
  }
  return { action, count }
}

export function useSidebarAttention(): "action" | "unread" | null {
  const chats = useActiveAttentionCounts()
  const channels = useChannelsAttention()
  if (chats.needs + channels.action > 0) return "action"
  if (chats.done + channels.count > 0) return "unread"
  return null
}

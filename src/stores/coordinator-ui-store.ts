import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { chatKey, type ChatKey, type ChatRef } from '@/lib/chat-ref'

/**
 * Client-side state of the Projects / Bots surfaces: which sidebar groups are
 * folded and where a thread was opened from so its header can lead back.
 * Server data (projects, bots, work) lives in TanStack Query.
 */

export type SidebarGroup = 'projects' | 'bots' | 'channels' | 'repositories'

/** Where a thread was entered from: its header offers the way back. */
export type ThreadOrigin =
  | { kind: 'project'; logicalProjectId: string; nodeId?: string; title: string }
  | { kind: 'bot'; botId: number; nodeId?: string; title: string }

/** An ordinary chat that is about to become a Project's main chat. */
export type ProjectSourceChat = { chatId: number; title: string; nodeId?: string }

interface CoordinatorUiState {
  sidebarGroupShare?: number
  setSidebarGroupShare: (percent: number) => void
  pinnedChannels: string[]
  toggleChannelPin: (key: string) => void
  botOrder: string[]
  setBotOrder: (botOrder: string[]) => void
  pinOrder: string[]
  reorderPins: (keys: string[], from: string, to: string) => void
  pinnedBots: Record<string, number[]>
  setBotPinned: (node: string, id: number, pinned: boolean) => void
  movePinnedBot: (node: string, id: number, target: number) => void
  /** The Project pane temporarily owns this chat, including its live stream. */
  embeddedThreadTabId?: string
  embeddedBrowserChatId?: number
  collapsedGroups: Partial<Record<SidebarGroup, boolean>>
  threadOrigins: Record<ChatKey, ThreadOrigin>
  /** Asked for from a row's menu, which is gone once clicked: the sidebar shows the dialog. */
  projectSourceChat?: ProjectSourceChat

  setGroupCollapsed: (group: SidebarGroup, collapsed: boolean) => void
  setThreadOrigin: (chat: ChatRef, origin: ThreadOrigin) => void
  setProjectSourceChat: (chat?: ProjectSourceChat) => void
}

export const useCoordinatorUiStore = create<CoordinatorUiState>()(
  persist(
    (set) => ({
      setSidebarGroupShare: (sidebarGroupShare) => set({ sidebarGroupShare }),
      pinnedChannels: [],
      toggleChannelPin: (key) =>
        set((s) => ({
          pinnedChannels: s.pinnedChannels.includes(key)
            ? s.pinnedChannels.filter((k) => k !== key)
            : [...s.pinnedChannels, key],
        })),
      botOrder: [],
      setBotOrder: (botOrder) => set({ botOrder }),
      pinnedBots: {},
      pinOrder: [],
      reorderPins: (keys, from, to) =>
        set((s) => {
          const ordered = [...keys]
          const i = ordered.indexOf(from)
          const j = ordered.indexOf(to)
          if (i < 0 || j < 0 || i === j) return s
          ordered.splice(i, 1)
          ordered.splice(j, 0, from)
          return { pinOrder: [...ordered, ...s.pinOrder.filter((k) => !ordered.includes(k))] }
        }),
      setBotPinned: (node, id, pinned) =>
        set((s) => {
          const ids = s.pinnedBots[node] ?? []
          if (ids.includes(id) === pinned) return s
          const key = node + ':' + id
          return {
            pinOrder: pinned ? [...s.pinOrder, key] : s.pinOrder.filter((k) => k !== key),
            pinnedBots: { ...s.pinnedBots, [node]: pinned ? [...ids, id] : ids.filter((i) => i !== id) },
          }
        }),
      movePinnedBot: (node, id, target) =>
        set((s) => {
          const ids = [...(s.pinnedBots[node] ?? [])]
          const from = ids.indexOf(id)
          const to = ids.indexOf(target)
          if (from < 0 || to < 0 || from === to) return s
          ids.splice(from, 1)
          ids.splice(to, 0, id)
          return { pinnedBots: { ...s.pinnedBots, [node]: ids } }
        }),
      collapsedGroups: {},
      threadOrigins: {},

      setGroupCollapsed: (group, collapsed) =>
        set((s) => ({ collapsedGroups: { ...s.collapsedGroups, [group]: collapsed } })),
      setThreadOrigin: (chat, origin) =>
        set((s) => ({ threadOrigins: { ...s.threadOrigins, [chatKey(chat)]: origin } })),
      setProjectSourceChat: (projectSourceChat) => set({ projectSourceChat }),
    }),
    {
      name: 'operon.coordinator-ui:v1',
      version: 1,
      // Where a thread came from is this session's: a reload starts from the sidebar.
      partialize: (s) => ({
        sidebarGroupShare: s.sidebarGroupShare,
        pinnedChannels: s.pinnedChannels,
        botOrder: s.botOrder,
        pinnedBots: s.pinnedBots,
        pinOrder: s.pinOrder,
        collapsedGroups: s.collapsedGroups,
      }),
    },
  ),
)

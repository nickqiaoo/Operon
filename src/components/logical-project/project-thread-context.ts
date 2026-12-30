import { createContext, useMemo } from 'react'
import type { ProjectMachine } from '@/lib/coordinator-machines'
import { createStore } from 'zustand'
import type { WorkItem, WireChatRef } from '@shared/coordinators'

// Route child receipts to the owning Project's Overview or the Bot's Activity pane.
export const ProjectThreads = createContext<{
  nodeId: string
  items: readonly WorkItem[]
  openDelivery?: (linkId: string, url?: string) => void
  machines?: readonly ProjectMachine[]
  open: (chatId: number, nodeId?: string) => void
} | null>(null)

// The main conversation can open a thread, but only the panel needs to
// re-render on selection. Keep a separate selection for each mounted owner: the
// owner is part of the store, or React Compiler would see one store for them all.
export function useThreadSelection(nodeId: string, chatId: number) {
  return useMemo(
    () => createStore<{ owner?: WireChatRef; chat?: WireChatRef }>(() => ({ owner: { nodeId, chatId } })),
    [nodeId, chatId],
  )
}
export type ThreadSelection = ReturnType<typeof useThreadSelection>

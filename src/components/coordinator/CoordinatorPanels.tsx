import { createContext, useContext, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { chatKey } from '@/lib/chat-ref'
import { switchPanelOwner } from '@/stores/workspace-sync'
import { useOpenCoordinator } from '@/lib/coordinator-queries'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useTabsStore, type CoordinatorPanels } from '@/stores/tabs-store'
import type { CoordinatorTab } from '@/components/app-shell/tabs/types'

export function selectCoordinatorTab(section: CoordinatorTab) {
  const tabs = useTabsStore.getState()
  const tab = tabs.right.tabs.find((t) => t.payload.type === 'coordinator' && t.payload.section === section)
  if (!tab) return
  if (tabs.right.activeTabId !== tab.tabId) tabs.activateTab('right', tab.tabId)
  const shell = useAppShellStore.getState()
  if (!shell.rightPanelOpen) shell.setRightPanelOpen(true)
}

function usePanelOwner() {
  const main = useNavigationStore((s) => s.main)
  const owner = main.kind === 'project' || main.kind === 'bot' ? main : null
  const nodeId = owner?.nodeId
  const { data: opened } = useOpenCoordinator(owner, nodeId)
  const scope = useMemo((): CoordinatorPanels | undefined => {
    if (main.kind !== 'project' && main.kind !== 'bot') return
    const project = main.kind === 'project'
    const thread = main.thread
    const separateFolder = project && thread && opened?.workspaceId != null
    const folderKey = thread?.cwd ? `/chat-${thread.chatId}` : ''
    return {
      nodeId,
      key: project
        ? `coordinator/project/${nodeId ? nodeId + '/' : ''}${main.logicalProjectId}${folderKey}${separateFolder ? '/root' : ''}`
        : `coordinator/bot/${nodeId ? nodeId + '/' : ''}${main.botId}${folderKey}`,
      sections: project ? ['overview', 'pulls', 'context'] : ['bot', 'activity', 'bot-schedule', 'bot-files'],
      threadKey: thread ? `coordinator/thread/${chatKey({ chatId: thread.chatId, nodeId })}` : undefined,
      rootCwd: opened?.rootCwd,
      cwd: thread?.cwd ?? (separateFolder ? opened.rootCwd : opened?.cwd),
      git: separateFolder || thread?.cwd ? false : opened?.git,
      chatId: thread?.chatId ?? opened?.ref.chatId,
      providerId: thread?.providerId ?? opened?.providerId,
      workspaceId: separateFolder ? undefined : opened?.workspaceId,
    }
  }, [main, nodeId, opened])
  useLayoutEffect(() => switchPanelOwner(scope), [scope])
}

// The page owns its data and handlers. Only the tab's display lives in RightPanel.
type Slots = Partial<Record<CoordinatorTab, HTMLDivElement | null>>
const SlotContext = createContext<Slots>({})
const SetSlotContext = createContext<(section: CoordinatorTab, node: HTMLDivElement | null) => void>(() => {})

export function CoordinatorPanelProvider({ children }: { children: ReactNode }) {
  usePanelOwner()
  const [slots, setSlots] = useState<Slots>({})
  const register = useCallback((section: CoordinatorTab, node: HTMLDivElement | null) => {
    setSlots((prev) => ({ ...prev, [section]: node }))
  }, [])
  return (
    <SetSlotContext value={register}>
      <SlotContext value={slots}>{children}</SlotContext>
    </SetSlotContext>
  )
}

// Keep each section mounted like the other workbench tools, including unsaved Context edits.
export function CoordinatorSlot({ section, active }: { section: CoordinatorTab; active: boolean }) {
  // Do not load every tab (including remote resources) when entering a page.
  const [visited, setVisited] = useState(active)
  if (active && !visited) setVisited(true)
  const register = useContext(SetSlotContext)
  const ref = useCallback((node: HTMLDivElement | null) => register(section, node), [section, register])
  if (!active && !visited) return null
  return <div ref={ref} className="flex h-full min-h-0 flex-col" />
}

export function CoordinatorPanel({ section, children }: { section: CoordinatorTab; children: ReactNode }) {
  const slot = useContext(SlotContext)[section]
  return slot ? createPortal(children, slot) : null
}

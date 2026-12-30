import { create } from 'zustand'
import type { CoordinatorTab, PanelId, Tab } from '@/components/app-shell/tabs/types'

interface PanelState {
  tabs: Tab[]
  activeTabId: string | null
}

export interface CoordinatorPanels {
  nodeId?: string
  key: `coordinator/${string}`
  sections: CoordinatorTab[]
  threadKey?: `coordinator/thread/${string}`
  rootCwd?: string
  cwd?: string
  git?: boolean
  chatId?: number
  providerId?: string
  workspaceId?: number
}

function initialRight(scope?: CoordinatorPanels): PanelState {
  if (!scope) return emptyPanel()
  const tabs = scope.sections.map((section): Tab => ({
    tabId: scope.key + '/' + section,
    title: section,
    isClosable: false,
    payload: { type: 'coordinator', section },
  }))
  return { tabs, activeTabId: tabs[0]?.tabId ?? null }
}

interface TabsState {
  coordinator?: CoordinatorPanels
  /** Live panels for the currently active workspace. */
  right: PanelState
  bottom: PanelState
  /**
   * Parked panel state for every *inactive* workspace, keyed by workspace id.
   * The active workspace's panels live in `right`/`bottom` (not here) — see
   * `setActiveWorkspace`. This is what makes each project remember its own tabs.
   */
  byWorkspace: Record<string, { right: PanelState; bottom: PanelState }>
  /** Workspace id whose panels are currently live in `right`/`bottom`. */
  currentWorkspaceId: string | null
}

interface TabsActions {
  openTab: (panel: PanelId, tab: Tab, opts?: { activate?: boolean }) => void
  closeTab: (panel: PanelId, tabId: string) => void
  /**
   * Swap `tabId` for `tab` in the same slot and activate it. The new-tab page
   * turns into whatever it opens this way (a URL → a browser tab), so the strip
   * never passes through zero tabs (which would collapse the right panel).
   * Falls back to `openTab` when `tabId` is gone.
   */
  replaceTab: (panel: PanelId, tabId: string, tab: Tab) => void
  activateTab: (panel: PanelId, tabId: string) => void
  reorderTab: (panel: PanelId, fromIndex: number, toIndex: number) => void
  /**
   * Patch an existing tab's title / icon / payload. Used by content like
   * WorkspaceBrowserTab to sync the tab title with the currently selected
   * file.
   */
  updateTab: (
    panel: PanelId,
    tabId: string,
    patch: Partial<Pick<Tab, 'title' | 'icon' | 'iconUrl' | 'payload'>>,
  ) => void
  /**
   * Move a tab from one panel to another. `targetIndex === null` appends.
   * Used by cross-panel drag.
   */
  transferTab: (
    from: PanelId,
    to: PanelId,
    tabId: string,
    targetIndex: number | null,
    opts?: { activate?: boolean },
  ) => void
  /**
   * Switch the live panels to `workspaceId`'s bucket: park the current
   * workspace's `right`/`bottom` into `byWorkspace`, then restore the target's
   * (empty for a fresh project). No-op when already on `workspaceId`.
   */
  setActiveWorkspace: (workspaceId: string | null, coordinator?: CoordinatorPanels) => void
}

const emptyPanel = (): PanelState => ({ tabs: [], activeTabId: null })

const withClosed = (panel: PanelState, tabId: string): PanelState => {
  const index = panel.tabs.findIndex((t) => t.tabId === tabId)
  if (index < 0 || !panel.tabs[index].isClosable) return panel
  const tabs = panel.tabs.slice()
  tabs.splice(index, 1)
  let activeTabId = panel.activeTabId
  if (activeTabId === tabId) {
    // Activate the next tab (or previous if we removed the last one).
    const fallback = tabs[index] ?? tabs[index - 1] ?? null
    activeTabId = fallback?.tabId ?? null
  }
  return { tabs, activeTabId }
}

export const useTabsStore = create<TabsState & TabsActions>()((set) => ({
  right: emptyPanel(),
  bottom: emptyPanel(),
  byWorkspace: {},
  currentWorkspaceId: null,

  openTab: (panel, tab, opts) =>
    set((state) => {
      const current = state[panel]
      const existing = current.tabs.find((t) => t.tabId === tab.tabId)
      if (existing != null) {
        return {
          [panel]: {
            tabs: current.tabs,
            activeTabId: opts?.activate === false ? current.activeTabId : tab.tabId,
          },
        } as Partial<TabsState>
      }
      return {
        [panel]: {
          tabs: [...current.tabs, tab],
          activeTabId: opts?.activate === false ? current.activeTabId : tab.tabId,
        },
      } as Partial<TabsState>
    }),

  closeTab: (panel, tabId) => set((state) => ({ [panel]: withClosed(state[panel], tabId) }) as Partial<TabsState>),

  replaceTab: (panel, tabId, tab) =>
    set((state) => {
      const current = state[panel]
      const index = current.tabs.findIndex((t) => t.tabId === tabId)
      if (index < 0) {
        return { [panel]: { tabs: [...current.tabs, tab], activeTabId: tab.tabId } } as Partial<TabsState>
      }
      const tabs = current.tabs.slice()
      tabs[index] = tab
      return { [panel]: { tabs, activeTabId: tab.tabId } } as Partial<TabsState>
    }),

  activateTab: (panel, tabId) =>
    set((state) => {
      if (state[panel].activeTabId === tabId) return {} as Partial<TabsState>
      return { [panel]: { ...state[panel], activeTabId: tabId } } as Partial<TabsState>
    }),

  updateTab: (panel, tabId, patch) =>
    set((state) => {
      const current = state[panel]
      const index = current.tabs.findIndex((t) => t.tabId === tabId)
      if (index < 0) return {} as Partial<TabsState>
      const tabs = current.tabs.slice()
      const existing = tabs[index]
      tabs[index] = {
        ...existing,
        ...patch,
        // Payload is a discriminated union — only replace if the patch carries
        // one, and trust the caller to keep the `type` consistent.
        payload: patch.payload ?? existing.payload,
      } as Tab
      return { [panel]: { ...current, tabs } } as Partial<TabsState>
    }),

  reorderTab: (panel, fromIndex, toIndex) =>
    set((state) => {
      const current = state[panel]
      if (fromIndex === toIndex) return {} as Partial<TabsState>
      const tabs = current.tabs.slice()
      const [moved] = tabs.splice(fromIndex, 1)
      if (moved == null) return {} as Partial<TabsState>
      tabs.splice(toIndex, 0, moved)
      return { [panel]: { ...current, tabs } } as Partial<TabsState>
    }),

  transferTab: (from, to, tabId, targetIndex, opts) =>
    set((state) => {
      if (from === to) return {} as Partial<TabsState>
      const source = state[from]
      const target = state[to]
      const tab = source.tabs.find((t) => t.tabId === tabId)
      if (tab == null || tab.payload.type === 'coordinator') return {} as Partial<TabsState>

      // Remove from source.
      const nextSource = withClosed(source, tabId)

      // Insert into target.
      const insertAt = targetIndex == null ? target.tabs.length : targetIndex
      const nextTargetTabs = target.tabs.slice()
      nextTargetTabs.splice(insertAt, 0, tab)
      const nextTarget: PanelState = {
        tabs: nextTargetTabs,
        activeTabId: opts?.activate === false ? target.activeTabId : tabId,
      }

      return { [from]: nextSource, [to]: nextTarget } as Partial<TabsState>
    }),

  setActiveWorkspace: (workspaceId, coordinator) =>
    set((state) => {
      const same = workspaceId === state.currentWorkspaceId
      if (same && (coordinator?.nodeId || !coordinator?.chatId || coordinator.chatId === state.coordinator?.chatId)) {
        return state.coordinator === coordinator ? state : { coordinator }
      }
      const byWorkspace = { ...state.byWorkspace }
      // A workspace-less chat can have live tools too.
      if (state.currentWorkspaceId != null || state.right.tabs.length || state.bottom.tabs.length) {
        byWorkspace[state.currentWorkspaceId ?? 'global'] = { right: state.right, bottom: state.bottom }
      }
      // Restore the target's parked panels, then drop its bucket so the live
      // copy in right/bottom is the single source of truth (no stale dupes for
      // the reapers to keep alive).
      const restored = byWorkspace[workspaceId ?? 'global']
      delete byWorkspace[workspaceId ?? 'global']
      const panels = restored ? { ...restored } : { right: initialRight(coordinator), bottom: emptyPanel() }
      // A background Worker can open pages while a repository is on screen.
      // Bring only its own local webviews along without recreating them.
      const chatId = coordinator?.chatId
      if (chatId != null && !coordinator?.nodeId) {
        for (const [key, parked] of Object.entries(byWorkspace)) {
          for (const side of ['right', 'bottom'] as const) {
            const pages = parked[side].tabs.filter((t) => t.payload.type === 'browser' && t.payload.chatId === chatId)
            if (!pages.length) continue
            byWorkspace[key] = {
              ...byWorkspace[key],
              [side]: pages.reduce((panel, t) => withClosed(panel, t.tabId), parked[side]),
            }
            panels[side] = { ...panels[side], tabs: [...panels[side].tabs, ...pages] }
          }
        }
      }
      return { coordinator, ...panels, byWorkspace, currentWorkspaceId: workspaceId }
    }),
}))

/** Convenience selectors. */
export const useRightTabs = () => useTabsStore((s) => s.right)
export const useBottomTabs = () => useTabsStore((s) => s.bottom)

/**
 * Every panel across the live workspace *and* all parked workspaces. The
 * Terminal/Browser reapers use this so switching projects doesn't dispose the
 * instances belonging to a now-inactive (but still open) workspace.
 */
export const getAllPanels = (): PanelState[] => {
  const s = useTabsStore.getState()
  const panels: PanelState[] = [s.right, s.bottom]
  for (const ws of Object.values(s.byWorkspace)) {
    panels.push(ws.right, ws.bottom)
  }
  return panels
}

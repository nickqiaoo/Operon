import { create } from 'zustand'
import { chatRefOfTab, chatTabId, workspaceBucketKey, type ChatRef } from '@/lib/chat-ref'
import { useEditorStore } from './editor-store'
import { findWorkspaceOn, useProjectStore } from './project-store'
import { useNavigationStore, type MainView, type PluginsView } from './navigation-store'

/**
 * Back / Forward across the whole shell, one list for everything (VS Code's
 * model, not Codex's per-sidebar-entry stacks): going back from the Board can
 * land on the chat the user came from.
 *
 * The shell has no router (see navigation-store.ts), so a place is read off the
 * stores that already say where the user is, and going back calls the same
 * actions a click would. Nothing else has to report its navigation here.
 */

/** A chat or terminal tab in a workspace: what the workbench shows. */
interface WorkbenchLocation {
  kind: 'workbench'
  workspaceId: number | null
  projectId: number | null
  nodeId: string | null
  tabId: string | null
  /** The tab's saved chat, so a closed tab can be opened again. */
  chat?: ChatRef
  title?: string
}

/** Any other main view, with the sub-view it was on. */
interface PageLocation {
  kind: 'page'
  main: Exclude<MainView, { kind: 'workbench' }>
  scheduleJobId?: number | null
  scheduleNodeId?: string
  pluginsView?: PluginsView
}

export type NavigationLocation = WorkbenchLocation | PageLocation

/** Older entries fall off past this. */
export const MAX_HISTORY_ENTRIES = 50
/**
 * One click can move several stores in a row (show the workbench, switch the
 * workspace, open the tab), and the shell's own effects finish some of it after
 * the render. Changes inside this window are one navigation.
 */
const SETTLE_MS = 50

interface NavigationHistoryState {
  entries: readonly NavigationLocation[]
  index: number
  canGoBack: boolean
  canGoForward: boolean
}

export const useNavigationHistory = create<NavigationHistoryState>()(() => ({
  entries: [],
  index: -1,
  canGoBack: false,
  canGoForward: false,
}))

function publish(entries: readonly NavigationLocation[], index: number): void {
  useNavigationHistory.setState({
    entries,
    index,
    canGoBack: index > 0,
    canGoForward: index < entries.length - 1,
  })
}

export function currentLocation(): NavigationLocation {
  const nav = useNavigationStore.getState()
  if (nav.main.kind !== 'workbench') {
    return {
      kind: 'page',
      main: nav.main,
      ...(nav.main.kind === 'schedule' ? { scheduleJobId: nav.scheduleJobId, scheduleNodeId: nav.scheduleNodeId } : {}),
      ...(nav.main.kind === 'plugins' ? { pluginsView: nav.pluginsView } : {}),
    }
  }
  const project = useProjectStore.getState()
  const editor = useEditorStore.getState()
  const tab = editor.tabs.find((t) => t.id === editor.activeTabId)
  const chat = tab ? chatRefOfTab(tab) : undefined
  return {
    kind: 'workbench',
    workspaceId: project.activeWorkspaceId,
    projectId: project.activeProjectId,
    nodeId: project.activeNodeId,
    tabId: tab?.id ?? null,
    ...(chat ? { chat, title: tab?.title } : {}),
  }
}

/** Two locations are the same place when this matches; titles don't count. */
export function locationKey(location: NavigationLocation): string {
  if (location.kind === 'workbench') {
    return JSON.stringify(['w', location.nodeId, location.workspaceId, location.tabId])
  }
  return JSON.stringify([
    'p',
    location.main,
    location.scheduleNodeId,
    location.scheduleJobId ?? null,
    location.pluginsView ?? null,
  ])
}

function showPage(location: PageLocation): void {
  const nav = useNavigationStore.getState()
  if (location.main.kind === 'schedule') nav.selectSchedule(location.scheduleJobId ?? null, location.scheduleNodeId)
  else if (location.main.kind === 'plugins' && location.pluginsView) nav.selectPlugins(location.pluginsView)
  else nav.showMain(location.main)
}

/**
 * Put the shell back at `location`. False, changing nothing, when it is gone:
 * its workspace was removed, or its tab was closed and held no saved chat
 * (a terminal, a chat never sent).
 */
function restore(location: NavigationLocation): boolean {
  if (location.kind === 'page') {
    showPage(location)
    return true
  }

  const project = useProjectStore.getState()
  if (location.workspaceId != null && !findWorkspaceOn(project, location.nodeId, location.workspaceId)) return false

  const editor = useEditorStore.getState()
  const sameWorkspace = project.activeWorkspaceId === location.workspaceId && project.activeNodeId === location.nodeId
  const bucketTabs = sameWorkspace
    ? editor.tabs
    : (editor.workspaceStates[workspaceBucketKey(location.workspaceId, location.nodeId)]?.tabs ?? [])
  const tabOpen = location.tabId != null && bucketTabs.some((t) => t.id === location.tabId)
  if (location.tabId != null && !tabOpen && location.chat == null) return false

  if (!sameWorkspace) project.setActiveWorkspace(location.workspaceId, location.projectId, location.nodeId)
  // The editor has followed the workspace by now (workspace-sync.ts).
  const after = useEditorStore.getState()
  if (location.tabId != null) {
    if (tabOpen) after.setActiveTab(location.tabId)
    else if (location.chat) after.openChatTab(chatTabId(location.chat), location.title)
  }
  useNavigationStore.getState().showWorkbench()
  return true
}

/** Set while `go` is moving the stores, so those moves are not recorded as new places. */
let restoring = false
/** The next settle overwrites the entry `go` landed on instead of adding one. */
let landed = false
let settleTimer: ReturnType<typeof setTimeout> | null = null
/** The place last written to the list; store writes that leave it unchanged are skipped cheaply. */
let lastKey = ''

/** Add where the shell is now to the list, or overwrite the entry it already is. */
export function recordNavigation(): void {
  const location = currentLocation()
  lastKey = locationKey(location)
  const { entries, index } = useNavigationHistory.getState()
  const top = entries[index]
  const replaceTop = () =>
    publish(
      entries.map((entry, i) => (i === index ? location : entry)),
      index,
    )

  if (landed) {
    // Where `go` really ended up, which an effect may have finished after it returned.
    landed = false
    replaceTop()
  } else if (top && locationKey(top) === lastKey) {
    // Same place; keeps a chat's title current for reopening it.
    if (top.kind === 'workbench' && location.kind === 'workbench' && top.title !== location.title) replaceTop()
  } else {
    const next = [...entries.slice(0, index + 1), location].slice(-MAX_HISTORY_ENTRIES)
    publish(next, next.length - 1)
  }
}

function scheduleSettle(): void {
  if (settleTimer != null) return
  settleTimer = setTimeout(() => {
    settleTimer = null
    recordNavigation()
  }, SETTLE_MS)
}

function onStoreChange(): void {
  if (restoring) return
  // Most store writes (a streaming chat's title, a panel width) are not navigation.
  if (locationKey(currentLocation()) === lastKey) return
  scheduleSettle()
}

function go(step: -1 | 1): void {
  const { entries, index } = useNavigationHistory.getState()
  const dead = new Set<number>()
  let target = index + step
  restoring = true
  try {
    // Walk past places that are gone, dropping them on the way.
    while (target >= 0 && target < entries.length && !restore(entries[target])) {
      dead.add(target)
      target += step
    }
  } finally {
    restoring = false
  }
  const reached = target >= 0 && target < entries.length
  const at = reached ? target : index
  publish(
    entries.filter((_, i) => !dead.has(i)),
    at - [...dead].filter((i) => i < at).length,
  )
  if (reached) {
    landed = true
    scheduleSettle()
  }
}

export const goBack = (): void => go(-1)
export const goForward = (): void => go(1)

/**
 * Start recording where the shell goes; returns the stop function. The place
 * the shell is at now becomes the first entry.
 */
export function startNavigationHistory(): () => void {
  publish([], -1)
  landed = false
  recordNavigation()
  const unsubscribes = [
    useNavigationStore.subscribe(onStoreChange),
    useEditorStore.subscribe(onStoreChange),
    useProjectStore.subscribe(onStoreChange),
  ]
  return () => {
    if (settleTimer != null) clearTimeout(settleTimer)
    settleTimer = null
    for (const unsubscribe of unsubscribes) unsubscribe()
  }
}

import { useLayoutEffect } from 'react'
import { useAppShellStore } from './app-shell-store'
import { useEditorStore } from './editor-store'
import { useProjectStore } from './project-store'
import { useTabsStore, type CoordinatorPanels } from './tabs-store'
import { workspaceBucketKey } from '@/lib/chat-ref'
import { projectsOn } from './project-store'

type ProjectStoreState = ReturnType<typeof useProjectStore.getState>

// Only the panels change owners. Leave the workbench editor and its selection intact.
export function switchPanelOwner(scope?: CoordinatorPanels) {
  const tabs = useTabsStore.getState()
  const shell = useAppShellStore.getState()
  if (scope) {
    const firstVisit = shell.panelWorkspaceKey !== scope.key && !shell.panelsOpenByWorkspace[scope.key]
    tabs.setActiveWorkspace(scope.key, scope)
    shell.switchPanelWorkspace(scope.key)
    if (firstVisit && scope.sections.includes('overview')) shell.setRightPanelOpen(true)
  } else if (tabs.coordinator) {
    const { activeWorkspaceId, activeNodeId } = useProjectStore.getState()
    const key = workspaceBucketKey(activeWorkspaceId, activeNodeId)
    tabs.setActiveWorkspace(activeWorkspaceId == null ? null : key)
    shell.switchPanelWorkspace(key)
  }
}

export interface WorkspaceSyncOptions {
  /** The project the editor treats as current for this state. */
  projectIdOf: (state: ProjectStoreState) => number | null
  /** Whether the right and bottom panels' open state is remembered per workspace. */
  panelsPerWorkspace: boolean
}

/** The desktop editor only has a current project while a workspace of that project is active. */
export const DESKTOP_WORKSPACE_SYNC: WorkspaceSyncOptions = {
  projectIdOf: (state) =>
    projectsOn(state, state.activeNodeId).find((project) =>
      project.workspaces.some((workspace) => workspace.id === state.activeWorkspaceId),
    )?.id ?? null,
  panelsPerWorkspace: true,
}

/** The phone picks a project without a workspace, and has no side panels to remember. */
export const MOBILE_WORKSPACE_SYNC: WorkspaceSyncOptions = {
  projectIdOf: (state) => state.activeProjectId,
  panelsPerWorkspace: false,
}

/**
 * `useProjectStore` decides which workspace is active; the editor tabs, the
 * panel tabs and the panels' open state each keep a bucket per workspace and
 * follow it.
 *
 * Zustand runs subscribers inside `set`, so by the time `setActiveWorkspace`
 * returns every bucket has switched. Callers can open a tab in the destination
 * workspace on the next line, and no write path (a sidebar click, the fallback
 * in `loadProjects`, a node reset) has to remember to switch the others.
 */
export function bindWorkspaceStores({ projectIdOf, panelsPerWorkspace }: WorkspaceSyncOptions): () => void {
  const sync = (state: ProjectStoreState) => {
    const { activeWorkspaceId, activeNodeId } = state
    // Every bucket is keyed by machine as well: workspace ids repeat across machines.
    const key = workspaceBucketKey(activeWorkspaceId, activeNodeId)
    const tabs = useTabsStore.getState()
    // A background repository refresh must not replace a Coordinator's panels.
    if (!tabs.coordinator) tabs.setActiveWorkspace(activeWorkspaceId != null ? key : null)
    useEditorStore.getState().setWorkspace(activeWorkspaceId, projectIdOf(state), activeNodeId)
    if (panelsPerWorkspace && !tabs.coordinator) {
      useAppShellStore.getState().switchPanelWorkspace(key)
    }
  }

  sync(useProjectStore.getState())
  return useProjectStore.subscribe((state, previous) => {
    if (
      state.activeWorkspaceId === previous.activeWorkspaceId &&
      state.activeProjectId === previous.activeProjectId &&
      state.activeNodeId === previous.activeNodeId &&
      state.projects === previous.projects &&
      state.remoteProjects === previous.remoteProjects
    )
      return
    sync(state)
  })
}

/** Layout effect so the shell's passive effects already see the restored workspace. */
export function useWorkspaceStoreSync(options: WorkspaceSyncOptions): void {
  useLayoutEffect(() => bindWorkspaceStores(options), [options])
}

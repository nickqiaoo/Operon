import { useEditorStore } from './editor-store'
import { useTabsStore, type CoordinatorPanels } from './tabs-store'

// A coordinator may have no repository or share one with another project. Its
// unsent comments and selections must never enter a different conversation.
// Only local draft stores use these keys. Runtime requests still use workspaceId.
export type ComposerScope = number | null | CoordinatorPanels['key']

export function usePanelComposerScope(): ComposerScope {
  const key = useTabsStore((s) => s.coordinator?.threadKey ?? s.coordinator?.key)
  const workspaceId = useEditorStore((s) => s.currentWorkspaceId)
  return key ?? workspaceId
}

export function panelComposerTarget() {
  const { coordinator } = useTabsStore.getState()
  const editor = useEditorStore.getState()
  return {
    workspaceId: coordinator?.threadKey ?? coordinator?.key ?? editor.currentWorkspaceId,
    nodeId: coordinator ? coordinator.nodeId : (editor.currentNodeId ?? undefined),
  }
}

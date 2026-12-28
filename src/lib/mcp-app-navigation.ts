import { useEffect } from 'react'
import { toast } from 'sonner'
import { queryClient } from './query-client'
import { appCatalog } from './mcp-app-queries'
import { useNavigationStore } from '@/stores/navigation-store'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useTabsStore } from '@/stores/tabs-store'
import { useEditorStore } from '@/stores/editor-store'
import { parseAppLink } from '@shared/mcp-app-link'
import { appShell } from './app-platform'

export const WORKFLOW_PLUGIN_ID = 'canvas-workflow'

export function hasMcpAppWebview(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.mcpApp
}

/** Whether an app can open beside a chat, on the Apps page or for a file here. The phone layout has no place for one yet. */
export function canOpenApps(): boolean {
  return hasMcpAppWebview() || (typeof window !== 'undefined' && appShell() === 'desktop')
}

export interface AppSelection {
  preview?: import('@shared/app-creator').CreatorPreview
  id: string
  tool: string
  uri: string
  title: string
  update?: Pick<
    import('@/components/mcp-apps/McpAppFrame').FrameContent,
    'toolCallId' | 'input' | 'result' | 'inputPartial'
  >
  chatId?: number
  /** Draft chat tab owning this panel until its first message assigns a `chatId`. */
  editorTabId?: string
  path?: string
  nodeId?: string
}

function sameAppOwner(
  payload: Pick<AppSelection, 'chatId' | 'editorTabId'>,
  chatId?: number,
  editorTabId?: string,
): boolean {
  if (chatId != null) return payload.chatId === chatId
  if (editorTabId != null) return payload.chatId == null && payload.editorTabId === editorTabId
  return payload.chatId == null && payload.editorTabId == null
}

export function openThreadApp(selection: AppSelection, chatId?: number) {
  if (selection.nodeId) return
  const tabs = useTabsStore.getState()
  if (tabs.coordinator && (tabs.coordinator.nodeId || chatId !== tabs.coordinator.chatId)) return
  const editorTabId = chatId == null ? selection.editorTabId : undefined
  const existing = tabs.right.tabs.find(
    (t) =>
      t.payload.type === 'mcp-app' &&
      t.payload.nodeId === selection.nodeId &&
      t.payload.id === selection.id &&
      t.payload.tool === selection.tool &&
      sameAppOwner(t.payload, chatId, editorTabId),
  )
  const tabId =
    existing?.tabId ??
    JSON.stringify([
      'app',
      selection.nodeId,
      chatId ?? (editorTabId ? 'tab:' + editorTabId : 'unowned'),
      selection.id,
      selection.tool,
    ])
  const payload = { ...selection, type: 'mcp-app' as const, chatId, editorTabId }
  tabs.updateTab('right', tabId, { payload, title: selection.title })
  tabs.openTab('right', { tabId, title: selection.title, isClosable: true, payload })
  if (!tabs.coordinator) useNavigationStore.getState().showWorkbench()
  useAppShellStore.getState().setRightPanelOpen(true)
}

/**
 * Promotes draft-owned right-panel MCP Apps once their blank chat persists and
 * receives a real `chatId`, preserving `tabId` so the live webview stays mounted.
 */
export function bindDraftAppsToChat(editorTabId: string, chatId: number): void {
  useTabsStore.setState((state) => {
    const patchList = (list: typeof state.right.tabs) => {
      let changed = false
      const next = list.map((tab) => {
        if (tab.payload.type !== 'mcp-app' || tab.payload.chatId != null || tab.payload.editorTabId !== editorTabId) {
          return tab
        }
        changed = true
        return { ...tab, payload: { ...tab.payload, chatId, editorTabId: undefined } }
      })
      return changed ? next : list
    }

    const nextRightTabs = patchList(state.right.tabs)
    let parkedChanged = false
    const nextByWorkspace: typeof state.byWorkspace = {}
    for (const [wsId, bucket] of Object.entries(state.byWorkspace)) {
      const nextBucketRight = patchList(bucket.right.tabs)
      if (nextBucketRight !== bucket.right.tabs) {
        parkedChanged = true
        nextByWorkspace[wsId] = { ...bucket, right: { ...bucket.right, tabs: nextBucketRight } }
      } else {
        nextByWorkspace[wsId] = bucket
      }
    }

    if (nextRightTabs === state.right.tabs && !parkedChanged) return state
    return {
      ...(nextRightTabs !== state.right.tabs ? { right: { ...state.right, tabs: nextRightTabs } } : {}),
      ...(parkedChanged ? { byWorkspace: nextByWorkspace } : {}),
    }
  })
}

useEditorStore.subscribe?.((state, prev) => {
  if (state.tabs === prev.tabs) return
  for (const tab of state.tabs) {
    if (tab.type !== 'chat' || tab.chatId == null) continue
    const before = prev.tabs.find((t) => t.id === tab.id)
    if (before && before.chatId == null) {
      bindDraftAppsToChat(tab.id, tab.chatId)
    }
  }
})

let workflowLinkSeq = 0

export async function openWorkflowApp(id: number | null, target?: { runId?: number; nodeId?: string }) {
  const basePath =
    id === null
      ? '/'
      : '/workflows/' +
        id +
        (target?.runId ? '/runs/' + target.runId : target?.nodeId ? '/nodes/' + encodeURIComponent(target.nodeId) : '')
  const path = `${basePath}?open=${++workflowLinkSeq}`
  await routeAppLink(`operon://plugins/${WORKFLOW_PLUGIN_ID}/app/workflow_list?path=${encodeURIComponent(path)}`)
}

export async function routeAppLink(url: string, nodeId?: string, chatId?: number, targetEditorTabId?: string) {
  if (nodeId) throw Error('MCP Apps can only open on the local machine.')
  const link = parseAppLink(url)
  if (!link) throw Error('Invalid app link')
  const catalog = await queryClient.fetchQuery(appCatalog())
  const matches = catalog
    .filter((app) => (app.linkId ?? app.pluginId) === link.plugin)
    .flatMap((app) =>
      app.entrypoints
        .filter((entry) => entry.tool === link.tool && entry.type !== 'file')
        .map((entry) => ({ app, entry })),
    )
  const threadMatches = matches.filter((m) => m.entry.type === 'thread')
  const chosen = matches.length === 1 ? matches[0] : threadMatches.length === 1 ? threadMatches[0] : undefined
  if (!chosen) throw Error('App entry unavailable')
  const { app, entry } = chosen
  const selection = {
    id: app.id,
    uri: entry.uri,
    tool: entry.tool,
    title: app.title ?? app.id,
    nodeId,
    path: link.path,
  }
  if (entry.type === 'thread') {
    const editor = useEditorStore.getState()
    const activeTab = editor.tabs.find(
      (tab) => tab.id === editor.activeTabId && tab.nodeId === nodeId && tab.type === 'chat' && !tab.isSideChat,
    )
    const owner = chatId ?? activeTab?.chatId
    const editorTabId = owner == null ? (targetEditorTabId ?? activeTab?.id) : undefined
    openThreadApp({ ...selection, editorTabId }, owner)
  } else useNavigationStore.getState().showMain({ kind: 'apps', selection })
}
export function useAppLinks() {
  useEffect(() => {
    const open = (url: string) => {
      void routeAppLink(url).catch((error) => toast.error(error.message))
    }
    const click = (event: MouseEvent) => {
      const href = (event.target instanceof Element && event.target.closest('a')?.getAttribute('href')) || ''
      if (!href.startsWith('operon:')) return
      event.preventDefault()
      event.stopPropagation()
      open(href)
    }
    document.addEventListener('click', click, true)
    const dispose = window.electronAPI?.onAppLink?.(open)
    return () => {
      dispose?.()
      document.removeEventListener('click', click, true)
    }
  }, [])
}

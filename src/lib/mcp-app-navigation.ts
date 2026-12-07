import { useEffect } from 'react'
import { toast } from 'sonner'
import { queryClient } from './query-client'
import { appCatalog } from './mcp-app-queries'
import { useNavigationStore } from '@/stores/navigation-store'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useTabsStore } from '@/stores/tabs-store'
import { useEditorStore } from '@/stores/editor-store'
import { parseAppLink } from '@shared/mcp-app-link'

export const WORKFLOW_PLUGIN_ID = 'canvas-workflow'

export interface AppSelection {
  id: string
  tool: string
  uri: string
  title: string
  update?: Pick<
    import('@/components/mcp-apps/McpAppFrame').FrameContent,
    'toolCallId' | 'input' | 'result' | 'inputPartial'
  >
  chatId?: number
  path?: string
  nodeId?: string
}

export function openThreadApp(selection: AppSelection, chatId: number) {
  const tabId = JSON.stringify(['app', selection.nodeId, chatId, selection.id, selection.tool])
  const tabs = useTabsStore.getState()
  const payload = { ...selection, type: 'mcp-app' as const, chatId }
  tabs.updateTab('right', tabId, { payload })
  tabs.openTab('right', { tabId, title: selection.title, isClosable: true, payload })
  useNavigationStore.getState().showWorkbench()
  useAppShellStore.getState().setRightPanelOpen(true)
}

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

export async function routeAppLink(url: string, nodeId?: string, chatId?: number) {
  const link = parseAppLink(url)
  if (!link) throw Error('Invalid app link')
  const catalog = await queryClient.fetchQuery(appCatalog(nodeId))
  const matches = catalog
    .filter((app) => (app.linkId ?? app.pluginId) === link.plugin)
    .flatMap((app) =>
      app.entrypoints
        .filter((entry) => entry.tool === link.tool && entry.type !== 'file')
        .map((entry) => ({ app, entry })),
    )
  if (matches.length !== 1) throw Error('App entry unavailable')
  const { app, entry } = matches[0]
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
    const owner = chatId ?? editor.tabs.find((tab) => tab.id === editor.activeTabId && tab.nodeId === nodeId)?.chatId
    if (!owner) throw Error('Open a conversation first')
    openThreadApp(selection, owner)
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

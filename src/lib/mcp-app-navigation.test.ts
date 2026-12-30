import { beforeEach, describe, expect, it } from 'vitest'
import { useNavigationStore } from '@/stores/navigation-store'
import { useEditorStore } from '@/stores/editor-store'
import { useTabsStore } from '@/stores/tabs-store'
import { useAppShellStore } from '@/stores/app-shell-store'
import { queryClient } from './query-client'
import { appCatalog } from './mcp-app-queries'
import { openThreadApp, routeAppLink } from './mcp-app-navigation'

beforeEach(() => {
  useEditorStore.setState({ tabs: [], activeTabId: undefined })
  useTabsStore.setState({
    right: { tabs: [], activeTabId: null },
    bottom: { tabs: [], activeTabId: null },
    byWorkspace: {},
    currentWorkspaceId: null,
    coordinator: undefined,
  })
  useAppShellStore.setState({ rightPanelOpen: false })
})

describe('local-only MCP Apps', () => {
  it('opens only the visible worker’s app in the shared Bot panels', () => {
    const main = { kind: 'bot', botId: 2, thread: { chatId: 7, title: 'Notes' } } as const
    useNavigationStore.getState().showMain(main)
    useTabsStore.setState({ coordinator: { key: 'coordinator/bot/2', sections: ['bot'], chatId: 7 } })
    const app = { id: 'drawio', tool: 'diagram', uri: 'ui://drawio/app.html', title: 'draw.io' }
    openThreadApp(app, 8)
    expect(useTabsStore.getState().right.tabs).toHaveLength(0)
    openThreadApp(app, 7)
    expect(useTabsStore.getState().right.tabs[0].payload).toMatchObject({ chatId: 7 })
    expect(useNavigationStore.getState().main).toEqual(main)
    useNavigationStore.getState().showWorkbench()
  })

  it('ignores remote panel requests, even with a matching local chat ID', () => {
    openThreadApp({ id: 'drawio', tool: 'diagram', uri: 'ui://drawio/app.html', title: 'draw.io', nodeId: 'air' }, 42)
    expect(useTabsStore.getState().right.tabs).toHaveLength(0)
    expect(useAppShellStore.getState().rightPanelOpen).toBe(false)
  })

  it('rejects a remote app link before loading either catalog', async () => {
    await expect(routeAppLink('operon://plugins/drawio/app/diagram', 'air', 42)).rejects.toThrow('local machine')
    expect(queryClient.getQueryState(appCatalog('air').queryKey)).toBeUndefined()
  })
})

describe('openThreadApp without chatId', () => {
  it('opens on a draft chat and promotes to chatId without changing tabId', () => {
    useEditorStore.setState({
      tabs: [{ id: 'draft-1', title: 'Chat', type: 'chat', closable: true }],
      activeTabId: 'draft-1',
    })

    openThreadApp({
      id: 'drawio',
      tool: 'diagram',
      uri: 'ui://drawio/app.html',
      title: 'draw.io',
      editorTabId: 'draft-1',
    })

    const firstTab = useTabsStore.getState().right.tabs[0]
    expect(firstTab).toBeDefined()
    expect(firstTab.payload.type).toBe('mcp-app')
    if (firstTab.payload.type === 'mcp-app') {
      expect(firstTab.payload.chatId).toBeUndefined()
      expect(firstTab.payload.editorTabId).toBe('draft-1')
    }
    expect(useAppShellStore.getState().rightPanelOpen).toBe(true)

    // Re-opening on the same draft chat focuses the existing tab rather than duplicating.
    openThreadApp({
      id: 'drawio',
      tool: 'diagram',
      uri: 'ui://drawio/app.html',
      title: 'draw.io',
      editorTabId: 'draft-1',
    })
    expect(useTabsStore.getState().right.tabs).toHaveLength(1)

    // Sending the first message assigns a real chatId and promotes the panel in-place.
    useEditorStore.getState().setTabChatId('draft-1', 42)
    const promoted = useTabsStore.getState().right.tabs[0]
    expect(promoted.tabId).toBe(firstTab.tabId)
    if (promoted.payload.type === 'mcp-app') {
      expect(promoted.payload.chatId).toBe(42)
      expect(promoted.payload.editorTabId).toBeUndefined()
    }

    // Later agent tool results for chatId 42 reuse the promoted tab instead of opening a second one.
    openThreadApp(
      {
        id: 'drawio',
        tool: 'diagram',
        uri: 'ui://drawio/app.html',
        title: 'draw.io',
        update: { toolCallId: 'call-1', input: {} },
      },
      42,
    )
    expect(useTabsStore.getState().right.tabs).toHaveLength(1)
    expect(useTabsStore.getState().right.tabs[0].tabId).toBe(firstTab.tabId)
  })

  it('opens an unowned thread app when no chat tab exists', () => {
    openThreadApp({ id: 'drawio', tool: 'diagram', uri: 'ui://drawio/app.html', title: 'draw.io' })
    const tab = useTabsStore.getState().right.tabs[0]
    expect(tab).toBeDefined()
    if (tab.payload.type === 'mcp-app') {
      expect(tab.payload.chatId).toBeUndefined()
      expect(tab.payload.editorTabId).toBeUndefined()
    }
  })

  it('prefers the thread entrypoint when a deep link tool declares both global and thread', async () => {
    useEditorStore.setState({
      tabs: [{ id: 'chat-7', title: 'Chat', type: 'chat', chatId: 7, closable: true }],
      activeTabId: 'chat-7',
    })
    queryClient.setQueryData(appCatalog().queryKey, [
      {
        id: 'plugin-open-artifacts:open-artifacts',
        pluginId: 'open-artifacts',
        title: 'Open Artifacts',
        mount: 'plugin_open_artifacts',
        tools: [],
        resources: ['ui://open-artifacts/view.html'],
        entrypoints: [
          { type: 'global', tool: 'ShowArtifact', uri: 'ui://open-artifacts/view.html' },
          { type: 'thread', tool: 'ShowArtifact', uri: 'ui://open-artifacts/view.html' },
        ],
        displayModes: {},
        declaresApp: true,
        hasSettings: false,
        hasMentions: true,
        capabilities: {},
      },
    ])

    await routeAppLink('operon://plugins/open-artifacts/app/ShowArtifact?path=%2Fa%2Fart_123#artboard-main')
    const tab = useTabsStore.getState().right.tabs[0]
    expect(tab).toBeDefined()
    if (tab.payload.type === 'mcp-app') {
      expect(tab.payload.path).toBe('/a/art_123#artboard-main')
      expect(tab.payload.chatId).toBe(7)
    }
  })
})

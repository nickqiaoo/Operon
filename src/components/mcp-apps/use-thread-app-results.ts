import type { UIMessage } from 'ai'
import { useEffect, useRef } from 'react'
import { hashKey } from '@tanstack/react-query'
import type { McpAppInfo } from '@shared/mcp-apps'
import { queryClient } from '@/lib/query-client'
import { appCatalog } from '@/lib/mcp-app-queries'
import { openThreadApp, type AppSelection } from '@/lib/mcp-app-navigation'
import { useTabsStore } from '@/stores/tabs-store'
import { appToolResult, matchApp, panelEntry, type AppToolPart } from './tool-part'

function pushToPanels(
  app: { id: string },
  chatId: number,
  nodeId: string | undefined,
  update: NonNullable<AppSelection['update']>,
) {
  const store = useTabsStore.getState()
  for (const tab of store.right.tabs) {
    const p = tab.payload
    if (p.type === 'mcp-app' && p.id === app.id && p.chatId === chatId && p.nodeId === nodeId)
      store.updateTab('right', tab.tabId, { payload: { ...p, update } })
  }
}

// Apps that prefer fullscreen get their panel opened by the first live sighting of a call; the
// call's update rides along so the panel starts on it. Later updates reach it through pushToPanels.
function deliver(
  app: { id: string; uri: string },
  catalog: McpAppInfo[] | undefined,
  opened: Set<string>,
  chatId: number,
  nodeId: string | undefined,
  update: NonNullable<AppSelection['update']>,
) {
  const panel = panelEntry(catalog, app)
  if (!panel || opened.has(update.toolCallId)) return pushToPanels(app, chatId, nodeId, update)
  const scope = useTabsStore.getState().coordinator
  if (scope && (scope.nodeId || scope.chatId !== chatId)) return
  opened.add(update.toolCallId)
  openThreadApp(
    {
      id: panel.app.id,
      tool: panel.entry.tool,
      uri: panel.entry.uri,
      title: panel.app.title ?? panel.app.id,
      nodeId,
      update,
    },
    chatId,
  )
}

// Establish the baseline from restored history. Only later calls update an open panel: a completed
// call sends its result; a call of the last message still being written or run sends its input, so
// the panel can draw it before it finishes. Calls of Apps that prefer fullscreen open the App's
// panel the first time they are seen live.
export function useThreadAppResults(messages: readonly UIMessage[], chatId?: number, nodeId?: string) {
  const baseline = useRef<
    { chatId?: number; seen: Set<string>; live: Map<string, string>; opened: Set<string> } | undefined
  >(undefined)
  useEffect(() => {
    if (nodeId || !chatId || !messages.length) return
    const first = baseline.current?.chatId !== chatId
    const state = first
      ? { chatId, seen: new Set<string>(), live: new Map<string, string>(), opened: new Set<string>() }
      : baseline.current!
    baseline.current = state
    const catalog: McpAppInfo[] | undefined = queryClient.getQueryData(appCatalog(nodeId).queryKey)
    const last = messages[messages.length - 1]
    for (const message of messages)
      for (const raw of message.parts) {
        if (!('toolCallId' in raw)) continue
        const part = raw as AppToolPart
        if (!part.toolCallId || state.seen.has(part.toolCallId)) continue
        const done = part.output !== undefined || part.result !== undefined
        if (!done) {
          if (first || message !== last) continue
          const app = matchApp(part, catalog, { live: true })
          if (!app || app.state === 'done') continue
          const key = hashKey([app.state, app.input])
          if (state.live.get(part.toolCallId) === key) continue
          state.live.set(part.toolCallId, key)
          deliver(app, catalog, state.opened, chatId, nodeId, {
            toolCallId: part.toolCallId,
            input: app.input,
            inputPartial: app.state === 'streaming',
            result: undefined,
          })
          continue
        }
        state.seen.add(part.toolCallId)
        state.live.delete(part.toolCallId)
        if (first) continue
        const app = matchApp(part, catalog)
        if (!app) continue
        deliver(app, catalog, state.opened, chatId, nodeId, {
          toolCallId: part.toolCallId,
          input: app.input,
          result: appToolResult(part),
        })
      }
  }, [messages, chatId, nodeId])
}

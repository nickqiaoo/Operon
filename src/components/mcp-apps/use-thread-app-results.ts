import type { UIMessage } from 'ai'
import { useEffect, useRef } from 'react'
import { queryClient } from '@/lib/query-client'
import { appCatalog } from '@/lib/mcp-app-queries'
import { useTabsStore } from '@/stores/tabs-store'
import { appToolResult, matchApp, type AppToolPart } from './tool-part'

// Establish the baseline from restored history. Only a subsequent completed call updates an open panel.
export function useThreadAppResults(messages: readonly UIMessage[], chatId?: number, nodeId?: string) {
  const baseline = useRef<{ chatId?: number; seen: Set<string> } | undefined>(undefined)
  useEffect(() => {
    if (!chatId || !messages.length) return
    const first = baseline.current?.chatId !== chatId
    const seen = first ? new Set<string>() : baseline.current!.seen
    baseline.current = { chatId, seen }
    const catalog = queryClient.getQueryData(appCatalog(nodeId).queryKey)
    for (const message of messages)
      for (const raw of message.parts) {
        if (!('toolCallId' in raw)) continue
        const part = raw as AppToolPart
        if (!part.toolCallId || seen.has(part.toolCallId) || (part.output === undefined && part.result === undefined))
          continue
        seen.add(part.toolCallId)
        if (first) continue
        const app = matchApp(part, catalog)
        if (!app) continue
        const store = useTabsStore.getState()
        for (const tab of store.right.tabs) {
          const p = tab.payload
          if (p.type === 'mcp-app' && p.id === app.id && p.chatId === chatId && p.nodeId === nodeId) {
            store.updateTab('right', tab.tabId, {
              payload: {
                ...p,
                update: {
                  toolCallId: part.toolCallId,
                  input: app.input,
                  result: appToolResult(part),
                },
              },
            })
          }
        }
      }
  }, [messages, chatId, nodeId])
}

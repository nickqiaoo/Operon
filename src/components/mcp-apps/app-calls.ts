import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AppCallOutcome, AppCallRequest, McpAppInfo } from '@shared/mcp-apps'
import { creatorEntry, creatorPluginId } from '@shared/app-creator'
import { queryClient } from '@/lib/query-client'
import { answerAppCall, appCatalog, claimAppCall } from '@/lib/mcp-app-queries'
import { hasMcpAppWebview, openThreadApp } from '@/lib/mcp-app-navigation'
import { appChatTab } from '@/stores/mcp-app-context'
import { useTabsStore } from '@/stores/tabs-store'
import { useEditorStore } from '@/stores/editor-store'
import { nodeKeyOf } from '@/lib/chat-ref'

export type AppCallHandler = (name: string, args: Record<string, unknown>) => Promise<AppCallOutcome>
export interface AppCallTargetKey {
  nodeId?: string
  chatId: number
  appId: string
}

const targets = new Map<string, AppCallHandler>()
const waiters = new Set<() => void>()
const keyOf = (k: AppCallTargetKey) => JSON.stringify([nodeKeyOf(k.nodeId), k.chatId, k.appId])

/** A thread panel that can answer calls for its chat. The last one registered for a key wins. */
export function registerAppCallTarget(key: AppCallTargetKey, handler: AppCallHandler): () => void {
  const k = keyOf(key)
  targets.set(k, handler)
  for (const wake of [...waiters]) wake()
  return () => {
    if (targets.get(k) === handler) targets.delete(k)
  }
}

export function findAppCallTarget(key: AppCallTargetKey): AppCallHandler | undefined {
  return targets.get(keyOf(key))
}

/** Resolves with the target once one registers, or undefined after `ms`. */
export function waitForAppCallTarget(key: AppCallTargetKey, ms: number): Promise<AppCallHandler | undefined> {
  const found = findAppCallTarget(key)
  if (found) return Promise.resolve(found)
  return new Promise((resolve) => {
    const done = (value: AppCallHandler | undefined) => {
      clearTimeout(timer)
      waiters.delete(check)
      resolve(value)
    }
    const check = () => {
      const handler = findAppCallTarget(key)
      if (handler) done(handler)
    }
    const timer = setTimeout(() => done(undefined), ms)
    waiters.add(check)
  })
}

export function outcomeFromToolResult(result: CallToolResult): AppCallOutcome {
  const text = result.content.find((block) => block.type === 'text')
  const message = text && text.type === 'text' ? text.text : undefined
  if (result.isError) return { ok: false, error: message || 'The app could not complete this request.' }
  return { ok: true, data: result.structuredContent ?? {} }
}

export const APP_CALL_PANEL_STOPPED = 'The canvas stopped responding before the change finished.'
export const APP_CALL_OPEN_WAIT_MS = 10_000

/**
 * Opens the app's thread panel for the call's chat, only while the user is looking at that chat:
 * an agent must not pull the user away from what they are doing. False = not opened.
 */
function viewingChat(call: AppCallRequest) {
  const editor = useEditorStore.getState()
  const tab = appChatTab(call.chatId)
  const scope = useTabsStore.getState().coordinator
  return scope ? !scope.nodeId && scope.chatId === call.chatId : tab && tab.id === editor.activeTabId
}

function openPanelFor(app: McpAppInfo, call: AppCallRequest): boolean {
  if (!viewingChat(call)) return false
  const entry = app.entrypoints.find((e) => e.type === 'thread')
  if (!entry) return false
  openThreadApp({ id: app.id, tool: entry.tool, uri: entry.uri, title: app.title ?? app.id }, call.chatId)
  return true
}

/**
 * Answers one call when this window can. A window that has no panel for the chat and cannot open
 * one stays silent: another window may answer, and the server times out otherwise.
 */
export async function handleAppCall(call: AppCallRequest): Promise<void> {
  if (call.preview && call.pluginId === creatorPluginId) {
    // A draft is checked and commented on through the desktop's webview, so only the desktop previews it.
    if (!hasMcpAppWebview() || !viewingChat(call)) return
    const { preview, chatId } = call
    openThreadApp(
      {
        id: 'draft-' + chatId + '-' + preview.id,
        tool: creatorEntry,
        uri: preview.uri,
        title: preview.name,
        preview,
      },
      chatId,
    )
    // Wait for this revision's handshake, never answer from the previous webview.
    const target = await waitForAppCallTarget({ chatId, appId: preview.runtimeName }, APP_CALL_OPEN_WAIT_MS)
    const error = { ok: false, error: 'The app preview did not start. Check the source and reload.' } as const
    const outcome = target ? await target('app_status', {}).catch(() => error) : error
    await answerAppCall(call.id, outcome).catch(() => {})
    return
  }
  const catalog = await queryClient.fetchQuery(appCatalog()).catch((): McpAppInfo[] => [])
  const app = catalog.find((a) => a.pluginId === call.pluginId)
  if (!app) return
  const key: AppCallTargetKey = { chatId: call.chatId, appId: app.id }
  let target = findAppCallTarget(key)
  if (!target) {
    if (!openPanelFor(app, call)) return
    target = await waitForAppCallTarget(key, APP_CALL_OPEN_WAIT_MS)
    if (!target) return
  }
  // The desktop app and a browser can both show this panel. An edit must be made once.
  if (
    !(await claimAppCall(call.id).then(
      () => true,
      () => false,
    ))
  )
    return
  let outcome: AppCallOutcome
  try {
    outcome = await target(call.name, call.arguments)
  } catch {
    outcome = { ok: false, error: APP_CALL_PANEL_STOPPED }
  }
  await answerAppCall(call.id, outcome).catch(() => {})
}

/** Test seam. */
export function resetAppCallTargetsForTests(): void {
  targets.clear()
  waiters.clear()
}

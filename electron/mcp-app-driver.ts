import { ipcMain, webContents, type BrowserWindow, type WebContents } from 'electron'
import { isDevelopmentProfile } from '../shared/operon-home.ts'
import {
  IabBackend,
  type BrowserUseTab,
  type CdpDriver,
  type CdpEvent,
} from '../packages/browser-use/IabBackend.ts'
import { isMcpAppWebContents, MCP_APP_CONTENT_SCHEME } from './mcp-app-sandbox.ts'

const CDP_VERSION = '1.3'
const ROOT_IFRAME_WAIT_MS = 5_000
const RENDERER_REQ_TIMEOUT_MS = 10_000

interface RegisteredMcpAppTab {
  wcId: number
  owner?: string
  appId?: string
  title?: string
  url?: string
}

const appTabRegistry = new Map<string, RegisteredMcpAppTab>()

let mainWindowRef: BrowserWindow | null = null
let controlReqSeq = 0
const pendingControlReqs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

function askRenderer<T>(action: string, payload: unknown): Promise<T> {
  const win = mainWindowRef
  if (win == null || win.isDestroyed()) {
    return Promise.reject(new Error('operon window is not available'))
  }
  const id = ++controlReqSeq
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingControlReqs.delete(id)
      reject(new Error(`Renderer did not answer MCP App "${action}" in ${RENDERER_REQ_TIMEOUT_MS}ms`))
    }, RENDERER_REQ_TIMEOUT_MS)
    pendingControlReqs.set(id, {
      resolve: (v) => {
        clearTimeout(timer)
        resolve(v as T)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      },
    })
    win.webContents.send('mcp-app:control-request', { id, action, payload })
  })
}

let ipcRegistered = false

export function registerMcpAppDriverIpc(win: BrowserWindow): void {
  mainWindowRef = win
  if (ipcRegistered) return
  ipcRegistered = true

  ipcMain.handle(
    'mcp-app:register-tab',
    (
      event,
      instanceId: string,
      webContentsId: number,
      meta?: { owner?: string; appId?: string; title?: string; url?: string },
    ) => {
      if (
        !mainWindowRef ||
        event.sender !== mainWindowRef.webContents ||
        event.senderFrame !== mainWindowRef.webContents.mainFrame
      ) {
        throw new Error('MCP App tab registration requires the main window')
      }
      const wc = webContents.fromId(webContentsId)
      if (!wc || wc.isDestroyed() || !isMcpAppWebContents(wc)) {
        throw new Error(`Invalid MCP App webContentsId: ${webContentsId}`)
      }
      appTabRegistry.set(instanceId, {
        wcId: webContentsId,
        owner: meta?.owner,
        appId: meta?.appId,
        title: meta?.title,
        url: meta?.url,
      })
      wc.once('destroyed', () => {
        const entry = appTabRegistry.get(instanceId)
        if (entry?.wcId === webContentsId) appTabRegistry.delete(instanceId)
      })
    },
  )

  ipcMain.handle('mcp-app:unregister-tab', (event, instanceId: string) => {
    if (
      !mainWindowRef ||
      event.sender !== mainWindowRef.webContents ||
      event.senderFrame !== mainWindowRef.webContents.mainFrame
    ) {
      return
    }
    appTabRegistry.delete(instanceId)
  })

  ipcMain.on(
    'mcp-app:control-response',
    (_e, res: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const pending = pendingControlReqs.get(res.id)
      if (!pending) return
      pendingControlReqs.delete(res.id)
      if (res.ok) pending.resolve(res.result)
      else pending.reject(new Error(res.error ?? 'renderer error'))
    },
  )
}

function instanceIdOf(tabId: number): string | null {
  for (const [k, v] of appTabRegistry) if (v.wcId === tabId) return k
  return null
}

function resolveAppWebContents(tabId: number): WebContents {
  if (!Number.isInteger(tabId) || tabId <= 0) throw new Error(`Invalid MCP App tabId: ${tabId}`)
  if (![...appTabRegistry.values()].some((v) => v.wcId === tabId)) {
    throw new Error(`Unknown MCP App tabId: ${tabId}`)
  }
  const wc = webContents.fromId(tabId)
  if (wc == null || wc.isDestroyed() || !isMcpAppWebContents(wc)) {
    for (const [k, v] of appTabRegistry) if (v.wcId === tabId) appTabRegistry.delete(k)
    throw new Error(`MCP App tab is gone: ${tabId}`)
  }
  return wc
}

/**
 * CDP methods that Chromium requires on the top-level target (`<webview>`) rather
 * than on the cross-origin `iframe#root` OOPIF session. Coordinates match 1:1
 * because `iframe#root` fills the `<webview>` viewport with zero offset.
 */
export function isTopLevelCdpMethod(method: string): boolean {
  // Locators focus the app's input inside the OOPIF. A fresh webview can accept
  // keyboard commands without delivering them to that field. Keep pointer hit
  // testing on the webview, but send text and keys to the app frame itself.
  if (method === 'Input.insertText' || method === 'Input.dispatchKeyEvent') return false
  if (
    method === 'Page.captureScreenshot' ||
    method === 'Page.startScreencast' ||
    method === 'Page.stopScreencast' ||
    method === 'Page.screencastFrameAck' ||
    method === 'Page.getLayoutMetrics'
  ) {
    return true
  }
  return (
    method.startsWith('Input.') ||
    method.startsWith('Emulation.') ||
    method.startsWith('Overlay.') ||
    method.startsWith('Browser.')
  )
}

const TOP_LEVEL_FORWARDED_EVENTS = new Set([
  'Page.screencastFrame',
  'Page.screencastVisibilityChanged',
])

export function createMcpAppCdpDriver(): CdpDriver {
  const eventSubscribers = new Set<(evt: CdpEvent) => void>()
  const messageListeners = new Map<number, (...args: unknown[]) => void>()
  const rootIframeSessions = new Map<number, { sessionId: string; targetId: string }>()
  const rootIframeWaiters = new Map<number, Set<() => void>>()

  const wakeRootWaiters = (tabId: number) => {
    const waiters = rootIframeWaiters.get(tabId)
    if (!waiters) return
    for (const wake of [...waiters]) wake()
  }

  const ensureEventListener = (tabId: number, wc: WebContents) => {
    if (messageListeners.has(tabId)) return
    const listener = (_event: unknown, method: string, params: unknown, sessionId?: string) => {
      const sid = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
      const record = params != null && typeof params === 'object' ? (params as Record<string, unknown>) : undefined

      // Track the auto-attached `iframe#root` OOPIF session under this webview.
      if (!sid && method === 'Target.attachedToTarget' && record) {
        const targetInfo = record.targetInfo as { url?: unknown; targetId?: unknown; type?: unknown } | undefined
        const attachedSid = typeof record.sessionId === 'string' ? record.sessionId : undefined
        const targetUrl = typeof targetInfo?.url === 'string' ? targetInfo.url : ''
        const targetId = typeof targetInfo?.targetId === 'string' ? targetInfo.targetId : ''
        if (attachedSid && targetUrl.startsWith(`${MCP_APP_CONTENT_SCHEME}://`)) {
          rootIframeSessions.set(tabId, { sessionId: attachedSid, targetId })
          wakeRootWaiters(tabId)
          return
        }
      }
      if (!sid && method === 'Target.detachedFromTarget' && record) {
        const detachedSid = typeof record.sessionId === 'string' ? record.sessionId : undefined
        if (detachedSid && rootIframeSessions.get(tabId)?.sessionId === detachedSid) {
          rootIframeSessions.delete(tabId)
          return
        }
      }

      const root = rootIframeSessions.get(tabId)
      let normalizedSessionId: string | undefined
      if (sid == null) {
        // Ignore outer host-shell document events; forward only visual screencast events.
        if (!TOP_LEVEL_FORWARDED_EVENTS.has(method)) return
        normalizedSessionId = undefined
      } else if (root && sid === root.sessionId) {
        // Present `iframe#root` as the tab's top-level document to the browser SDK.
        normalizedSessionId = undefined
      } else {
        // Nested cross-origin iframes inside the MCP App (e.g. draw.io embed).
        normalizedSessionId = sid
      }

      const evt: CdpEvent = {
        source: { tabId, ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}) },
        method,
        ...(record ? { params: record } : {}),
      }
      for (const cb of eventSubscribers) cb(evt)
    }
    wc.debugger.on('message', listener as never)
    messageListeners.set(tabId, listener as never)
  }

  const dropEventListener = (tabId: number, wc?: WebContents) => {
    const listener = messageListeners.get(tabId)
    messageListeners.delete(tabId)
    rootIframeSessions.delete(tabId)
    rootIframeWaiters.delete(tabId)
    if (!listener) return
    try {
      if (wc && !wc.isDestroyed()) wc.debugger.removeListener('message', listener as never)
    } catch {
      // WebContents already gone.
    }
  }

  const ensureRootIframeSession = async (tabId: number, wc: WebContents): Promise<string> => {
    const existing = rootIframeSessions.get(tabId)
    if (existing) return existing.sessionId

    ensureEventListener(tabId, wc)
    if (!wc.debugger.isAttached()) wc.debugger.attach(CDP_VERSION)

    await wc.debugger.sendCommand('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'iframe', exclude: false }],
    })

    const afterAttach = rootIframeSessions.get(tabId)
    if (afterAttach) return afterAttach.sessionId

    return await new Promise<string>((resolve, reject) => {
      let waiters = rootIframeWaiters.get(tabId)
      if (!waiters) {
        waiters = new Set()
        rootIframeWaiters.set(tabId, waiters)
      }
      const activeWaiters = waiters
      const timer = setTimeout(() => {
        activeWaiters.delete(check)
        reject(new Error(`Timed out waiting for MCP App iframe#root CDP target (tab ${tabId})`))
      }, ROOT_IFRAME_WAIT_MS)
      const check = () => {
        const found = rootIframeSessions.get(tabId)
        if (!found) return
        clearTimeout(timer)
        activeWaiters.delete(check)
        resolve(found.sessionId)
      }
      activeWaiters.add(check)
      check()
    })
  }

  return {
    onCdpEvent(cb) {
      eventSubscribers.add(cb)
      return () => eventSubscribers.delete(cb)
    },

    async attach(tabId) {
      const wc = resolveAppWebContents(tabId)
      ensureEventListener(tabId, wc)
      if (!wc.debugger.isAttached()) wc.debugger.attach(CDP_VERSION)
      await ensureRootIframeSession(tabId, wc)
    },

    async detach(tabId) {
      const wc = resolveAppWebContents(tabId)
      dropEventListener(tabId, wc)
      if (wc.debugger.isAttached()) wc.debugger.detach()
    },

    async sendCommand(tabId, method, params, sessionId) {
      if (method === 'Page.navigate') {
        throw new Error('MCP App tabs cannot be navigated')
      }
      const wc = resolveAppWebContents(tabId)
      ensureEventListener(tabId, wc)
      if (!wc.debugger.isAttached()) wc.debugger.attach(CDP_VERSION)

      const commandParams = (params ?? {}) as Record<string, unknown>
      if (sessionId) {
        return await wc.debugger.sendCommand(method, commandParams, sessionId)
      }
      if (isTopLevelCdpMethod(method)) {
        return await wc.debugger.sendCommand(method, commandParams)
      }
      const rootSid = await ensureRootIframeSession(tabId, wc)
      return await wc.debugger.sendCommand(method, commandParams, rootSid)
    },

    async setCaptureSurface(tabId, size) {
      const instanceId = instanceIdOf(tabId)
      if (instanceId == null) throw new Error(`Unknown MCP App tabId: ${tabId}`)
      await askRenderer<void>('setCaptureSurface', { instanceId, size })
    },

    async setBrowserUseActive(tabId, active) {
      const instanceId = instanceIdOf(tabId)
      if (instanceId == null) throw new Error(`Unknown MCP App tabId: ${tabId}`)
      await askRenderer<void>('setBrowserUseActive', { instanceId, active })
    },

    async listTabs() {
      const tabs: BrowserUseTab[] = []
      for (const [instanceId, entry] of appTabRegistry) {
        const wc = webContents.fromId(entry.wcId)
        if (wc == null || wc.isDestroyed() || !isMcpAppWebContents(wc)) {
          appTabRegistry.delete(instanceId)
          continue
        }
        tabs.push({
          id: entry.wcId,
          title: entry.title || entry.appId || wc.getTitle() || 'MCP App',
          url: entry.url || wc.getURL(),
          active: true,
          owner: entry.owner,
        })
      }
      return tabs
    },

    async createTab() {
      throw new Error('MCP App tabs cannot be created from the browser API')
    },

    async closeTab() {
      throw new Error('MCP App tabs cannot be closed from the browser API')
    },
  }
}

let mcpAppsBackend: IabBackend | null = null

export async function startMcpAppsBackend(): Promise<string | null> {
  if (mcpAppsBackend) return mcpAppsBackend.path
  try {
    const backend = new IabBackend({
      type: 'mcpapps',
      driver: createMcpAppCdpDriver(),
      name: isDevelopmentProfile() ? 'Operon Dev MCP Apps' : 'operon-mcp-apps',
      buildFlavor: isDevelopmentProfile() ? 'operon-dev' : 'operon',
    })
    const socketPath = await backend.listen()
    mcpAppsBackend = backend
    console.log(`[mcp-apps] CDP backend listening: ${socketPath}`)
    return socketPath
  } catch (error) {
    console.error('[mcp-apps] failed to start CDP backend:', error)
    return null
  }
}

export async function stopMcpAppsBackend(): Promise<void> {
  const backend = mcpAppsBackend
  mcpAppsBackend = null
  await backend?.close()
}

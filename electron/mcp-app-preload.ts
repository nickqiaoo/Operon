/**
 * Sandboxed preload injected into MCP App `<webview>` guests
 * (`operon-mcp-app-host://sandbox/<docId>`).
 *
 * Bridges JSON-RPC / theme messages between the inner cross-origin
 * `<iframe id="root">` (where the untrusted MCP App runs and talks to
 * `window.parent.postMessage`) and the Operon host renderer (`AppBridge`).
 *
 * Runs in Electron's isolated preload world (`contextIsolation: true`,
 * `sandbox: true`), so page JS can never access `ipcRenderer`.
 */
import { ipcRenderer } from 'electron'

let rootFrame: HTMLIFrameElement | null = null
let contentOrigin = '*'
let started = false
const pendingToFrame: unknown[] = []

function resolveRootFrame(): HTMLIFrameElement | null {
  if (rootFrame && rootFrame.isConnected) return rootFrame
  const el = document.getElementById('root')
  if (el instanceof HTMLIFrameElement) {
    rootFrame = el
    const rawUrl = el.dataset.src || el.src
    if (rawUrl) {
      try {
        contentOrigin = new URL(rawUrl).origin
      } catch {
        contentOrigin = '*'
      }
    }
    return el
  }
  return null
}

function flushToFrame(): void {
  const frame = resolveRootFrame()
  const win = frame?.contentWindow
  if (!win || !started) return
  while (pendingToFrame.length > 0) {
    const msg = pendingToFrame.shift()
    win.postMessage(msg, contentOrigin)
  }
}

window.addEventListener('message', (event) => {
  const frame = resolveRootFrame()
  if (!frame || event.source !== frame.contentWindow) return
  if (contentOrigin !== '*' && event.origin !== contentOrigin) return
  ipcRenderer.sendToHost('mcp-app:message', {
    message: event.data,
    userActive: navigator.userActivation?.isActive === true,
  })
})

ipcRenderer.on('mcp-app:start', () => {
  const frame = resolveRootFrame()
  if (!frame || started) return
  const src = frame.dataset.src
  if (!src) return
  started = true
  frame.addEventListener('load', () => {
    ipcRenderer.sendToHost('mcp-app:frame-loaded')
    flushToFrame()
  })
  frame.src = src
})

ipcRenderer.on('mcp-app:message', (_event, data: unknown) => {
  const frame = resolveRootFrame()
  if (!started || !frame?.contentWindow) {
    pendingToFrame.push(data)
    return
  }
  frame.contentWindow.postMessage(data, contentOrigin)
})

function signalReady(): void {
  resolveRootFrame()
  ipcRenderer.sendToHost('mcp-app:ready')
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', signalReady, { once: true })
} else {
  signalReady()
}

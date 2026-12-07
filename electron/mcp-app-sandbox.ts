import { randomUUID } from 'node:crypto'
import { app, ipcMain, protocol, session, type BrowserWindow, type Session, type WebContents } from 'electron'
import { appPolicy } from '../shared/html-render.ts'
import type { AppCsp } from '../shared/mcp-apps.ts'

export const MCP_APP_HOST_SCHEME = 'operon-mcp-app-host'
export const MCP_APP_CONTENT_SCHEME = 'operon-mcp-app-content'
export const MCP_APP_PARTITION_PREFIX = 'persist:operon-mcp-app-sandbox:'

interface RegisteredAppDocument {
  docId: string
  appSlug: string
  partition: string
  hostUrl: string
  contentUrl: string
  contentOrigin: string
  html: string
  cspHeader: string
}

const documents = new Map<string, RegisteredAppDocument>()
const configuredSessions = new WeakSet<Session>()
const sandboxSessions = new WeakSet<Session>()

export function isMcpAppPartition(partition: string | undefined | null): boolean {
  return typeof partition === 'string' && partition.startsWith(MCP_APP_PARTITION_PREFIX)
}

export function isMcpAppWebContents(contents: WebContents): boolean {
  return contents.getType() === 'webview' && sandboxSessions.has(contents.session)
}

function sanitizeAppSlug(appId: string | undefined): string {
  const cleaned = (appId ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'app'
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function buildHostShellHtml(contentUrl: string): string {
  const safeUrl = escapeAttr(contentUrl)
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<style>',
    'html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}',
    '#root{position:fixed;inset:0;width:100%;height:100%;border:0;display:block;background:transparent}',
    '</style>',
    '</head>',
    '<body>',
    `<iframe id="root" sandbox="allow-scripts allow-same-origin allow-forms" allow="clipboard-read; clipboard-write; fullscreen" data-src="${safeUrl}"></iframe>`,
    '</body>',
    '</html>',
  ].join('')
}

/**
 * Must be called before `app.whenReady()`. Declares the two sandbox schemes as
 * standard secure origins so isolated MCP Apps get a real secure context
 * (WebMCP `navigator.modelContext`, `crypto.subtle`, per-app storage) while
 * staying cross-origin to both Operon and the outer host shell.
 */
export function registerMcpAppSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MCP_APP_HOST_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    {
      scheme: MCP_APP_CONTENT_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ])
}

function ensureSandboxSession(partition: string): Session {
  const ses = session.fromPartition(partition)
  sandboxSessions.add(ses)
  if (configuredSessions.has(ses)) return ses
  configuredSessions.add(ses)

  // Deny privileged browser permissions inside untrusted MCP App sandboxes.
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })

  ses.protocol.handle(MCP_APP_HOST_SCHEME, (request) => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    const docId = url.pathname.replace(/^\/+/, '')
    const doc = documents.get(docId)
    if (!doc || doc.partition !== partition || url.hostname !== 'sandbox') {
      return new Response('Not Found', { status: 404 })
    }
    return new Response(buildHostShellHtml(doc.contentUrl), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; frame-src ${MCP_APP_CONTENT_SCHEME}:; script-src 'none'; base-uri 'none'; form-action 'none'`,
        'cache-control': 'no-store',
      },
    })
  })

  ses.protocol.handle(MCP_APP_CONTENT_SCHEME, (request) => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    const docId = url.pathname.replace(/^\/+/, '')
    const doc = documents.get(docId)
    if (!doc || doc.partition !== partition || url.hostname !== doc.appSlug) {
      return new Response('Not Found', { status: 404 })
    }
    return new Response(doc.html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': doc.cspHeader,
        'cache-control': 'no-store',
      },
    })
  })

  return ses
}

let guestGuardsInstalled = false
let fullscreenProbe: () => boolean = () => false
let fullscreenMainWindow: BrowserWindow | null = null

function installGuestGuards(): void {
  if (guestGuardsInstalled) return
  guestGuardsInstalled = true

  app.on('web-contents-created', (_event, contents) => {
    if (!isMcpAppWebContents(contents)) return

    // MCP Apps must open links via `ui/open-link`, never via window.open().
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))

    // The outer host shell must never navigate away from its registered document.
    contents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`${MCP_APP_HOST_SCHEME}://sandbox/`)) {
        event.preventDefault()
      }
    })

    // `iframe#root` (direct child of the host shell) may only load its assigned
    // `operon-mcp-app-content://` URL. Grandchild frames (e.g. draw.io's
    // `https://embed.diagrams.net`) are already restricted by the HTTP CSP.
    contents.on('will-frame-navigate', (details) => {
      const frame = details.frame
      if (!frame || details.isMainFrame) return
      if (frame.parent === contents.mainFrame) {
        const currentHostUrl = contents.getURL()
        const docId = currentHostUrl.startsWith(`${MCP_APP_HOST_SCHEME}://sandbox/`)
          ? currentHostUrl.slice(`${MCP_APP_HOST_SCHEME}://sandbox/`.length)
          : ''
        const doc = documents.get(docId)
        if (!doc || (details.url !== doc.contentUrl && details.url !== 'about:blank')) {
          details.preventDefault()
        }
      }
    })

    // Forward Escape while an MCP App webview is fullscreen (guest key events do
    // not bubble into mainWindow's before-input-event).
    contents.on('before-input-event', (_event, input) => {
      if (fullscreenProbe() && input.type === 'keyDown' && input.key === 'Escape') {
        if (fullscreenMainWindow && !fullscreenMainWindow.isDestroyed()) {
          fullscreenMainWindow.webContents.send('app-frame:escape')
        }
      }
    })
  })
}

export interface RegisterAppDocumentInput {
  appId?: string
  html: string
  csp?: AppCsp
}

export interface RegisterAppDocumentResult {
  docId: string
  partition: string
  hostUrl: string
  contentOrigin: string
}

let ipcRegistered = false

export function registerMcpAppSandboxIpc(
  mainWindow: BrowserWindow,
  isAppFullscreen: () => boolean,
): void {
  fullscreenMainWindow = mainWindow
  fullscreenProbe = isAppFullscreen
  installGuestGuards()

  if (ipcRegistered) return
  ipcRegistered = true

  ipcMain.handle(
    'mcp-app:register-document',
    (event, payload: RegisterAppDocumentInput): RegisterAppDocumentResult => {
      if (
        !fullscreenMainWindow ||
        event.sender !== fullscreenMainWindow.webContents ||
        event.senderFrame !== fullscreenMainWindow.webContents.mainFrame
      ) {
        throw new Error('MCP App document registration requires the main window')
      }
      if (typeof payload?.html !== 'string') {
        throw new Error('MCP App document requires html string')
      }
      const docId = randomUUID()
      const appSlug = sanitizeAppSlug(payload.appId)
      const partition = `${MCP_APP_PARTITION_PREFIX}${appSlug}`
      const hostUrl = `${MCP_APP_HOST_SCHEME}://sandbox/${docId}`
      const contentOrigin = `${MCP_APP_CONTENT_SCHEME}://${appSlug}`
      const contentUrl = `${contentOrigin}/${docId}`
      const cspHeader = appPolicy(payload.csp ?? {})

      ensureSandboxSession(partition)
      documents.set(docId, {
        docId,
        appSlug,
        partition,
        hostUrl,
        contentUrl,
        contentOrigin,
        html: payload.html,
        cspHeader,
      })

      return { docId, partition, hostUrl, contentOrigin }
    },
  )

  ipcMain.handle('mcp-app:unregister-document', (event, docId: string) => {
    if (
      !fullscreenMainWindow ||
      event.sender !== fullscreenMainWindow.webContents ||
      event.senderFrame !== fullscreenMainWindow.webContents.mainFrame
    ) {
      return
    }
    if (typeof docId === 'string') {
      documents.delete(docId)
    }
  })
}

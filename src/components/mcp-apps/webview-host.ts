import type { WebviewTag } from 'electron'
import { Z_FULL_PAGE, Z_HOST_SURFACE } from '@/lib/z-index'

export interface McpWebviewBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface McpWebviewMeta {
  owner?: string
  appId?: string
  title?: string
  url?: string
}

export interface ManagedMcpWebviewOptions {
  instanceId: string
  partition: string
  hostUrl: string
  colorScheme: 'light' | 'dark'
  exposeToCdp: boolean
  meta: McpWebviewMeta
}

const liveHosts = new Map<string, ManagedMcpWebview>()
let controlBridgeInstalled = false

function ensureControlBridge(): void {
  if (controlBridgeInstalled || typeof window === 'undefined') return
  const api = window.electronAPI?.mcpApp
  if (!api?.onControlRequest || !api.respondControl) return
  controlBridgeInstalled = true

  api.onControlRequest((req) => {
    try {
      const payload = (req.payload ?? {}) as {
        instanceId?: unknown
        size?: unknown
        active?: unknown
      }
      const instanceId = typeof payload.instanceId === 'string' ? payload.instanceId : ''
      const host = liveHosts.get(instanceId)
      if (!host) throw new Error(`Unknown MCP App instance: ${instanceId}`)

      if (req.action === 'setCaptureSurface') {
        if (payload.size === null) {
          host.setCaptureSurface(null)
        } else {
          const size = payload.size as { width?: unknown; height?: unknown } | undefined
          if (
            typeof size?.width !== 'number' ||
            typeof size?.height !== 'number' ||
            size.width <= 0 ||
            size.height <= 0
          ) {
            throw new Error('setCaptureSurface requires positive width and height')
          }
          host.setCaptureSurface({ width: Math.ceil(size.width), height: Math.ceil(size.height) })
        }
        api.respondControl({ id: req.id, ok: true, result: null })
        return
      }

      if (req.action === 'setBrowserUseActive') {
        if (typeof payload.active !== 'boolean') {
          throw new Error('setBrowserUseActive requires boolean active')
        }
        host.setBrowserUseActive(payload.active)
        api.respondControl({ id: req.id, ok: true, result: null })
        return
      }

      throw new Error(`Unknown MCP App control action: ${req.action}`)
    } catch (err) {
      api.respondControl({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
}

/**
 * Body-level fixed overlay hosting an isolated MCP App `<webview>`.
 *
 * Keeping the `<webview>` outside the React tree prevents Electron from
 * destroying and reloading its guest `WebContents` during fullscreen toggles
 * or panel layout transitions, and lets CDP capture frames even when the tab
 * is parked in the background.
 */
export class ManagedMcpWebview {
  readonly instanceId: string
  readonly container: HTMLDivElement
  readonly webview: WebviewTag

  private exposeToCdp: boolean
  private cdpListenersAttached = false
  private readonly meta: McpWebviewMeta
  private disposed = false
  private bounds: McpWebviewBounds = { x: 0, y: 0, width: 0, height: 0 }
  private visible = true
  private ready = false
  private errored = false
  private fullscreen = false
  private browserUseActive = false
  private captureSurface: { width: number; height: number } | null = null

  private readonly handleAttachOrReady = (): void => {
    if (this.disposed || !this.exposeToCdp) return
    try {
      const wcId = this.webview.getWebContentsId()
      void window.electronAPI?.mcpApp?.registerTab(this.instanceId, wcId, this.meta)
    } catch {
      // Guest not yet attached; dom-ready will retry.
    }
  }

  constructor(options: ManagedMcpWebviewOptions) {
    ensureControlBridge()
    this.instanceId = options.instanceId
    this.exposeToCdp = options.exposeToCdp
    this.meta = options.meta

    const container = document.createElement('div')
    container.dataset.mcpAppHost = options.instanceId
    Object.assign(container.style, {
      position: 'fixed',
      left: '0px',
      top: '0px',
      width: '0px',
      height: '0px',
      zIndex: String(Z_HOST_SURFACE),
      visibility: 'hidden',
      opacity: '0',
      pointerEvents: 'none',
      overflow: 'hidden',
    })

    const webview = document.createElement('webview') as WebviewTag
    webview.setAttribute('partition', options.partition)
    webview.setAttribute('src', options.hostUrl)
    Object.assign(webview.style, {
      width: '100%',
      height: '100%',
      display: 'flex',
      border: '0',
      colorScheme: options.colorScheme,
    })

    container.appendChild(webview)
    document.body.appendChild(container)

    this.container = container
    this.webview = webview

    if (this.exposeToCdp) {
      this.attachCdpListeners()
    }

    liveHosts.set(this.instanceId, this)
    this.applyLayout()
  }

  private attachCdpListeners(): void {
    if (this.cdpListenersAttached) return
    this.cdpListenersAttached = true
    this.webview.addEventListener('did-attach', this.handleAttachOrReady)
    this.webview.addEventListener('dom-ready', this.handleAttachOrReady)
  }

  /** Promotes a draft-opened thread webview to CDP once its chat receives a `chatId`. */
  setCdpOwner(owner: string | undefined): void {
    if (this.disposed) return
    const nextExpose = owner !== undefined
    if (this.meta.owner === owner && this.exposeToCdp === nextExpose) return
    this.meta.owner = owner
    this.exposeToCdp = nextExpose
    if (nextExpose) {
      this.attachCdpListeners()
      this.handleAttachOrReady()
    } else if (this.cdpListenersAttached) {
      void window.electronAPI?.mcpApp?.unregisterTab(this.instanceId)
    }
  }

  setBounds(bounds: McpWebviewBounds): void {
    this.bounds = bounds
    this.applyLayout()
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.applyLayout()
  }

  setReady(ready: boolean): void {
    this.ready = ready
    this.applyLayout()
  }

  setErrored(errored: boolean): void {
    this.errored = errored
    this.applyLayout()
  }

  setFullscreen(fullscreen: boolean): void {
    this.fullscreen = fullscreen
    this.applyLayout()
  }

  setColorScheme(colorScheme: 'light' | 'dark'): void {
    this.webview.style.colorScheme = colorScheme
  }

  setCaptureSurface(size: { width: number; height: number } | null): void {
    this.captureSurface = size
    this.applyLayout()
  }

  setBrowserUseActive(active: boolean): void {
    this.browserUseActive = active
    this.applyLayout()
  }

  private applyLayout(): void {
    if (this.disposed) return

    if (this.captureSurface) {
      Object.assign(this.container.style, {
        left: '0px',
        top: '0px',
        width: `${this.captureSurface.width}px`,
        height: `${this.captureSurface.height}px`,
        zIndex: '0',
        visibility: 'visible',
        opacity: '0.01',
        pointerEvents: 'none',
      })
      return
    }

    const hasArea = this.bounds.width > 0 && this.bounds.height > 0
    if (this.visible && hasArea && !this.errored) {
      Object.assign(this.container.style, {
        left: `${Math.round(this.bounds.x)}px`,
        top: `${Math.round(this.bounds.y)}px`,
        width: `${Math.round(this.bounds.width)}px`,
        height: `${Math.round(this.bounds.height)}px`,
        zIndex: String(this.fullscreen ? Z_FULL_PAGE + 2 : Z_HOST_SURFACE),
        visibility: 'visible',
        // While starting, keep the webview laid out at its real size under the loading cover.
        opacity: this.ready ? '1' : '0',
        pointerEvents: this.ready ? 'auto' : 'none',
      })
      return
    }

    if (this.browserUseActive && !this.errored) {
      const width = Math.max(Math.round(this.bounds.width), 800)
      const height = Math.max(Math.round(this.bounds.height), 600)
      Object.assign(this.container.style, {
        left: '0px',
        top: '0px',
        width: `${width}px`,
        height: `${height}px`,
        zIndex: '0',
        visibility: 'visible',
        opacity: '0.01',
        pointerEvents: 'none',
      })
      return
    }

    Object.assign(this.container.style, {
      visibility: 'hidden',
      opacity: '0',
      pointerEvents: 'none',
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    liveHosts.delete(this.instanceId)
    if (this.cdpListenersAttached) {
      this.webview.removeEventListener('did-attach', this.handleAttachOrReady)
      this.webview.removeEventListener('dom-ready', this.handleAttachOrReady)
      void window.electronAPI?.mcpApp?.unregisterTab(this.instanceId)
    }
    this.container.remove()
  }
}

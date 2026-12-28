import type { WebviewTag } from 'electron'
import { AppSurface } from './app-surface'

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
 * An isolated MCP App `<webview>`. Being an {@link AppSurface}, it is never moved in the DOM, so
 * Electron keeps its guest `WebContents` through fullscreen toggles and panel layout transitions,
 * and CDP can capture frames even when the tab is parked in the background.
 */
export class ManagedMcpWebview extends AppSurface {
  readonly instanceId: string
  readonly webview: WebviewTag

  private exposeToCdp: boolean
  private cdpListenersAttached = false
  private readonly meta: McpWebviewMeta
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
    const webview = document.createElement('webview') as WebviewTag
    webview.setAttribute('partition', options.partition)
    webview.setAttribute('src', options.hostUrl)
    super(options.instanceId, webview, options.colorScheme)
    this.webview = webview
    this.instanceId = options.instanceId
    this.exposeToCdp = options.exposeToCdp
    this.meta = options.meta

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

  setCaptureSurface(size: { width: number; height: number } | null): void {
    this.captureSurface = size
    this.applyLayout()
  }

  setBrowserUseActive(active: boolean): void {
    this.browserUseActive = active
    this.applyLayout()
  }

  protected override overrideLayout() {
    if (!this.captureSurface) return
    return {
      left: '0px',
      top: '0px',
      width: `${this.captureSurface.width}px`,
      height: `${this.captureSurface.height}px`,
      zIndex: '0',
      visibility: 'visible',
      opacity: '0.01',
      pointerEvents: 'none',
    }
  }

  protected override backgroundLayout() {
    if (!this.browserUseActive || this.errored) return
    return {
      left: '0px',
      top: '0px',
      width: `${Math.max(Math.round(this.bounds.width), 800)}px`,
      height: `${Math.max(Math.round(this.bounds.height), 600)}px`,
      zIndex: '0',
      visibility: 'visible',
      opacity: '0.01',
      pointerEvents: 'none',
    }
  }

  override retire(): void {
    this.setCdpOwner(undefined)
    this.captureSurface = null
    this.browserUseActive = false
    super.retire()
  }

  override dispose(): void {
    if (this.disposed) return
    if (liveHosts.get(this.instanceId) === this) liveHosts.delete(this.instanceId)
    if (this.cdpListenersAttached) {
      this.webview.removeEventListener('did-attach', this.handleAttachOrReady)
      this.webview.removeEventListener('dom-ready', this.handleAttachOrReady)
      void window.electronAPI?.mcpApp?.unregisterTab(this.instanceId)
    }
    super.dispose()
  }
}

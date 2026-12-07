import type { WebviewTag } from 'electron'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { JSONRPCMessageSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

interface GuestMessagePayload {
  message?: unknown
  userActive?: boolean
}

/**
 * MCP `Transport` bridging `AppBridge` in the host renderer with an isolated
 * `<webview>` running `electron/mcp-app-preload.ts`.
 */
export class WebviewAppTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private readonly webview: WebviewTag
  private readonly onFrameLoaded?: () => void
  private preloadReady = false
  private shouldStart = false
  private started = false
  private closed = false
  private pending: unknown[] = []
  private lastUserActiveAt = 0

  constructor(webview: WebviewTag, options?: { onFrameLoaded?: () => void }) {
    this.webview = webview
    this.onFrameLoaded = options?.onFrameLoaded
  }

  /** True while processing a message the guest preload reported as user-activated. */
  get isUserActive(): boolean {
    return Date.now() - this.lastUserActiveAt < 1000
  }

  private readonly handleIpcMessage = (event: Electron.IpcMessageEvent): void => {
    if (this.closed) return
    if (event.channel === 'mcp-app:ready') {
      this.preloadReady = true
      this.flushStartAndQueue()
      return
    }
    if (event.channel === 'mcp-app:frame-loaded') {
      this.onFrameLoaded?.()
      return
    }
    if (event.channel !== 'mcp-app:message') return
    const payload = event.args[0] as GuestMessagePayload | undefined
    if (payload?.userActive) {
      this.lastUserActiveAt = Date.now()
    }
    const parsed = JSONRPCMessageSchema.safeParse(payload?.message)
    if (!parsed.success) return
    this.onmessage?.(parsed.data)
  }

  private flushStartAndQueue(): void {
    if (this.closed || !this.preloadReady) return
    if (this.shouldStart && !this.started) {
      this.started = true
      try {
        this.webview.send('mcp-app:start')
      } catch (err) {
        this.onerror?.(err instanceof Error ? err : new Error(String(err)))
      }
    }
    while (this.pending.length > 0) {
      const data = this.pending.shift()
      try {
        this.webview.send('mcp-app:message', data)
      } catch (err) {
        this.onerror?.(err instanceof Error ? err : new Error(String(err)))
      }
    }
  }

  async start(): Promise<void> {
    if (this.closed) return
    this.webview.addEventListener('ipc-message', this.handleIpcMessage)
  }

  /** Tell the guest preload to assign `iframe#root.src` now that AppBridge is connected. */
  startApp(): void {
    this.shouldStart = true
    this.flushStartAndQueue()
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.sendRaw(message)
  }

  sendRaw(data: unknown): void {
    if (this.closed) return
    if (!this.preloadReady) {
      this.pending.push(data)
      return
    }
    try {
      this.webview.send('mcp-app:message', data)
    } catch (err) {
      this.onerror?.(err instanceof Error ? err : new Error(String(err)))
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.pending = []
    this.webview.removeEventListener('ipc-message', this.handleIpcMessage)
    this.onclose?.()
  }
}

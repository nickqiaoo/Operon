import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isLanInfo, lanOrigin, lanServiceName, type LanEndpoint } from '@shared/lan'
import { base64ToBytes } from '@shared/e2ee/protocol'

type Packet = { id: string } & (
  | { kind: 'headers'; status: number; headers: Record<string, string> }
  | { kind: 'data' | 'message'; data: string }
  | { kind: 'open' | 'end' }
  | { kind: 'error'; message: string }
)

interface LanPlugin {
  discover(options: { name: string }): Promise<LanEndpoint>
  request(
    options: LanEndpoint & {
      id: string
      method: string
      path: string
      headers: Record<string, string>
      body?: string
    },
  ): Promise<void>
  openSocket(options: LanEndpoint & { id: string; path: string }): Promise<void>
  send(options: { id: string; data: string }): Promise<void>
  cancel(options: { id: string }): Promise<void>
  addListener(event: 'packet', listener: (event: Packet) => void): Promise<PluginListenerHandle>
  addListener(event: 'networkChange', listener: () => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<LanPlugin>('LocalNetwork')
const pending = new Map<string, (event: Packet) => void>()
let listener: Promise<PluginListenerHandle> | undefined

export function supportsLan(): boolean {
  return __APP_NATIVE__ && Capacitor.isPluginAvailable('LocalNetwork')
}

export function onLanNetworkChange(callback: () => void) {
  if (!supportsLan()) return () => {}
  const handle = plugin.addListener('networkChange', callback)
  return () => {
    void handle.then((h) => h.remove())
  }
}

async function listen() {
  if (!supportsLan()) throw new Error('Local Network needs the Operon mobile app.')
  listener ??= plugin.addListener('packet', (packet) => pending.get(packet.id)?.(packet))
  await listener
}

function valid(endpoint: LanEndpoint) {
  return isLanInfo({ hosts: [endpoint.host], pin: endpoint.pin, port: endpoint.port })
}

export async function discoverLan(nodeId: string): Promise<LanEndpoint> {
  const endpoint = await plugin.discover({ name: lanServiceName(nodeId) })
  if (!valid(endpoint)) throw new Error('Invalid local address')
  return endpoint
}

/** Native TLS is scoped to one certificate. No WebView trust exceptions or mixed content.
 * Requests are already sealed. Stream chunks back as they arrive, including quiet SSE streams. */
export async function lanFetch(endpoint: LanEndpoint, request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (
    !valid(endpoint) ||
    url.origin !== lanOrigin(endpoint) ||
    (!url.pathname.startsWith('/api/') && url.pathname !== '/direct/ping')
  ) {
    throw new Error('Invalid Local Network request')
  }
  const id = crypto.randomUUID()
  const { method, signal } = request
  const headers: Record<string, string> = {}
  for (const [name, value] of request.headers) {
    if (name.startsWith('x-operon-') || name === 'content-type' || name === 'accept' || name === 'last-event-id')
      headers[name] = value
  }
  const body = request.body ? await request.text() : undefined
  await listen()
  signal.throwIfAborted()
  return new Promise<Response>((resolve, reject) => {
    let receivedHeaders = false
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    const finish = (cancel = false) => {
      if (!pending.delete(id)) return
      signal.removeEventListener('abort', abort)
      if (cancel) void plugin.cancel({ id }).catch(() => undefined)
    }
    const fail = (error: unknown) => {
      finish(true)
      if (stream) stream.error(error)
      reject(error)
    }
    const abort = () => fail(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    pending.set(id, (packet) => {
      try {
        switch (packet.kind) {
          case 'headers': {
            receivedHeaders = true
            const noBody = method === 'HEAD' || [204, 205, 304].includes(packet.status)
            const readable = noBody
              ? null
              : new ReadableStream<Uint8Array>({
                  start(controller) {
                    stream = controller
                  },
                  cancel() {
                    finish(true)
                  },
                })
            resolve(new Response(readable, { status: packet.status, headers: packet.headers }))
            break
          }
          case 'data':
            stream?.enqueue(base64ToBytes(packet.data))
            break
          case 'end':
            if (!receivedHeaders) return fail(new TypeError('Local connection closed before a response'))
            finish()
            stream?.close()
            break
          case 'error':
            fail(new TypeError(packet.message))
            break
        }
      } catch (error) {
        fail(error)
      }
    })
    void plugin.request({ ...endpoint, id, method, path: url.pathname + url.search, headers, body }).catch(fail)
  })
}

/** The terminal uses its existing ordered E2EE frames over this pinned native WebSocket. */
export class LanSocket {
  readyState: number = WebSocket.CONNECTING
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  private readonly id = crypto.randomUUID()
  private sending = Promise.resolve()
  private readonly timeout = setTimeout(() => this.finish(true), 8_000)

  constructor(endpoint: LanEndpoint, url: URL) {
    void listen()
      .then(() => {
        if (this.readyState !== WebSocket.CONNECTING) return
        if (
          !valid(endpoint) ||
          url.origin !== lanOrigin(endpoint).replace('https:', 'wss:') ||
          url.pathname !== '/api/terminal/ws'
        ) {
          throw new Error('Invalid terminal address')
        }
        pending.set(this.id, (packet) => {
          switch (packet.kind) {
            case 'open':
              clearTimeout(this.timeout)
              this.readyState = WebSocket.OPEN
              this.onopen?.()
              break
            case 'message':
              this.onmessage?.(new MessageEvent('message', { data: packet.data }))
              break
            case 'end':
              this.finish(this.readyState !== WebSocket.OPEN)
              break
            case 'error':
              this.finish(true)
              break
          }
        })
        return plugin.openSocket({ ...endpoint, id: this.id, path: url.pathname + url.search })
      })
      .catch(() => this.finish(true))
  }

  send(data: string) {
    if (this.readyState !== WebSocket.OPEN) throw new Error('Terminal is closed')
    // The bridge calls are asynchronous. Only send the next frame once its predecessor was accepted.
    this.sending = this.sending
      .then(async () => {
        if (this.readyState === WebSocket.OPEN) await plugin.send({ id: this.id, data })
      })
      .catch(() => this.finish(true))
  }

  private finish(error: boolean) {
    if (this.readyState === WebSocket.CLOSED) return
    clearTimeout(this.timeout)
    this.readyState = WebSocket.CLOSED
    pending.delete(this.id)
    if (error) {
      void plugin.cancel({ id: this.id }).catch(() => undefined)
      this.onerror?.()
    }
    this.onclose?.()
  }
}

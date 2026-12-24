import { requestVia, transportFor, type ApiTransport } from './api-client'
import { subscribeSse, type SseSubscription } from './sse'
import type { AppFile } from './mcp-app-queries'

const base = '/mcp-apps/workspace-file'
type Event = { connectionId: string } | { watchId: string; path: string }
interface Listener {
  register: (connectionId: string) => void
  changed: () => void
  path: string
}
interface Hub {
  stream: SseSubscription
  listeners: Map<string, Listener>
  connectionId?: string
}
const hubs = new Map<ApiTransport, Hub>()
function fileHub(transport: ApiTransport) {
  const existing = hubs.get(transport)
  if (existing) return existing
  const hub: Hub = {
    listeners: new Map(),
    stream: subscribeSse<Event>({
      url: async () => (await transport.baseUrl()) + base + '/watch-events',
      headers: () => transport.authHeaders(),
      onError: () => {
        hub.connectionId = undefined
      },
      onEvent: (event) => {
        if ('connectionId' in event) {
          hub.connectionId = event.connectionId
          for (const listener of hub.listeners.values()) listener.register(event.connectionId)
        } else {
          const listener = hub.listeners.get(event.watchId)
          if (listener?.path === event.path) listener.changed()
        }
      },
    }),
  }
  hubs.set(transport, hub)
  return hub
}

export function subscribeAppFile(file: Pick<AppFile, 'nodeId' | 'workspaceId' | 'relativePath'>, changed: () => void) {
  const transport = transportFor(file.nodeId)
  const hub = fileHub(transport)
  const watchId = crypto.randomUUID()
  let registration = Promise.resolve()
  let resolve!: () => void, reject!: (e: unknown) => void
  const ready = new Promise<void>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  const post = (action: string, connectionId: string, fields: object = {}) =>
    requestVia(transport, base + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ watchId, connectionId, ...fields }),
    })
  const listener: Listener = {
    changed,
    path: file.relativePath,
    register: (connectionId) => {
      registration = post('watch', connectionId, { workspaceId: file.workspaceId, path: file.relativePath })
        .then(() => {
          if (hub.connectionId === connectionId && hub.listeners.has(watchId)) {
            resolve()
            changed() // Includes changes between the last read and (re)registration.
          }
        })
        .catch((e) => {
          if (hub.connectionId === connectionId && hub.listeners.has(watchId)) {
            reject(e)
            console.warn('[mcp-apps] file watch registration failed', e)
          }
        })
    },
  }
  hub.listeners.set(watchId, listener)
  if (hub.connectionId) listener.register(hub.connectionId)
  return {
    ready,
    async close() {
      if (!hub.listeners.delete(watchId)) return
      resolve()
      if (!hub.listeners.size) {
        hub.stream.close()
        hubs.delete(transport)
      } else {
        const id = hub.connectionId
        await registration
        if (id && hub.connectionId === id) await post('unwatch', id)
      }
    },
  }
}

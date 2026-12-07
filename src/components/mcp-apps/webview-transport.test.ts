import { describe, expect, it, vi } from 'vitest'
import type { WebviewTag } from 'electron'
import { WebviewAppTransport } from './webview-transport'

function fakeWebview() {
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const wv = {
    addEventListener(type: string, fn: (event: unknown) => void) {
      let set = listeners.get(type)
      if (!set) listeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      listeners.get(type)?.delete(fn)
    },
    send(channel: string, ...args: unknown[]) {
      sent.push({ channel, args })
    },
  }
  const emitIpc = (channel: string, ...args: unknown[]) => {
    for (const fn of listeners.get('ipc-message') ?? []) {
      fn({ channel, args })
    }
  }
  return { wv: wv as unknown as WebviewTag, sent, emitIpc }
}

describe('WebviewAppTransport', () => {
  it('queues outbound messages until preload signals ready, then starts app and flushes', async () => {
    const { wv, sent, emitIpc } = fakeWebview()
    const onFrameLoaded = vi.fn()
    const transport = new WebviewAppTransport(wv, { onFrameLoaded })
    const received: unknown[] = []
    transport.onmessage = (msg) => received.push(msg)

    await transport.start()
    transport.startApp()
    await transport.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: {} } })
    expect(sent).toEqual([])

    emitIpc('mcp-app:ready')
    expect(sent).toEqual([
      { channel: 'mcp-app:start', args: [] },
      {
        channel: 'mcp-app:message',
        args: [{ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: {} } }],
      },
    ])

    emitIpc('mcp-app:frame-loaded')
    expect(onFrameLoaded).toHaveBeenCalledTimes(1)

    emitIpc('mcp-app:message', {
      message: { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} },
      userActive: true,
    })
    expect(received).toEqual([{ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} }])
    expect(transport.isUserActive).toBe(true)

    // Non-JSON-RPC messages are ignored cleanly.
    emitIpc('mcp-app:message', { message: { hello: 'world' }, userActive: false })
    expect(received).toHaveLength(1)

    await transport.close()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginMcpServerExport } from '../operon-runtime/codex-plugin-apps.js'

const { connect, close, callTool, notify, ping } = vi.hoisted(() => ({
  ping: vi.fn(async () => ({})),
  notify: new Map<string, () => void>(),
  connect: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  callTool: vi.fn(async () => ({ content: [] })),
}))
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    ping = ping
    connect = connect
    close = close
    callTool = callTool
    setNotificationHandler(schema: { shape: { method: { value: string } } }, handler: () => void) {
      notify.set(schema.shape.method.value, handler)
    }
    getServerCapabilities() {
      return { tools: {}, resources: {}, extensions: { 'openai/settings': { readTool: 'edit' } } }
    }
    async listTools() {
      return {
        tools: [
          {
            name: 'show',
            _meta: {
              ui: { resourceUri: 'ui://app/tool', visibility: ['model'] },
              'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.test'] }] },
            },
          },
          { name: 'edit', _meta: { ui: { visibility: ['app'] } } },
        ],
      }
    }
    async listResources() {
      return { resources: [{ uri: 'ui://app/listed', mimeType: 'text/html;profile=mcp-app' }] }
    }
    async readResource({ uri }: { uri: string }) {
      return {
        contents: [
          {
            uri,
            mimeType: 'text/html;profile=mcp-app',
            text: '<p>OK</p>',
            _meta: {
              ui: { csp: { frameDomains: ['http://127.0.0.1:43210'], allowLoopback: true } },
              'openai/ui': {
                availableDisplayModes: ['inline', 'fullscreen'],
                preferredDisplayMode: 'fullscreen',
                ...(uri === 'ui://app/tool' && { permissions: { loopbackNetwork: {} } }),
              },
            },
          },
        ],
      }
    }
  },
}))
import { OPERON_CHAT_META } from '../../../../shared/mcp-apps.js'
import { appInfo, readApp, callApp, classifyApp, resetAppConnections } from './host.js'
const server: PluginMcpServerExport = {
  pluginId: 'a',
  pluginName: 'A',
  server: 's',
  runtimeName: 'plugin-a:s',
  config: { transport: 'stdio', command: 'node' },
  requiresOAuth: false,
}
afterEach(() => {
  resetAppConnections()
  vi.useRealTimers()
  vi.clearAllMocks()
})
describe('MCP App host', () => {
  it('shares a lazy connection, discovers listed and tool-only UIs and closes it after idle', async () => {
    vi.useFakeTimers()
    const [info] = await Promise.all([appInfo(server, 'a'), readApp(server, 'ui://app/tool')])
    expect(info.resources).toEqual(['ui://app/tool', 'ui://app/listed'])
    expect(info.entrypoints).toEqual([{ tool: 'show', uri: 'ui://app/tool', type: 'file', extensions: ['.test'] }])
    expect(info.displayModes['ui://app/listed']).toEqual({
      availableDisplayModes: ['inline', 'fullscreen'],
      preferredDisplayMode: 'fullscreen',
    })
    expect(info.hasSettings).toBe(true)
    expect(info.hasMentions).toBe(false)
    expect(connect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(61000)
    expect(close).toHaveBeenCalledTimes(1)
    await classifyApp(server)
    await appInfo(server, 'a')
    expect(connect).toHaveBeenCalledTimes(1)
    await readApp(server, 'ui://app/tool')
    notify.get('notifications/tools/list_changed')!()
    await vi.advanceTimersByTimeAsync(61000)
    await appInfo(server, 'a')
    expect(connect).toHaveBeenCalledTimes(3)
    await appInfo({ ...server, config: { ...server.config, args: ['changed'] } }, 'a')
    expect(connect).toHaveBeenCalledTimes(4)
  })
  it('bounds the entire handshake, with the alpha.42 default when no timeout is configured', async () => {
    vi.useFakeTimers()
    for (const timeout of [undefined, 125]) {
      connect.mockImplementationOnce(() => new Promise<void>(() => {}))
      const target = { ...server, config: { ...server.config, startupTimeoutMs: timeout } }
      const duration = timeout ?? 30000
      const failure = expect(appInfo(target, 'a')).rejects.toThrow(`timed out after ${duration}ms`)
      await vi.advanceTimersByTimeAsync(duration)
      await failure
    }
  })
  it('uses the configured keepalive and reconnects on demand after a failed ping', async () => {
    vi.useFakeTimers()
    const target = { ...server, config: { ...server.config, keepAliveIntervalMs: 1000, keepAliveTimeoutMs: 200 } }
    await appInfo(target, 'a')
    ping.mockRejectedValueOnce(new Error('disconnected'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(ping).toHaveBeenCalledWith({ timeout: 200 })
    await appInfo(target, 'a')
    expect(connect).toHaveBeenCalledTimes(2)
  })
  it('binds the proxy to the server and resource and enforces app visibility', async () => {
    const uri = 'ui://app/listed'
    const { grant } = await readApp(server, uri)
    await expect(callApp(server, uri, grant, 'show', {})).rejects.toThrow('unavailable')
    expect(() => callApp({ ...server, runtimeName: 'plugin-b:s' }, uri, grant, 'edit', {})).toThrow('binding')
    expect(() => callApp(server, 'ui://app/tool', grant, 'edit', {})).toThrow('binding')
    await callApp(server, uri, grant, 'edit', {})
    expect(callTool).toHaveBeenCalledTimes(1)
  })
  it('attaches operon/chatId only for the builtin canvas target', async () => {
    const uri = 'ui://app/listed'
    const otherGrant = (await readApp(server, uri)).grant
    await callApp(server, uri, otherGrant, 'edit', {}, undefined, 42)
    expect(callTool).toHaveBeenLastCalledWith({ name: 'edit', arguments: {} })

    const builtin: PluginMcpServerExport = {
      ...server,
      pluginId: 'canvas-workflow',
      runtimeName: 'plugin-canvas:canvas',
      config: { transport: 'http', url: 'http://127.0.0.1:3100/api/canvas-workflow-mcp' },
    }
    const builtinGrant = (await readApp(builtin, uri)).grant
    await callApp(builtin, uri, builtinGrant, 'edit', {}, undefined, 42)
    expect(callTool).toHaveBeenLastCalledWith({
      name: 'edit',
      arguments: {},
      _meta: { [OPERON_CHAT_META]: 42 },
    })
  })
  it('grants allowLoopback only to local stdio servers declaring loopbackNetwork permission', async () => {
    const withPermission = await readApp(server, 'ui://app/tool')
    expect(withPermission.csp).toEqual({ frameDomains: ['http://127.0.0.1:43210'], allowLoopback: true })

    const withoutPermission = await readApp(server, 'ui://app/listed')
    expect(withoutPermission.csp).toEqual({ frameDomains: ['http://127.0.0.1:43210'] })

    const remoteHttp: PluginMcpServerExport = {
      ...server,
      runtimeName: 'plugin-remote:s',
      config: { transport: 'http', url: 'https://remote.example/mcp' },
    }
    const remote = await readApp(remoteHttp, 'ui://app/tool')
    expect(remote.csp).toEqual({ frameDomains: ['http://127.0.0.1:43210'] })
  })
})

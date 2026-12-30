import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginMcpServerExport } from '../operon-runtime/codex-plugin-apps.js'

// Connections, catalogs and chat-scoped sharing are the framework's McpAppsHost (tested there, in
// operon-agents e2e-mcp-apps). These cover what Operon adds on top: the frame grant, App
// visibility, which declared permissions are honoured, and what reaches the host per call.
const { callTool, readResource } = vi.hoisted(() => ({
  callTool: vi.fn(async (..._args: unknown[]) => ({ content: [] })),
  readResource: vi.fn(async (_server: unknown, uri: string) => ({
    html: '<p>OK</p>',
    csp: { frameDomains: ['http://127.0.0.1:43210'] },
    ...(uri === 'ui://app/tool' && { permissions: { loopbackNetwork: {} } }),
    displayModes: { availableDisplayModes: ['inline', 'fullscreen'] },
  })),
}))
vi.mock('operon-agents/mcp-apps', async (original) => ({
  ...(await original<typeof import('operon-agents/mcp-apps')>()),
  McpAppsHost: class {
    callTool = callTool
    readResource = readResource
    async catalog() {
      return {
        uris: ['ui://app/tool', 'ui://app/listed'],
        tools: [
          { name: 'show', _meta: { ui: { resourceUri: 'ui://app/tool', visibility: ['model'] } } },
          { name: 'edit', _meta: { ui: { visibility: ['app'] } } },
        ],
        extensions: {},
      }
    }
  },
}))
import { OPERON_SESSION_META } from '../../../../shared/mcp-apps.js'
import { readApp, callApp, callCatalogTool } from './host.js'

const server: PluginMcpServerExport = {
  pluginId: 'a',
  pluginName: 'A',
  server: 's',
  runtimeName: 'plugin-a:s',
  config: { transport: 'stdio', command: 'node' },
  requiresOAuth: false,
}
afterEach(() => vi.clearAllMocks())

describe('MCP App host', () => {
  it('binds an App frame to its server and resource and enforces app visibility', async () => {
    const uri = 'ui://app/listed'
    const { grant } = await readApp(server, uri)
    await expect(callApp(server, uri, grant, 'show', {})).rejects.toThrow('unavailable')
    expect(() => callApp({ ...server, runtimeName: 'plugin-b:s' }, uri, grant, 'edit', {})).toThrow('binding')
    expect(() => callApp(server, 'ui://app/tool', grant, 'edit', {})).toThrow('binding')
    await callApp(server, uri, grant, 'edit', {})
    expect(callTool).toHaveBeenCalledTimes(1)
  })
  it('passes the calling chat and the file to the host as an App call', async () => {
    const uri = 'ui://app/listed'
    const { grant } = await readApp(server, uri)
    await callApp(server, uri, grant, 'edit', { a: 1 }, '/x.test', 42)
    expect(callTool).toHaveBeenLastCalledWith(
      { key: 'plugin-a:s', config: { ...server.config, protocol: 'legacy' } },
      'edit',
      { a: 1 },
      { audience: 'app', session: 42, meta: { 'openai/resource': { path: '/x.test' } } },
    )
  })
  it('names the chat for the builtin canvas even before it is known to be an App', async () => {
    await callCatalogTool(server, 'show', {}, undefined, 7)
    expect(callTool).toHaveBeenLastCalledWith(expect.anything(), 'show', {}, { session: 7 })
    const builtin: PluginMcpServerExport = {
      ...server,
      pluginId: 'canvas-workflow',
      runtimeName: 'plugin-canvas:canvas',
      config: { transport: 'http', url: 'http://127.0.0.1:3100/api/canvas-workflow-mcp' },
    }
    await callCatalogTool(builtin, 'show', {}, undefined, 7)
    expect(callTool).toHaveBeenLastCalledWith(
      expect.anything(),
      'show',
      {},
      {
        session: 7,
        meta: { [OPERON_SESSION_META]: 7 },
      },
    )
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

    const builtinOpenArtifacts: PluginMcpServerExport = {
      ...server,
      pluginId: 'open-artifacts',
      runtimeName: 'plugin-open-artifacts:open-artifacts',
      config: { transport: 'http', url: 'http://127.0.0.1:3100/api/open-artifacts-mcp' },
    }
    const builtinOa = await readApp(builtinOpenArtifacts, 'ui://app/tool')
    expect(builtinOa.csp).toEqual({ frameDomains: ['http://127.0.0.1:43210'], allowLoopback: true })
  })
})

import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const CALLER_ARG = '__operon_opencode_session'
const beforeCallReturns = vi.hoisted(() => vi.fn<() => Promise<void>>())
const bindings = vi.hoisted(() => new Map<string, string>())
const endBrowserTurn = vi.hoisted(() => vi.fn(async (_turn: { sessionId: string; turnId: string }) => {}))
vi.mock('@operon/agent-runtime/opencode', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveOpencodeCaller: (sessionId: string) => bindings.get(sessionId),
}))

// Stand-in kernel sessions: each remembers which conversation built it and what
// it was asked to run, which is all routing has to get right.
const built = vi.hoisted(
  () =>
    [] as Array<{
      sessionId: string
      calls: Array<Record<string, unknown>>
      turnIds: string[]
      hasHostElicitation: boolean
      stops: number
    }>,
)
vi.mock('@operon/computer-use', () => {
  class CuaDriverService {
    socketPath = '/tmp/cua.sock'
    async start() {}
    async stop() {}
  }
  class NodeReplHost {
    alive = true
    async dispose() {}
  }
  class UserInputMonitor {
    query() {
      return {}
    }
    stop() {}
  }
  const listNodeReplTools = () => ({
    tools: [{ name: 'js', inputSchema: { type: 'object', properties: { source: { type: 'string' } } } }],
  })
  return {
    CuaDriverService,
    cuaDriverFileName: process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver',
    NodeReplHost,
    UserInputMonitor,
    CUA_DRIVER_SOCKET_ENV: 'CUA',
    OPERON_COMPUTER_USE_CLIENT_PATH_ENV: 'CU_PATH',
    createTomlConfigStore: () => ({}),
    listNodeReplTools,
    buildNodeReplMcpServer: async (opts: {
      fallbackTurnMetadata: () => { session_id: string }
      turnMetadataAugment: () => { turn_id: string }
      integration?: { requestElicitation?: unknown }
    }) => {
      const session = {
        sessionId: opts.fallbackTurnMetadata().session_id,
        calls: [] as Array<Record<string, unknown>>,
        turnIds: [] as string[],
        stops: 0,
        hasHostElicitation: typeof opts.integration?.requestElicitation === 'function',
      }
      built.push(session)
      return {
        server: {},
        listTools: listNodeReplTools,
        stop: () => {
          session.stops += 1
        },
        callTool: async (req: { params: { arguments?: Record<string, unknown> } }) => {
          session.calls.push({ ...(req.params.arguments ?? {}) })
          session.turnIds.push(opts.turnMetadataAugment().turn_id)
          await beforeCallReturns()
          return { content: [{ type: 'text', text: `ran in ${session.sessionId}` }] }
        },
        dispose: async () => {},
      }
    },
  }
})
vi.mock('@operon/browser-use', () => ({
  OPERON_BUILD_FLAVOR: 'dev',
  BUILD_FLAVOR_ENV: 'F',
  OPERON_BROWSER_CLIENT_PATH_ENV: 'B',
  endBrowserTurn,
}))
vi.mock('../services/browser-use-config.js', () => ({ getBrowserUseConfig: () => ({ enabled: true }) }))
vi.mock('../services/computer-use-config.js', () => ({ getComputerUseConfig: () => ({ enabled: false }) }))
vi.mock('../services/chrome-use-config.js', () => ({ getChromeUseConfig: () => ({ enabled: false }) }))
vi.mock('../services/ai/host-elicitation.js', () => ({ requestOperonElicitation: async () => ({ action: 'accept' }) }))
vi.mock('../services/computer-use-lifecycle.js', () => ({ setComputerUseServiceStopHandler: () => {} }))

const { nodeReplMcpRoutes, disposeAllNodeReplSessions } = await import('./node-repl-mcp.js')
const { UNKNOWN_CALLER_MESSAGE } = await import('./mcp-caller.js')
const { abortManagedChatTurn, beginChatTurn, emitChatTurnFinished } =
  await import('../services/ai/chat-turn-lifecycle.js')
const { setChatBackgroundTasks } = await import('../services/ai/chat-background-tasks.js')

describe('operon_cua_repl caller-routed endpoint', () => {
  const closers: Array<() => Promise<void>> = []

  async function endpoint(query = ''): Promise<URL> {
    const app = new Hono()
    app.route('/api/operon-cua-repl-mcp', nodeReplMcpRoutes())
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    await new Promise<void>((resolve) => server.once('listening', () => resolve()))
    const { port } = server.address() as AddressInfo
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    return new URL(`http://127.0.0.1:${port}/api/operon-cua-repl-mcp${query}`)
  }

  async function connect(url?: URL): Promise<Client> {
    const client = new Client({ name: 'node-repl-test', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(url ?? (await endpoint())))
    closers.push(() => client.close())
    return client
  }

  const text = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.stringify(result.content)

  beforeEach(() => {
    bindings.clear()
    built.length = 0
    endBrowserTurn.mockClear()
  })
  afterEach(async () => {
    await Promise.allSettled(closers.splice(0).map((close) => close()))
    await disposeAllNodeReplSessions()
  })

  it("runs each OpenCode session in its own conversation's kernel", async () => {
    bindings.set('ses_a', '101')
    bindings.set('ses_b', '202')
    const client = await connect()
    expect(client.getServerVersion()?.name).toBe('operon_cua_repl')
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['js'])

    expect(
      text(await client.callTool({ name: 'js', arguments: { source: 'a = 1', [CALLER_ARG]: 'ses_a' } })),
    ).toContain('ran in 101')
    expect(
      text(await client.callTool({ name: 'js', arguments: { source: 'b = 2', [CALLER_ARG]: 'ses_b' } })),
    ).toContain('ran in 202')
    expect(text(await client.callTool({ name: 'js', arguments: { source: 'a', [CALLER_ARG]: 'ses_a' } }))).toContain(
      'ran in 101',
    )

    // One session per conversation, reused, never seeing the routing argument,
    // and asking for consent through the host rather than the MCP client.
    expect(built.map((session) => session.sessionId)).toEqual(['101', '202'])
    expect(built[0].calls).toEqual([{ source: 'a = 1' }, { source: 'a' }])
    expect(built[1].calls).toEqual([{ source: 'b = 2' }])
    expect(built.every((session) => session.hasHostElicitation)).toBe(true)
  })

  it('keeps an in-flight chat call alive while a second client polls and disconnects', async () => {
    const url = await endpoint('?sessionId=42')
    const agent = await connect(url)
    let finishCall!: () => void
    const gate = new Promise<void>((resolve) => {
      finishCall = resolve
    })
    beforeCallReturns.mockReturnValueOnce(gate)
    const call = agent.callTool({ name: 'js', arguments: { code: 'first' } })
    try {
      await vi.waitFor(() => expect(built[0]?.calls).toHaveLength(1))
      const inspector = await connect(url)
      await inspector.listTools()
      await inspector.close()
    } finally {
      finishCall()
    }
    expect(text(await call)).toContain('ran in 42')
    expect(text(await agent.callTool({ name: 'js', arguments: { code: 'next' } }))).toContain('ran in 42')
    expect(built).toHaveLength(1)
    expect(built[0].hasHostElicitation).toBe(true)
  })

  describe('the end of a chat turn', () => {
    const finish = (turnId: string) => emitChatTurnFinished({ chatId: 42, turnId, status: 'completed' })
    const call = (client: Client) => client.callTool({ name: 'js', arguments: { code: '1' } })

    it('is reported to the browsers under the id its calls carried', async () => {
      const client = await connect(await endpoint('?sessionId=42'))
      beginChatTurn(42, 'a')
      await call(client)
      await call(client)
      finish('a')
      const [first, second] = built[0].turnIds
      expect(second).toBe(first)
      expect(endBrowserTurn.mock.calls).toEqual([[{ sessionId: '42', turnId: first }]])

      // A turn that never ran JavaScript opened nothing.
      beginChatTurn(42, 'b')
      finish('b')
      expect(endBrowserTurn).toHaveBeenCalledTimes(1)

      beginChatTurn(42, 'c')
      await call(client)
      finish('c')
      expect(built[0].turnIds[2]).not.toBe(first)
      expect(endBrowserTurn).toHaveBeenLastCalledWith({ sessionId: '42', turnId: built[0].turnIds[2] })
    })

    it('stops the script that is running, as pressing Stop does right away', async () => {
      const client = await connect(await endpoint('?sessionId=42'))
      beginChatTurn(42, 'a')
      await call(client)
      expect(built[0].stops).toBe(0)
      abortManagedChatTurn(42)
      expect(built[0].stops).toBe(1)
      // The turn that takes over runs scripts of its own by the time this one ends.
      beginChatTurn(42, 'b', { admission: 'force' })
      finish('a')
      expect(built[0].stops).toBe(1)
      finish('b')
      expect(built[0].stops).toBe(2)
    })

    it('waits for the turn that replaced it, and for a sub-agent still running', async () => {
      const client = await connect(await endpoint('?sessionId=42'))
      beginChatTurn(42, 'a')
      await call(client)
      beginChatTurn(42, 'b', { admission: 'force' })
      finish('a')
      expect(endBrowserTurn).not.toHaveBeenCalled()

      setChatBackgroundTasks(42, [
        { taskId: 't', taskType: 'local_agent', status: 'running', description: '' },
      ] as never)
      finish('b')
      expect(endBrowserTurn).not.toHaveBeenCalled()

      setChatBackgroundTasks(42, [])
      beginChatTurn(42, 'c')
      finish('c')
      expect(endBrowserTurn.mock.calls).toEqual([[{ sessionId: '42', turnId: built[0].turnIds[0] }]])
    })
  })

  it('refuses a call that names no known conversation', async () => {
    const client = await connect()
    const untagged = await client.callTool({ name: 'js', arguments: { source: '1' } })
    expect(untagged.isError).toBe(true)
    expect(text(untagged)).toContain(UNKNOWN_CALLER_MESSAGE)
    const unknown = await client.callTool({ name: 'js', arguments: { source: '1', [CALLER_ARG]: 'ses_gone' } })
    expect(unknown.isError).toBe(true)
    expect(built).toEqual([])
  })
})

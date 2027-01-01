/** Whose conversation a memory write is recorded under. */
import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const CALLER_ARG = '__operon_opencode_session'
const bindings = vi.hoisted(() => new Map<string, string>())
vi.mock('@operon/agent-runtime/opencode', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveOpencodeCaller: (sessionId: string) => bindings.get(sessionId),
}))
const engine = { projectOfChat: (chatId: number) => (chatId === 7 ? '/code/read' : null) }
vi.mock('../services/memory/index.js', () => ({ MemoryService: { getInstance: () => ({ getEngine: () => engine }) } }))
const dispatch = vi.hoisted(() => vi.fn(async () => 'ok'))
vi.mock('../services/memory/operations.js', () => ({
  MEMORY_MCP_TOOLS: [{ name: 'memory_write', description: '', inputSchema: { type: 'object' } }],
  dispatchMemoryTool: dispatch,
}))

const { memoryMcpRoutes } = await import('./memory-mcp.js')
const { setExtraction } = await import('../services/memory-maintenance/extraction-source.js')

const closers: Array<() => Promise<void>> = []

async function callTool(query: string, args: Record<string, unknown>) {
  const app = new Hono()
  app.route('/api/memory-mcp', memoryMcpRoutes())
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const { port } = server.address() as AddressInfo
  const client = new Client({ name: 'memory-test', version: '1' })
  closers.push(async () => {
    await client.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/api/memory-mcp${query}`)))
  return client.callTool({ name: 'memory_write', arguments: { text: 'x', ...args } })
}

/** What the tool receives as arguments and context for one call. */
async function call(query: string, args: Record<string, unknown> = {}) {
  await callTool(query, args)
  const [, , received, context] = dispatch.mock.lastCall as unknown as [
    unknown,
    string,
    unknown,
    { source?: string; project: string | null; learnedAt?: number },
  ]
  return { received, ...context }
}

beforeEach(() => {
  bindings.clear()
  dispatch.mockClear()
})
afterEach(async () => {
  setExtraction(null)
  await Promise.allSettled(closers.splice(0).map((close) => close()))
})

it('uses the chat in the URL', async () => {
  expect(await call('?chatId=42')).toEqual({ received: { text: 'x' }, source: 'chat:42', project: null })
  expect(await call('?chatId=42&project=%2Fcode%2Fxui')).toMatchObject({ project: '/code/xui' })
})

it('uses the calling session on OpenCode, and never shows the tool its argument', async () => {
  bindings.set('ses_a', '101')
  expect(await call('?chatId=', { [CALLER_ARG]: 'ses_a' })).toMatchObject({
    received: { text: 'x' },
    source: 'chat:101',
  })
})

it('still writes when it cannot tell which conversation called', async () => {
  expect(await call('?chatId=', { [CALLER_ARG]: 'ses_gone' })).toEqual({
    received: { text: 'x' },
    source: undefined,
    project: null,
  })
})

it('uses the conversation being read for the background extractor', async () => {
  setExtraction({ source: 'chat:7', learnedAt: 5 })
  expect(await call('?chatId=&origin=maintenance', { [CALLER_ARG]: 'ses_a' })).toMatchObject({
    source: 'chat:7',
    project: '/code/read',
    learnedAt: 5,
  })
})

it('tells the agent what is wrong with a call, without the stack', async () => {
  dispatch.mockRejectedValueOnce(new Error('reason is required'))
  expect(await callTool('?chatId=42', {})).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'Error: reason is required' }],
  })
})

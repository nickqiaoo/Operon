// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WEBMCP_SHIM_SCRIPT } from './webmcp-shim'

interface WebMcpToolSpec {
  name: string
  title?: string
  description: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean }
  execute: (input: unknown, client: { requestUserInteraction: <T>(cb: () => Promise<T> | T) => Promise<T> }) => unknown
}

interface ModelContextApi extends EventTarget {
  registerTool(tool: WebMcpToolSpec): { unregister: () => void }
  unregisterTool(name: string): void
  provideContext(options: { tools: WebMcpToolSpec[] }): void
  clearContext(): void
}

interface HostWebMcpApi {
  list(): {
    documentId: string
    tools: Array<{
      name: string
      title?: string
      description: string
      input_schema: Record<string, unknown>
      read_only: boolean
      registration_id: string
    }>
  }
  invoke(registrationId: string, inputJson: string, timeoutMs: number): Promise<string>
}

// The server typecheck also includes this jsdom test without the browser globals.
const dom = globalThis as typeof globalThis & {
  document: { modelContext: ModelContextApi }
  Document: { prototype: { modelContext?: ModelContextApi } }
}

const HOST_SYM = Symbol.for('operon.webmcp')

function getModelContext(): ModelContextApi {
  return (navigator as Navigator & { modelContext: ModelContextApi }).modelContext
}

function getDocumentModelContext(): ModelContextApi {
  return dom.document.modelContext
}

function getHostApi(): HostWebMcpApi {
  return (globalThis as Record<symbol, HostWebMcpApi>)[HOST_SYM]
}

function runShim(): void {
  new Function(WEBMCP_SHIM_SCRIPT)()
}

function cleanupGlobals(): void {
  delete (Navigator.prototype as unknown as Record<string, unknown>).modelContext
  delete dom.Document.prototype.modelContext
  delete (navigator as unknown as Record<string, unknown>).modelContext
  delete (globalThis as Record<symbol, unknown>)[HOST_SYM]
}

describe('WEBMCP_SHIM_SCRIPT', () => {
  beforeEach(() => {
    cleanupGlobals()
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      Object.defineProperty(globalThis, 'crypto', {
        value: { ...(globalThis.crypto ?? {}), randomUUID },
        configurable: true,
      })
    }
  })

  afterEach(() => {
    cleanupGlobals()
  })

  it('registers tools and exposes registration_id, default input_schema, and read_only via host list()', () => {
    runShim()
    const ctx = getModelContext()
    expect(ctx).toBe(getDocumentModelContext())

    ctx.registerTool({
      name: 'ping',
      description: 'Ping the app',
      execute: () => ({ pong: true }),
    })
    ctx.registerTool({
      name: 'inspect.state',
      title: 'Inspect State',
      description: 'Read current state',
      inputSchema: { type: 'object', properties: { id: { type: 'number' } } },
      annotations: { readOnlyHint: true },
      execute: () => ({ ok: true }),
    })

    const listed = getHostApi().list()
    expect(typeof listed.documentId).toBe('string')
    expect(listed.documentId.length).toBeGreaterThan(0)
    expect(listed.tools).toHaveLength(2)
    expect(listed.tools[0]).toEqual({
      name: 'ping',
      description: 'Ping the app',
      input_schema: { type: 'object', properties: {} },
      read_only: false,
      registration_id: `${listed.documentId}:1`,
    })
    expect(listed.tools[1]).toEqual({
      name: 'inspect.state',
      title: 'Inspect State',
      description: 'Read current state',
      input_schema: { type: 'object', properties: { id: { type: 'number' } } },
      read_only: true,
      registration_id: `${listed.documentId}:2`,
    })
  })

  it('rejects duplicate names, invalid names/fields with TypeError, and the 101st tool', () => {
    runShim()
    const ctx = getModelContext()

    expect(() => ctx.registerTool({ name: 'bad name!', description: 'x', execute: () => null })).toThrow(TypeError)
    expect(() => ctx.registerTool({ name: '', description: 'x', execute: () => null })).toThrow(TypeError)
    expect(() => ctx.registerTool({ name: 'ok', description: '   ', execute: () => null })).toThrow(TypeError)
    expect(() =>
      ctx.registerTool({
        name: 'ok',
        description: 'x',
        inputSchema: [] as unknown as Record<string, unknown>,
        execute: () => null,
      }),
    ).toThrow(TypeError)

    ctx.registerTool({ name: 'dup', description: 'First', execute: () => 1 })
    expect(() => ctx.registerTool({ name: 'dup', description: 'Second', execute: () => 2 })).toThrow(
      'WebMCP tool "dup" is already registered',
    )

    for (let i = 1; i < 100; i++) {
      ctx.registerTool({ name: `tool_${i}`, description: `Tool ${i}`, execute: () => i })
    }
    expect(getHostApi().list().tools).toHaveLength(100)
    expect(() => ctx.registerTool({ name: 'tool_100', description: 'Too many', execute: () => 100 })).toThrow(
      'WebMCP tool limit (100) reached',
    )
  })

  it('dispatches toolchange on unregister handle, unregisterTool, clearContext, and once on provideContext', () => {
    runShim()
    const ctx = getModelContext()
    let changes = 0
    ctx.addEventListener('toolchange', () => {
      changes++
    })

    const handle = ctx.registerTool({ name: 'a', description: 'A', execute: () => 1 })
    ctx.registerTool({ name: 'b', description: 'B', execute: () => 2 })
    expect(changes).toBe(2)

    handle.unregister()
    expect(changes).toBe(3)
    expect(
      getHostApi()
        .list()
        .tools.map((t) => t.name),
    ).toEqual(['b'])

    ctx.unregisterTool('missing')
    expect(changes).toBe(3)

    ctx.unregisterTool('b')
    expect(changes).toBe(4)

    ctx.clearContext()
    expect(changes).toBe(4)

    ctx.provideContext({
      tools: [
        { name: 'x', description: 'X', execute: () => 'x' },
        { name: 'y', description: 'Y', execute: () => 'y' },
      ],
    })
    expect(changes).toBe(5)
    expect(
      getHostApi()
        .list()
        .tools.map((t) => t.name),
    ).toEqual(['x', 'y'])

    // Failed provideContext throws and keeps the cleared state.
    expect(() =>
      ctx.provideContext({
        tools: [
          { name: 'good', description: 'Good', execute: () => 1 },
          { name: 'bad name', description: 'Bad', execute: () => 2 },
        ],
      }),
    ).toThrow(TypeError)
    expect(getHostApi().list().tools).toEqual([])
  })

  it('invokes tools, normalizes undefined to null, propagates errors, enforces timeout, and rejects stale registrations', async () => {
    runShim()
    const ctx = getModelContext()

    const handle = ctx.registerTool({
      name: 'echo',
      description: 'Echo input',
      execute: async (input, client) => client.requestUserInteraction(async () => ({ received: input })),
    })
    ctx.registerTool({
      name: 'nothing',
      description: 'Returns undefined',
      execute: () => undefined,
    })
    ctx.registerTool({
      name: 'boom',
      description: 'Throws',
      execute: () => {
        throw new Error('kaboom')
      },
    })
    ctx.registerTool({
      name: 'slow',
      description: 'Hangs',
      execute: () => new Promise(() => {}),
    })
    ctx.registerTool({
      name: 'circular',
      description: 'Unserializable',
      execute: () => {
        const a: Record<string, unknown> = {}
        a.self = a
        return a
      },
    })

    const byName = new Map(
      getHostApi()
        .list()
        .tools.map((t) => [t.name, t.registration_id]),
    )

    const echoed = await getHostApi().invoke(byName.get('echo')!, JSON.stringify({ n: 42 }), 500)
    expect(JSON.parse(echoed)).toEqual({ received: { n: 42 } })

    const nothing = await getHostApi().invoke(byName.get('nothing')!, '{}', 500)
    expect(nothing).toBe('null')

    await expect(getHostApi().invoke(byName.get('boom')!, '{}', 500)).rejects.toThrow('kaboom')

    await expect(getHostApi().invoke(byName.get('slow')!, '{}', 20)).rejects.toThrow(
      'WebMCP tool "slow" timed out after 20ms',
    )

    await expect(getHostApi().invoke(byName.get('circular')!, '{}', 500)).rejects.toThrow(
      'WebMCP tool "circular" returned a value that is not JSON-serializable',
    )

    handle.unregister()
    await expect(getHostApi().invoke(byName.get('echo')!, '{}', 500)).rejects.toThrow('OPERON_WEBMCP_STALE')
  })

  it('does not overwrite an existing native navigator.modelContext', () => {
    const nativeContext = { native: true }
    Object.defineProperty(navigator, 'modelContext', {
      value: nativeContext,
      configurable: true,
    })

    runShim()

    expect((navigator as Navigator & { modelContext: unknown }).modelContext).toBe(nativeContext)
    expect((globalThis as Record<symbol, unknown>)[HOST_SYM]).toBeUndefined()
  })
})

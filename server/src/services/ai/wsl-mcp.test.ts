import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { describe, expect, it, vi } from 'vitest'
import { createRuntime, defineProvider, type RuntimeMcpServers } from '@operon/agent-runtime'
import * as paths from '../cli-path-config.js'
import { SessionManager } from './session-manager.js'
import { wslMcpServers } from './wsl-mcp.js'

const codex = String.raw`\\wsl$\Ubuntu\bin\codex`
const host = 'C:\\Program Files\\Operon\\Operon.exe'
const script = 'C:\\Program Files\\Operon\\resources\\operon-runtime\\wsl-mcp-stdio.js'

describe('Operon MCP over WSL interop', () => {
  it('only maps Operon loopback endpoints and keeps the token out of command arguments', () => {
    const servers: RuntimeMcpServers = {
      operon_cua_repl: { type: 'http', url: 'http://127.0.0.1:3165/api/operon-cua-repl-mcp?token=secret' },
      third: { type: 'http', url: 'http://127.0.0.1:9999/api/foo' },
      remote: { type: 'http', url: 'https://example.org/tools' },
      own: { command: 'mytool' },
    }
    expect(wslMcpServers(servers, host)).toBe(servers)
    const result = wslMcpServers(servers, codex, host, script, '3165')
    expect(result).toEqual({
      ...servers,
      operon_cua_repl: {
        type: 'stdio',
        command: '/mnt/c/Program Files/Operon/Operon.exe',
        args: [script],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          WSLENV: 'ELECTRON_RUN_AS_NODE/w:OPERON_MCP_ENDPOINT/w',
          OPERON_MCP_ENDPOINT: JSON.stringify({ url: 'http://127.0.0.1:3165/api/operon-cua-repl-mcp?token=secret' }),
        },
      },
    })
  })

  it('keeps active, resumed and forked sessions on their original CLI after changing the default', async () => {
    const windows = 'C:\\bin\\codex.exe'
    let selected = codex
    const used: (string | undefined)[] = []
    const info = { id: 'codex', label: 'Codex', logo: '' }
    const manager = new SessionManager(
      createRuntime({
        host: { resolveBinary: () => selected },
        providers: [
          defineProvider({
            id: 'codex',
            info,
            create(ctx) {
              used.push(ctx.resolveBinary('codex'))
              return {
                providerInfo: info,
                async getDescriptor() {
                  throw new Error('unused')
                },
                async createSession() {
                  return { id: undefined, async *send() {}, abort() {}, async close() {}, respond: () => false }
                },
              }
            },
          }),
        ],
      }),
    )
    const session = vi
      .spyOn(paths, 'sessionCliPath')
      .mockImplementation((id, sessionId) => (id === 'codex' && sessionId === 'original' ? codex : undefined))
    const params = { cwd: 'D:\\repo' }
    vi.stubGlobal('process', Object.defineProperty(Object.create(process), 'platform', { value: 'win32' }))
    try {
      const original = await manager.getOrCreate(1, 'codex', params)
      selected = windows
      expect(await manager.getOrCreate(1, 'codex', params)).toBe(original)
      expect((await manager.getOrCreate(2, 'codex', params)).cliPath).toBe(windows)
      await manager.destroy(1)
      await manager.getOrCreate(1, 'codex', { ...params, resume: 'original' })
      await manager.createStandaloneSession('codex', { ...params, fork: { from: 'original' } })
      expect(used).toEqual([codex, windows, codex, codex])
    } finally {
      session.mockRestore()
      vi.unstubAllGlobals()
      await manager.destroyAll()
    }
  })

  it('round trips JSON-RPC, preserves the session header, and exits on EOF', async () => {
    const sessions: (string | undefined)[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      sessions.push(req.headers['mcp-session-id']?.toString())
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-123' })
      const { id } = JSON.parse(body)
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')
    const executable = process.env.OPERON_TEST_ELECTRON ?? process.execPath
    const entry = process.env.OPERON_TEST_MCP_SCRIPT ?? 'scripts/wsl-mcp-stdio.mjs'
    const child = spawn(executable, [entry], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        OPERON_MCP_ENDPOINT: JSON.stringify({ url: `http://127.0.0.1:${address.port}/api/test-mcp` }),
      },
      windowsHide: true,
    })
    const lines = createInterface({ input: child.stdout })
    try {
      for (const id of [1, 2]) {
        const reply = once(lines, 'line')
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }) + '\n')
        const [line] = await reply
        expect(JSON.parse(line)).toEqual({ jsonrpc: '2.0', id, result: { ok: true } })
      }
      expect(sessions).toEqual([undefined, 'session-123'])
      const exit = once(child, 'exit')
      child.stdin.end()
      expect((await exit)[0]).toBe(0)
    } finally {
      child.kill()
      lines.close()
      server.closeAllConnections()
      server.close()
    }
  }, 15_000)
})

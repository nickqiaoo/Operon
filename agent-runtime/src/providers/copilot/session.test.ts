import { describe, expect, it } from 'vitest'
import { toCopilotMcpServers } from './session.js'

describe('toCopilotMcpServers', () => {
  it('passes HTTP and stdio MCP servers into the Copilot SDK shape', () => {
    expect(
      toCopilotMcpServers({
        operon_cua_repl: {
          type: 'http',
          url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp?sessionId=42',
        },
        local: {
          command: 'node',
          args: ['server.mjs'],
          env: { TOKEN: 'test' },
        },
      }),
    ).toEqual({
      operon_cua_repl: {
        type: 'http',
        url: 'http://127.0.0.1:3100/api/operon-cua-repl-mcp?sessionId=42',
        headers: undefined,
      },
      local: {
        type: 'stdio',
        command: 'node',
        args: ['server.mjs'],
        env: { TOKEN: 'test' },
      },
    })
  })
})

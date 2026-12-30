import { describe, expect, it } from 'vitest'
import type { RuntimeMcpServers } from '../types.js'
import { toClaudeMcpServers } from './claude/config.js'
import { buildConfigOverrides } from './codex/sdk/converters/settings-merger.js'
import { toCodexMcpServers } from './codex/session.js'
import { toCopilotMcpServers } from './copilot/session.js'
import { toQoderMcpServers } from './qoder/config.js'

const servers: RuntimeMcpServers = {
  repl: { type: 'http', url: 'http://127.0.0.1/repl', alwaysLoadTools: ['js', 'js_reset'] },
  other: { type: 'http', url: 'http://127.0.0.1/other' },
}
const other = { type: 'http', url: 'http://127.0.0.1/other' }

describe('a server whose tools are always loaded', () => {
  it('is never deferred by Claude Code', () => {
    expect(toClaudeMcpServers(servers)).toEqual({
      repl: { type: 'http', url: 'http://127.0.0.1/repl', alwaysLoad: true },
      other,
    })
  })

  it('has its tools named one by one for Qoder', () => {
    expect(toQoderMcpServers(servers)).toEqual({
      repl: {
        type: 'http',
        url: 'http://127.0.0.1/repl',
        tools: [
          { name: 'js', alwaysLoad: true },
          { name: 'js_reset', alwaysLoad: true },
        ],
      },
      other,
    })
  })

  // Measured with codex-cli 0.179.0: these are the accepted values, and `thread/start`
  // ignores a setting it does not know.
  it('is kept out of tool search and code mode in Codex', () => {
    const overrides = buildConfigOverrides({ mcpServers: toCodexMcpServers(servers) }) ?? {}
    expect(overrides['mcp_servers.repl.omit_tools_from']).toEqual(['code_mode', 'deferred'])
    expect(Object.keys(overrides)).not.toContain('mcp_servers.other.omit_tools_from')
  })

  it('is passed plainly to an agent with nothing to switch off', () => {
    expect(toCopilotMcpServers(servers)?.repl).toEqual({
      type: 'http',
      url: 'http://127.0.0.1/repl',
      headers: undefined,
    })
  })
})

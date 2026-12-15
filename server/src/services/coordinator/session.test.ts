import { describe, expect, it } from 'vitest'
import { withStandingAgentInstructions } from '../ai/agent-prompts.js'
import type { McpServersConfig } from '../mcp-config.js'
import { scopeCoordinatorTools, type CoordinatorProfile } from './runtime.js'
import { sessionProfileHash } from './session.js'

const profile: CoordinatorProfile = {
  role: 'bot', owner: { kind: 'bot', botId: 3 }, cwd: '/work',
  turn: { chatId: 42, providerId: 'opencode', messages: [] },
}
const mounts = (port = 5111): McpServersConfig => ({
  external_agent: { type: 'http', url: 'http://127.0.0.1:' + port + '/api/external-agent-mcp?token=' + port },
  schedule: { command: 'schedule' }, workflow: { command: 'workflow' },
  memory: { command: 'memory' }, visual: { command: 'visual' },
})

describe('Coordinator session scope', () => {
  it('ignores only local gateway rotation and request data when comparing profiles', () => {
    const options = { cwd: '/work', model: 'one' }
    const hash = sessionProfileHash(profile, 'opencode', options, mounts())
    expect(sessionProfileHash({ ...profile, turn: { messages: [], requestId: 'new' } }, 'opencode', options, mounts(6111))).toBe(hash)
    expect(sessionProfileHash({ ...profile, canDelegate: true }, 'opencode', options, mounts())).not.toBe(hash)
    expect(sessionProfileHash(profile, 'opencode', { ...options, model: 'two' }, mounts())).not.toBe(hash)
    const plugin = (port: number) => sessionProfileHash(profile, 'opencode', options, {
      local: { type: 'http', url: 'http://127.0.0.1:' + port + '/api/custom' },
    })
    expect(plugin(5111)).not.toBe(plugin(6111))
  })

  it('pins Bot Home to its chat and restricts tools independently for each role', () => {
    const home = mounts()
    scopeCoordinatorTools(profile, home)
    expect(Object.keys(home)).toEqual(['external_agent'])
    expect(home.external_agent).toMatchObject({ url: expect.stringContaining('chatId=42') })
    const worker = mounts()
    scopeCoordinatorTools({ ...profile, role: 'worker' }, worker)
    expect(Object.keys(worker)).toEqual(['visual'])
    const notes = mounts()
    scopeCoordinatorTools({ ...profile, role: 'worker', canAppendNote: true }, notes)
    expect(Object.keys(notes).sort()).toEqual(['bot_notes', 'visual'])
    expect(notes.bot_notes).toMatchObject({ url: expect.stringContaining('scope=bot-notes') })
    const thread = mounts()
    scopeCoordinatorTools({ ...profile, role: 'thread' }, thread)
    expect(thread).not.toHaveProperty('memory')
    expect(thread).toHaveProperty('external_agent')
  })

  it('keeps global memory instructions out of private sessions only', () => {
    expect(withStandingAgentInstructions('notes')).toContain('memory_search')
    const instructions = withStandingAgentInstructions('notes', true)
    expect(instructions).not.toContain('memory_search')
    expect(instructions).toContain('notes')
  })
})

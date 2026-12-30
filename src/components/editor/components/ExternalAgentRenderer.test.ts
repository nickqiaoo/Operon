import { describe, expect, it } from 'vitest'
import { externalAgentIdOf, isRepeatExternalAgentLine } from './ExternalAgentRenderer'

// Codex wraps MCP results as { server, tool, status, result: { content: [{ text }] } }.
const wrapped = (body: Record<string, unknown>) => ({
  server: 'external_agent',
  status: 'completed',
  result: { content: [{ type: 'text', text: JSON.stringify(body) }] },
})

const run = (agentId: string) => ({
  type: 'dynamic-tool',
  toolName: 'mcp__external_agent__external_agent_run',
  state: 'output-available',
  input: { arguments: { agent_type: 'claude-code', description: 'Fix it' } },
  output: wrapped({ task_id: 't1', agent_id: agentId, agent_type: 'claude-code', status: 'running' }),
})

const send = (agentId: string, output?: unknown) => ({
  type: 'dynamic-tool',
  toolName: 'mcp__external_agent__external_agent_send',
  state: 'output-available',
  input: { arguments: { agent_id: agentId, prompt: 'More' } },
  output: output ?? wrapped({ task_id: 't2', agent_id: agentId, agent_type: 'claude-code', status: 'running' }),
})

describe('externalAgentIdOf', () => {
  it('reads the id from a run output and from a send input', () => {
    expect(externalAgentIdOf(run('ext-1'))).toBe('ext-1')
    // A send that failed (quota, closed chat) has no id in its output.
    expect(externalAgentIdOf(send('ext-1', 'Delivery was cancelled.'))).toBe('ext-1')
    expect(externalAgentIdOf({ toolName: 'exec', output: wrapped({ agent_id: 'ext-1' }) })).toBeUndefined()
  })
})

describe('isRepeatExternalAgentLine', () => {
  it('keeps the first line of one child and hides the later ones', () => {
    const parts = [{ type: 'text', text: 'hi' }, send('ext-1'), send('ext-1'), run('ext-2'), send('ext-2')]
    expect(parts.map((_, i) => isRepeatExternalAgentLine(parts, i))).toEqual([false, false, true, false, true])
  })

  it('does not merge calls whose agent is unknown', () => {
    const unknown = { type: 'dynamic-tool', toolName: 'external_agent_run', input: {}, output: '' }
    expect(isRepeatExternalAgentLine([unknown, unknown], 1)).toBe(false)
  })
})

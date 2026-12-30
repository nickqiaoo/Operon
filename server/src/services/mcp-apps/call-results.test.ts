import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { recordAppResult, trackAppResults, wantsAppResult } from './call-results.js'

const args = { title: 'Login', xml: '<mxGraphModel/>' }
const result = {
  content: [
    { type: 'text', text: '{"id":"d1"}' },
    { type: 'text', text: 'Saved.' },
  ],
  structuredContent: { id: 'd1' },
}
const part = (fields: Record<string, unknown> = {}) =>
  ({
    type: 'tool-result',
    toolCallId: 'c1',
    toolName: 'MCP Tool create_diagram',
    dynamic: true,
    input: JSON.stringify({ Arguments: args, ServerName: 'plugin_drawio', ToolName: 'create_diagram' }),
    output: { output: 'file:///tmp/output.txt', raw: { output: 'file:///tmp/output.txt' } },
    ...fields,
  }) as unknown as RuntimeStreamPart
const attached = (value: RuntimeStreamPart) =>
  (value as { providerMetadata?: { operon?: { mcpAppResult?: unknown } } }).providerMetadata?.operon?.mcpAppResult

let turn: ReturnType<typeof trackAppResults> | undefined
afterEach(() => turn?.close())

describe('App results of a turn', () => {
  it('puts the whole result on the call it answers, once', () => {
    turn = trackAppResults(7)
    recordAppResult(7, { mount: 'plugin_drawio', tool: 'create_diagram', args, result })
    expect(
      attached(
        turn.attach(
          part({ input: JSON.stringify({ Arguments: {}, ServerName: 'plugin_drawio', ToolName: 'create_diagram' }) }),
        ),
      ),
    ).toBeUndefined()
    expect(attached(turn.attach(part()))).toEqual(result)
    expect(attached(turn.attach(part()))).toBeUndefined()
  })

  it('matches the other names ACP agents use', () => {
    turn = trackAppResults(7)
    for (const fields of [
      { toolName: 'use_tool', input: { tool_name: 'plugin_drawio__create_diagram', tool_input: args } },
      { toolName: 'mcp__plugin_drawio__create_diagram', input: args },
    ]) {
      recordAppResult(7, { mount: 'plugin_drawio', tool: 'create_diagram', args, result })
      expect(attached(turn.attach(part(fields)))).toEqual(result)
    }
  })

  it('leaves agents that report the result themselves alone, and keeps nothing after the turn', () => {
    turn = trackAppResults(7)
    recordAppResult(7, { mount: 'plugin_drawio', tool: 'create_diagram', args, result })
    const own = part({ output: result })
    expect(turn.attach(own)).toBe(own)
    expect(wantsAppResult(7)).toBe(true)
    expect(wantsAppResult(8)).toBe(false)
    turn.close()
    expect(wantsAppResult(7)).toBe(false)
  })
})

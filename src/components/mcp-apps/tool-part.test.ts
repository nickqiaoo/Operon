import { describe, expect, it } from 'vitest'
import { toolNotifications } from './tool-notifications'
import type { McpAppInfo } from '@shared/mcp-apps'
import { appToolResult, matchApp } from './tool-part'

const app: McpAppInfo = {
  id: 'plugin-a:a',
  mount: 'plugin_a',
  tools: [{ name: 'show', uri: 'ui://a/view', qualifiedName: 'mcp__plugin_a_a__show' }],
  declaresApp: true,
  resources: ['ui://a/view'],
  capabilities: {},
  entrypoints: [],
  displayModes: {},
  hasSettings: false,
  hasMentions: false,
}
describe('inline MCP Apps', () => {
  it('matches the server and tool, including Codex-wrapped arguments', () => {
    const input = { arguments: { item: 1 } }
    const part = {
      toolName: 'mcp__plugin_a__show',
      input: { server: 'plugin_a', tool: 'show', arguments: input },
      output: 'ok',
    }
    expect(matchApp(part, [app])?.input).toEqual(input)
    expect(matchApp({ ...part, toolName: 'mcp__other__show' }, [app])).toBeUndefined()
  })
  it('preserves Codex content blocks in order when optional metadata is null', () => {
    const content = [
      { type: 'text', text: 'diagram' },
      { type: 'text', text: '<xml/>' },
    ]
    expect(appToolResult({ output: { result: { content, structuredContent: null, _meta: null } } }).content).toEqual(
      content,
    )
    expect(appToolResult({ output: 'legacy text' }).content).toEqual([{ type: 'text', text: 'legacy text' }])
  })
})

it('sends value changes independently per call and bridge', async () => {
  const events: string[] = []
  const bridge = {
    sendToolInput: async () => {
      events.push('input')
    },
    sendToolResult: async () => {
      events.push('result')
    },
  }
  const push = toolNotifications(bridge)
  await push('a', { x: 1, y: 2 }, { content: [] })
  await push('a', { y: 2, x: 1 }, { content: [] })
  await push('a', { x: 3 }, { content: [] })
  await push('a', { x: 3 }, { content: [], isError: true })
  await push('b', { x: 3 }, { content: [], isError: true })
  await toolNotifications(bridge)('b', { x: 3 }, { content: [], isError: true })
  expect(events).toEqual(['input', 'result', 'input', 'result', 'input', 'result', 'input', 'result'])
})
it('mounts an errored native App and reads its dedicated result', () => {
  const result = { content: [{ type: 'text', text: 'failed' }], isError: true, _meta: { detail: 'app' } }
  const part = { toolName: 'mcp__plugin_a__show', resultProviderMetadata: { operon: { mcpAppResult: result } } }
  expect(matchApp(part, [app])?.name).toBe('show')
  expect(appToolResult(part)).toMatchObject(result)
})

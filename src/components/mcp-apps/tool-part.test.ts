import { describe, expect, it } from 'vitest'
import { toolNotifications } from './tool-notifications'
import type { McpAppInfo } from '@shared/mcp-apps'
import { appToolResult, matchApp, panelEntry } from './tool-part'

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
  it('recognizes an Antigravity call and splits its joined result back into blocks', () => {
    const data = { xml: '<a value="}{ \\"q\\""/>', id: 'd1' }
    const text = JSON.stringify(data) + '\nThe diagram is shown.\nSaved.'
    const part = {
      toolName: 'MCP Tool show',
      input: { Arguments: { item: 1 }, ServerName: 'plugin_a', ToolName: 'show' },
      output: { output: text, raw: { output: text } },
    }
    expect(matchApp(part, [app])).toMatchObject({ id: app.id, name: 'show', input: { item: 1 }, state: 'done' })
    expect(appToolResult(part)).toEqual({
      content: [
        { type: 'text', text: JSON.stringify(data) },
        { type: 'text', text: 'The diagram is shown.\nSaved.' },
      ],
      structuredContent: data,
    })
    expect(appToolResult({ output: { output: 'plain' } })).toEqual({ content: [{ type: 'text', text: 'plain' }] })
    expect(matchApp({ ...part, input: { ...part.input, ServerName: 'other' } }, [app])).toBeUndefined()
  })
  it('rebuilds structuredContent from the bare JSON Claude Code keeps', () => {
    const data = { workflow: { id: 6, name: 'Stream Test' }, version: 1 }
    for (const output of [data, JSON.stringify(data)]) {
      const result = appToolResult({ output })
      expect(result.structuredContent).toEqual(data)
      expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(data) }])
    }
    // A structured payload that happens to have a `result` key is still the payload.
    expect(appToolResult({ output: { result: 'ok' } }).structuredContent).toEqual({ result: 'ok' })
  })
})

it('sends value changes independently per call and bridge', async () => {
  const events: string[] = []
  const bridge = {
    sendToolInput: async () => {
      events.push('input')
    },
    sendToolInputPartial: async () => {
      events.push('partial')
    },
    sendToolResult: async () => {
      events.push('result')
    },
  }
  const push = toolNotifications(bridge)
  await push.update('a', { x: 1, y: 2 }, { content: [] }, false)
  await push.update('a', { y: 2, x: 1 }, { content: [] }, false)
  await push.update('a', { x: 3 }, { content: [] }, false)
  await push.update('a', { x: 3 }, { content: [], isError: true }, false)
  await push.update('b', { x: 3 }, { content: [], isError: true }, false)
  await toolNotifications(bridge).update('b', { x: 3 }, { content: [], isError: true }, false)
  expect(events).toEqual(['input', 'result', 'input', 'result', 'input', 'result', 'input', 'result'])
})
it('mounts an errored native App and reads its dedicated result', () => {
  const result = { content: [{ type: 'text', text: 'failed' }], isError: true, _meta: { detail: 'app' } }
  const part = { toolName: 'mcp__plugin_a__show', resultProviderMetadata: { operon: { mcpAppResult: result } } }
  expect(matchApp(part, [app])?.name).toBe('show')
  expect(appToolResult(part)).toMatchObject(result)
})

describe('matchApp live streaming states', () => {
  it('returns undefined for input-streaming without live', () => {
    const part = { toolName: 'mcp__plugin_a__show', state: 'input-streaming', input: { title: 'Hi' } }
    expect(matchApp(part, [app])).toBeUndefined()
  })

  it('matches input-streaming with live and returns partial input', () => {
    const part = { toolName: 'mcp__plugin_a__show', state: 'input-streaming', input: { title: 'Hi' } }
    expect(matchApp(part, [app], { live: true })).toMatchObject({
      id: app.id,
      name: 'show',
      uri: 'ui://a/view',
      state: 'streaming',
      input: { title: 'Hi' },
    })
  })

  it('matches input-available with live as running', () => {
    const part = { toolName: 'mcp__plugin_a__show', state: 'input-available', input: { title: 'Done' } }
    expect(matchApp(part, [app], { live: true })?.state).toBe('running')
  })

  it('returns undefined for output-error even when live', () => {
    const part = { toolName: 'mcp__plugin_a__show', state: 'output-error', input: { title: 'Err' } }
    expect(matchApp(part, [app], { live: true })).toBeUndefined()
  })

  it('returns done whenever output is present regardless of live', () => {
    const part = { toolName: 'mcp__plugin_a__show', state: 'output-available', input: {}, output: 'ok' }
    expect(matchApp(part, [app])?.state).toBe('done')
    expect(matchApp(part, [app], { live: true })?.state).toBe('done')
  })
})

describe('panelEntry', () => {
  const fullscreenApp: McpAppInfo = {
    ...app,
    entrypoints: [{ type: 'thread', tool: 'editor', uri: 'ui://a/app.html' }],
    displayModes: {
      'ui://a/app.html': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
    },
  }

  it('returns app and thread entry when resource prefers fullscreen and supports it', () => {
    const result = panelEntry([fullscreenApp], { id: fullscreenApp.id, uri: 'ui://a/app.html' })
    expect(result?.app).toBe(fullscreenApp)
    expect(result?.entry.tool).toBe('editor')
  })

  it('returns undefined when preferredDisplayMode is omitted', () => {
    const withoutPref: McpAppInfo = {
      ...fullscreenApp,
      displayModes: { 'ui://a/app.html': { availableDisplayModes: ['inline', 'fullscreen'] } },
    }
    expect(panelEntry([withoutPref], { id: withoutPref.id, uri: 'ui://a/app.html' })).toBeUndefined()
  })

  it('returns undefined when fullscreen is not in availableDisplayModes', () => {
    const inlineOnly: McpAppInfo = {
      ...fullscreenApp,
      displayModes: {
        'ui://a/app.html': { availableDisplayModes: ['inline'], preferredDisplayMode: 'fullscreen' },
      },
    }
    expect(panelEntry([inlineOnly], { id: inlineOnly.id, uri: 'ui://a/app.html' })).toBeUndefined()
  })

  it('returns undefined when the app has no thread entrypoint', () => {
    const noThread: McpAppInfo = {
      ...fullscreenApp,
      entrypoints: [{ type: 'global', tool: 'list', uri: 'ui://a/app.html' }],
    }
    expect(panelEntry([noThread], { id: noThread.id, uri: 'ui://a/app.html' })).toBeUndefined()
  })

  it('returns undefined when uri, app id or apps list is missing', () => {
    expect(panelEntry([fullscreenApp], { id: fullscreenApp.id, uri: 'ui://a/other.html' })).toBeUndefined()
    expect(panelEntry([fullscreenApp], { id: 'plugin-other:x', uri: 'ui://a/app.html' })).toBeUndefined()
    expect(panelEntry(undefined, { id: fullscreenApp.id, uri: 'ui://a/app.html' })).toBeUndefined()
  })
})

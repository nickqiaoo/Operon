import { describe, expect, it } from 'vitest'
import { classifyToolInput, inferFieldLanguage } from './toolInput'
import { formatToolDisplayName, getToolDescription, unwrapToolEnvelope } from './toolName'
import { countAxNodes, parseAccessibilitySnapshot } from './accessibilityTree'

describe('classifyToolInput', () => {
  it('renders a lone multiline string as text, so newlines survive', () => {
    const view = classifyToolInput({ command: 'ls -la\ncd /tmp' })
    expect(view).toEqual({
      kind: 'text',
      field: 'command',
      value: 'ls -la\ncd /tmp',
      language: 'bash',
    })
  })

  it('renders a lone long string as text even without newlines', () => {
    const view = classifyToolInput({ prompt: 'x'.repeat(200) })
    expect(view.kind).toBe('text')
    if (view.kind === 'text') expect(view.language).toBe('markdown')
  })

  it('keeps a lone short string as a key/value row', () => {
    const view = classifyToolInput({ path: '/a/b.ts' })
    expect(view.kind).toBe('fields')
  })

  it('renders flat scalars as fields, covering the common MCP shape', () => {
    const view = classifyToolInput({ owner: 'anthropics', repo: 'claude-code', issue_number: 12 })
    expect(view.kind).toBe('fields')
    if (view.kind !== 'fields') return
    expect(view.fields.map((f) => f.key)).toEqual(['owner', 'repo', 'issue_number'])
    expect(view.fields.every((f) => !f.multiline)).toBe(true)
  })

  it('flags a multiline value inside an otherwise flat object', () => {
    const view = classifyToolInput({ cmd: 'a\nb', description: 'run it' })
    expect(view.kind).toBe('fields')
    if (view.kind !== 'fields') return
    expect(view.fields.find((f) => f.key === 'cmd')?.multiline).toBe(true)
    expect(view.fields.find((f) => f.key === 'description')?.multiline).toBe(false)
  })

  it('preserves non-string scalars', () => {
    const view = classifyToolInput({ dryRun: true, limit: 50, cursor: null })
    expect(view.kind).toBe('fields')
    if (view.kind !== 'fields') return
    expect(view.fields.map((f) => f.value)).toEqual(['true', '50', 'null'])
  })

  it('falls back to JSON for genuinely nested structures', () => {
    expect(classifyToolInput({ filters: { state: 'open' }, ids: [1, 2] }).kind).toBe('json')
  })

  it('reports empty and non-object inputs', () => {
    expect(classifyToolInput({}).kind).toBe('empty')
    expect(classifyToolInput([1, 2]).kind).toBe('json')
    expect(classifyToolInput('raw').kind).toBe('json')
  })
})

describe('getToolDescription', () => {
  it('prefers a well-known field', () => {
    expect(getToolDescription('bash', { command: 'ls -la' })).toBe('ls -la')
  })

  it('summarizes scalar args when no well-known field matches', () => {
    expect(getToolDescription('mcp__github__create_issue', { owner: 'a', repo: 'b', issue_number: 12 })).toBe(
      'owner=a · repo=b',
    )
  })

  it('summarizes non-string scalars, which readString skips', () => {
    expect(getToolDescription('unknown_tool', { issue_number: 12 })).toBe('issue_number=12')
  })

  it('clips long values', () => {
    const summary = getToolDescription('unknown_tool', { note: 'y'.repeat(60) })
    expect(summary?.endsWith('…')).toBe(true)
    expect(summary!.length).toBeLessThan(45)
  })

  it('returns undefined when nothing scalar is available', () => {
    expect(getToolDescription('unknown_tool', { nested: { a: 1 } })).toBeUndefined()
  })
})

describe('inferFieldLanguage', () => {
  it('maps the operon_cua_repl `source` argument to javascript', () => {
    expect(inferFieldLanguage('source')).toBe('javascript')
    expect(inferFieldLanguage('code')).toBe('javascript')
  })

  it('maps shell arguments to bash and everything else to markdown', () => {
    expect(inferFieldLanguage('command')).toBe('bash')
    expect(inferFieldLanguage('description')).toBe('markdown')
  })

  it('tags a multiline field with its language', () => {
    const view = classifyToolInput({ code: 'await app.click(1)\n', title: 'click' })
    expect(view.kind).toBe('fields')
    if (view.kind !== 'fields') return
    expect(view.fields.find((f) => f.key === 'code')?.language).toBe('javascript')
    // Inline fields carry no language — nothing to highlight on one line.
    expect(view.fields.find((f) => f.key === 'description')?.language).toBeUndefined()
  })
})

describe('parseAccessibilitySnapshot', () => {
  const snapshot = [
    "[the 'pid_keyboard' input route is refused for this window]",
    '- [0] AXWindow "QQ" [id=main actions=[raise]]',
    '  - AXStaticText = "Messages"',
    '  - [1] AXOutline (Sidebar)',
    '    - [2] AXRow (selected) [actions=[showdefaultui]]',
    '  - [3] AXButton "first',
    'second" [actions=[press]]',
    '',
  ].join('\n')

  it('keeps the notes above the tree apart from the tree', () => {
    const parsed = parseAccessibilitySnapshot(snapshot)
    expect(parsed?.header).toEqual(["[the 'pid_keyboard' input route is refused for this window]"])
    expect(parsed?.nodeCount).toBe(5)
    expect(parsed?.roots).toHaveLength(1)
  })

  it('nests rows by indentation, with or without an index', () => {
    const window = parseAccessibilitySnapshot(snapshot)!.roots[0]!
    expect(window.children.map((node) => [node.index, node.role])).toEqual([
      [undefined, 'AXStaticText'],
      [1, 'AXOutline'],
      [3, 'AXButton'],
    ])
    expect(window.children[1]!.children[0]).toMatchObject({ index: 2, label: '(selected) [actions=[showdefaultui]]' })
    expect(countAxNodes(window)).toBe(5)
  })

  it('keeps a label with newlines on its row', () => {
    const window = parseAccessibilitySnapshot(snapshot)!.roots[0]!
    expect(window.children[2]!.label).toBe('"first\nsecond" [actions=[press]]')
  })

  it('leaves anything that is not just a tree to plain text', () => {
    expect(parseAccessibilitySnapshot('hello\nworld\nfoo')).toBeUndefined()
    expect(parseAccessibilitySnapshot('just one line')).toBeUndefined()
    expect(parseAccessibilitySnapshot('- one\n- two\n- three')).toBeUndefined()
    expect(parseAccessibilitySnapshot('- [0] AXWindow\n  - [1] AXButton')).toBeUndefined()
    expect(
      parseAccessibilitySnapshot('- [0] AXWindow\n  - [1] AXButton\n  - [2] AXButton\nand then some'),
    ).toBeUndefined()
    // The documentation shown with a first reading.
    expect(parseAccessibilitySnapshot(`${'# cua\ntext\n'.repeat(10)}${snapshot}`)).toBeUndefined()
  })

  it('reads the tree of a web page', () => {
    const page = [
      'Browser tab: 1, Title: "Demo", URL: "https://example.com/".',
      '0 web area Demo, URL: https://example.com/',
      '\t1 container',
      '\t\t2 link Home, URL: /next',
      '\t12 text field (settable) Email, Value: say "hi',
    ].join('\n')
    const parsed = parseAccessibilitySnapshot(page)!
    expect(parsed.header).toEqual(['Browser tab: 1, Title: "Demo", URL: "https://example.com/".'])
    expect(parsed.roots).toEqual([
      {
        index: 0,
        label: 'web area Demo, URL: https://example.com/',
        children: [
          { index: 1, label: 'container', children: [{ index: 2, label: 'link Home, URL: /next', children: [] }] },
          { index: 12, label: 'text field (settable) Email, Value: say "hi', children: [] },
        ],
      },
    ])
    expect(parseAccessibilitySnapshot(`${page}\nThe focused element is 2 link Home`)!.header).toEqual([
      'Browser tab: 1, Title: "Demo", URL: "https://example.com/".',
      'The focused element is 2 link Home',
    ])
    // Other output after it, and a reading of what changed.
    expect(parseAccessibilitySnapshot(`${page}\nand then some`)).toBeUndefined()
    expect(
      parseAccessibilitySnapshot('Browser tab: 1.\nChanges since the previous state: …\n~\t3 text 5\n+\t4 text 6'),
    ).toBeUndefined()
  })

  it('shows a reading of what changed as the text it is', () => {
    expect(
      parseAccessibilitySnapshot('Changes since the previous state: …\n~ AXStaticText = "5"\n+ [2] AXButton'),
    ).toBeUndefined()
  })
})

describe('formatToolDisplayName', () => {
  it('splits MCP names into server and tool', () => {
    expect(formatToolDisplayName('mcp__github__create_issue')).toBe('github · create_issue')
    expect(formatToolDisplayName('mcp__claude-in-chrome__navigate')).toBe('claude-in-chrome · navigate')
  })

  it('names the server once when the tool repeats it', () => {
    expect(formatToolDisplayName('mcp__external_agent__external_agent_status')).toBe('external_agent · status')
    expect(formatToolDisplayName('external_agent_external_agent_list_targets')).toBe('external_agent · list_targets')
    expect(formatToolDisplayName('mcp__external_agent__workspace_create')).toBe('external_agent · workspace_create')
    expect(formatToolDisplayName('mcp__memory__memory')).toBe('memory · memory')
  })

  it('leaves ordinary names alone', () => {
    expect(formatToolDisplayName('external_agent_status')).toBe('external_agent_status')
    expect(formatToolDisplayName('read_file')).toBe('read_file')
    expect(formatToolDisplayName('tool-Bash')).toBe('Bash')
    expect(formatToolDisplayName('Bash')).toBe('Bash')
  })
})

// Regression: grok (over ACP) routes every call through a generic `use_tool`
// envelope and relays MCP results as `{ output, raw }`. Both shapes previously
// rendered as raw JSON — the exact payloads below are from a real session.
describe('codex MCP call envelope', () => {
  // The exact shape Codex's tool tracker reports for `mcptoolcall` items.
  const envelope = {
    server: 'external_agent',
    tool: 'external_agent_list',
    arguments: { status: 'running' },
    status: 'completed',
  }

  it('describes the call by its arguments, not by repeating server and tool', () => {
    const { toolName, input } = unwrapToolEnvelope('mcp__external_agent__external_agent_list', envelope)
    expect(toolName).toBe('mcp__external_agent__external_agent_list')
    expect(input).toEqual({ status: 'running' })
    expect(formatToolDisplayName(toolName)).toBe('external_agent · list')
    expect(getToolDescription(toolName, input)).toBe('status=running')
  })

  it('shows no summary for a call without arguments and parses string arguments', () => {
    const empty = unwrapToolEnvelope('mcp__external_agent__external_agent_list', { ...envelope, arguments: null })
    expect(empty.input).toEqual({})
    expect(getToolDescription(empty.toolName, empty.input)).toBeUndefined()
    const parsed = unwrapToolEnvelope('tool_call', { ...envelope, arguments: '{"id":"t1"}' })
    expect(parsed).toEqual({ toolName: 'mcp__external_agent__external_agent_list', input: { id: 't1' } })
  })

  it('leaves tools that merely take a server argument alone', () => {
    const input = { server: 'db', tool: 'psql' }
    expect(unwrapToolEnvelope('Bash', input)).toEqual({ toolName: 'Bash', input })
  })
})

describe('grok use_tool envelope', () => {
  it('unwraps the envelope to the real tool and its arguments', () => {
    const { toolName, input } = unwrapToolEnvelope('use_tool', {
      tool_name: 'operon_cua_repl__js',
      tool_input: { code: 'await app.click(45)', title: 'Open chat' },
    })
    expect(toolName).toBe('operon_cua_repl__js')
    expect(input).toEqual({
      code: 'await app.click(45)',
      title: 'Open chat',
    })
  })

  it('classifies the unwrapped arguments instead of a nested blob', () => {
    const envelope = { tool_name: 'operon_cua_repl__js', tool_input: { code: 'a\nb', title: 'x' } }
    // Before unwrapping, tool_input is a nested object -> the JSON tier.
    expect(classifyToolInput(envelope).kind).toBe('json')
    const { input } = unwrapToolEnvelope('use_tool', envelope)
    const view = classifyToolInput(input)
    expect(view.kind).toBe('fields')
    if (view.kind !== 'fields') return
    expect(view.fields.find((f) => f.key === 'code')?.language).toBe('javascript')
  })

  it('leaves ordinary tool calls untouched', () => {
    const input = { command: 'ls -la' }
    expect(unwrapToolEnvelope('Bash', input)).toEqual({ toolName: 'Bash', input })
    // A partial envelope is not an envelope.
    expect(unwrapToolEnvelope('use_tool', { tool_name: 'x' }).toolName).toBe('use_tool')
  })
})

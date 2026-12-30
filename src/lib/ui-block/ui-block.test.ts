import { describe, expect, it } from 'vitest'
import { validateUi } from './catalog'
import { UI_MAX_NODES, parseUi } from './parse'

const validated = (source: string) => validateUi(parseUi(source).nodes)

describe('parseUi', () => {
  it('keeps complete tags and waits on an unfinished one', () => {
    const result = parseUi('<metric label="A" value="1"/>\n<metric label="B" val')
    expect(result.pending).toBe(true)
    expect(result.nodes.map((node) => node.props.label)).toEqual(['A'])
  })

  it('never throws and never reorders on any prefix', () => {
    const source =
      '<col><bar-chart title="a>b" max={10}>\n<bar label=\'x\' value="1"/>\n</bar-chart>\n<box><title>T &lt; 2</title></box></col>'
    let previous = 0
    for (let end = 0; end <= source.length; end++) {
      const { nodes } = parseUi(source.slice(0, end))
      const count = JSON.stringify(nodes).match(/"key"/g)?.length ?? 0
      expect(count).toBeGreaterThanOrEqual(previous)
      previous = count
    }
    expect(parseUi(source).nodes[0].children[1].children[0].children[0].props.text).toBe('T < 2')
  })

  it('shows the children of an element that is still open', () => {
    const { nodes } = parseUi('<bar-chart max="9">\n<bar label="a" value="1"/>\n')
    expect(nodes[0].children).toHaveLength(1)
  })

  it('reads text between tags, collapsing whitespace, and shows it while it grows', () => {
    const { nodes } = parseUi('<title>\n  Node   A\n</title>\n<text>Ali')
    expect(nodes.map((node) => node.children.map((child) => child.props.text))).toEqual([['Node A'], ['Ali']])
    expect(nodes[1].children[0].key).toBe('1.0')
    // The same text node keeps its key once more text and the closing tag arrive.
    expect(parseUi('<title>Node A</title>\n<text>Alive</text>').nodes[1].children[0].key).toBe('1.0')
  })

  it('treats a < that opens no tag as text', () => {
    const { nodes } = parseUi('<text>1 < 2</text>')
    expect(nodes[0].children.map((child) => child.props.text)).toEqual(['1 < 2'])
  })

  it('cuts text short at a partial tag, keeping what came before', () => {
    const result = parseUi('<text>Alive</te')
    expect(result.pending).toBe(true)
    expect(result.nodes[0].children[0].props.text).toBe('Alive')
  })

  it('stops at the node limit', () => {
    const { nodes } = parseUi('<metric/>'.repeat(UI_MAX_NODES + 50))
    expect(nodes).toHaveLength(UI_MAX_NODES)
  })
})

describe('validateUi', () => {
  it('drops unknown tags and props but keeps the rest', () => {
    const { elements, diagnostics } = validated(
      '<script src="x"/><metric label="A" value="1" style="position:fixed" onclick="x"/>',
    )
    expect(elements).toHaveLength(1)
    expect(elements[0].props).toEqual({ label: 'A', value: '1' })
    expect(diagnostics.map((item) => item.code)).toEqual(['unknown_component', 'unknown_prop', 'unknown_prop'])
  })

  it('does not resolve object builtins as components or props', () => {
    const { elements, diagnostics } = validated('<constructor/><metric label="A" value="1" toString="x"/>')
    expect(elements).toHaveLength(1)
    expect(diagnostics.map((item) => item.code)).toEqual(['unknown_component', 'unknown_prop'])
  })

  it('drops the old flow and stages blocks', () => {
    const { elements, diagnostics } = validated(
      '<flow><node id="a" label="A"/></flow><stages><stage title="B"/></stages>',
    )
    expect(elements).toHaveLength(0)
    expect(diagnostics.map((item) => [item.code, item.name])).toEqual([
      ['unknown_component', 'flow'],
      ['unknown_component', 'stages'],
    ])
  })

  it('enforces where a component may sit', () => {
    const { elements, diagnostics } = validated(
      '<bar label="a" value="1"/><title><box/>Hi</title><text><badge>x</badge>y</text>',
    )
    expect(elements.map((element) => element.type)).toEqual(['title', 'text'])
    expect(diagnostics.map((item) => [item.code, item.name])).toEqual([
      ['wrong_parent', 'bar'],
      ['wrong_parent', 'box'],
      ['wrong_parent', 'badge'],
    ])
  })

  it('drops an invalid optional value and a node missing a required one', () => {
    const { elements, diagnostics } = validated(
      '<bar-chart max="tall"><bar label="a" value="-1"/><bar label="b" value="2"/></bar-chart>',
    )
    expect(elements[0].props).toEqual({})
    expect(elements[0].children).toHaveLength(1)
    expect(diagnostics.map((item) => item.code)).toEqual(['invalid_value', 'invalid_value', 'missing_prop'])
  })
})

describe('building blocks', () => {
  it('reads spacing steps, flags, tones and statuses', () => {
    const { elements, diagnostics } = validated(
      '<box id="a" padding="4" gap="2" border tone="blue" status="error" align="center"><title size="md">A</title></box>',
    )
    expect(diagnostics).toEqual([])
    expect(elements[0].props).toEqual({
      id: 'a',
      padding: 4,
      gap: 2,
      border: true,
      tone: 'blue',
      status: 'error',
      align: 'center',
    })
  })

  it('refuses a length, a color or a status it does not know', () => {
    const { elements, diagnostics } = validated(
      '<box padding="12px" tone="#f00" status="dead"><text size="xl">A</text></box>',
    )
    expect(elements[0].props).toEqual({})
    expect(elements[0].children[0].props).toEqual({})
    expect(diagnostics.map((item) => item.name)).toEqual(['padding', 'tone', 'status', 'size'])
  })

  it('lets an icon sit in a title but not in text', () => {
    const { elements, diagnostics } = validated(
      '<title><icon name="server"/>API</title><text><icon name="server"/>API</text>',
    )
    expect(elements[0].children.map((child) => child.type)).toEqual(['icon', '#text'])
    expect(elements[1].children.map((child) => child.type)).toEqual(['#text'])
    expect(diagnostics.map((item) => item.code)).toEqual(['wrong_parent'])
  })

  it('keeps bare text in a layout and requires both ends of a link', () => {
    const { elements, diagnostics } = validated(
      '<box>Node A</box><link from="a"/><link from="a" to="b" dir="sideways"/>',
    )
    expect(elements[0].children[0].props).toEqual({ text: 'Node A' })
    expect(elements).toHaveLength(2)
    expect(diagnostics.map((item) => [item.code, item.name])).toEqual([
      ['missing_prop', 'to'],
      ['invalid_value', 'dir'],
    ])
  })

  it('allows a negative point but only known step statuses', () => {
    const { elements, diagnostics } = validated(
      '<line-chart><point label="a" value="-3"/></line-chart><timeline><step title="b" status="stuck"/></timeline>',
    )
    expect(elements[0].children[0].props).toEqual({ label: 'a', value: -3 })
    expect(elements[1].children[0].props).toEqual({ title: 'b' })
    expect(diagnostics.map((item) => item.name)).toEqual(['status'])
  })
})

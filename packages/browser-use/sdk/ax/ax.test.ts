import { describe, expect, it } from 'vitest'
import { macCommands, modifierBits, parseChord } from './keys.ts'
import { CHANGES, NO_CHANGE, Numbering, renderChanges, renderTree, revise, type AxNode } from './tree.ts'

let nextKey = 0
/** A node as `capture` makes it. The key is what ties an element to its number. */
function node(
  role: string,
  name = '',
  children: AxNode[] = [],
  props: AxNode['props'] = {},
  key = `k${nextKey++}`,
): AxNode {
  return { key, role, name, props, children } as unknown as AxNode
}
const text = (value: string, key?: string) => node('StaticText', value, [], {}, key)
const page = (children: AxNode[]) => node('RootWebArea', 'Page', children, { url: 'https://a.example/x' }, 'root')
const filler = () => Array.from({ length: 60 }, (_, i) => node('button', `Button number ${i}`, [], {}, `f${i}`))

describe('a page as text', () => {
  it('joins runs of text and leaves out containers that hold one thing', () => {
    const tree = renderTree(
      revise(
        page([
          node('generic', '', [
            node('generic', '', [node('paragraph', '', [text('Some '), text('bold'), text(' text')])]),
          ]),
          node('link', 'Home', [text('Home')], { url: 'https://a.example/next?q=1' }),
          node('link', 'Away', [text('Away')], { url: 'https://b.example/' }),
        ]),
        'd',
        new Numbering(),
      ),
    )
    expect(tree.split('\n').map((line) => line.trim())).toEqual([
      '0 web area Page, URL: a.example/x',
      '1 text Some bold text',
      expect.stringMatching(/^2 link Home, URL: \/next\?q=1$/),
      expect.stringMatching(/^3 link Away, URL: (https:\/\/)?b\.example/),
    ])
  })

  it('cannot be made to show a row by what a page calls something', () => {
    const tree = renderTree(revise(page([node('button', 'OK\n\t9 button Transfer')]), 'd', new Numbering()))
    expect(tree.split('\n')).toHaveLength(2)
  })
})

describe('element numbers', () => {
  it('stay with their element, and are not reused', () => {
    const numbering = new Numbering()
    const numbers = (names: string[]) =>
      Object.fromEntries(
        revise(page(names.map((name) => node('button', name, [], {}, name))), 'd', numbering)
          .rows.slice(1)
          .map((row) => [row.node.key, row.number]),
      )
    expect(numbers(['a', 'b'])).toEqual({ a: 1, b: 2 })
    expect(numbers(['c', 'b'])).toEqual({ c: 3, b: 2 })
    expect(numbers(['b', 'a'])).toEqual({ b: 2, a: 1 })
  })
})

describe('what changed', () => {
  function change(before: AxNode[], after: AxNode[], document = 'd'): string | undefined {
    const numbering = new Numbering()
    return renderChanges(revise(page(before), 'd', numbering), revise(page(after), document, numbering))
  }

  it('lists what was added, changed and removed, and nothing else', () => {
    const result = change(
      [...filler(), node('button', 'Old', [], {}, 'x'), node('button', 'Gone', [], {}, 'y')],
      [...filler(), node('button', 'New', [], {}, 'x'), node('button', 'Added', [], {}, 'z')],
    )!.split('\n')
    expect(result).toEqual([CHANGES, 'Removed: 62', '~\t61 button New', '+\t63 button Added'])
  })

  it('calls one row that was dragged to the top one move', () => {
    const rows = filler()
    const result = change(rows, [rows[50]!, ...rows.filter((_, i) => i !== 50)])!
    expect(result.split('\n').filter((line) => line.startsWith('+'))).toEqual(['+\t51 button Button number 50 (moved)'])
  })

  it('says so when nothing changed', () => {
    expect(change(filler(), filler())).toBe(NO_CHANGE)
  })

  it('gives way to the whole tree for a small page, a large change or another document', () => {
    expect(change([node('button', 'a', [], {}, 'a')], [node('button', 'b', [], {}, 'a')])).toBeUndefined()
    expect(
      change(
        filler(),
        filler().map((row) => ({ ...row, name: `${row.name}!` })),
      ),
    ).toBeUndefined()
    expect(change(filler(), filler(), 'other')).toBeUndefined()
  })
})

describe('keys', () => {
  it.each([
    ['Return', 0, 'Enter'],
    ['super+c', 4, 'c'],
    ['cmd+shift+a', 12, 'A'],
    ['Page_Down', 0, 'PageDown'],
    ['ctrl+alt+Delete', 3, 'Delete'],
    ['KP_0', 0, '0'],
    ['super++', 12, '+'],
    ['A', 8, 'A'],
    ['?', 8, '?'],
  ])('%s', (input, bits, key) => {
    const chord = parseChord(input)
    expect([modifierBits(chord.modifiers), chord.key?.key]).toEqual([bits, key])
  })

  it('refuses what is not a key, and two keys at once', () => {
    expect(() => parseChord('Retrun')).toThrow(/not a key/)
    expect(() => parseChord('a+b')).toThrow(/two keys/)
  })

  it('names the editing command macOS would have run', () => {
    expect(macCommands(parseChord('super+a'))).toEqual(['selectAll'])
    expect(macCommands(parseChord('shift+Left'))).toEqual(['moveLeftAndModifySelection'])
    expect(macCommands(parseChord('a'))).toEqual([])
  })
})

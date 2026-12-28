import { describe, expect, test } from 'vitest'
import { markdownLineTarget } from './markdown-line-target'

const lines = (...text: string[]) => text.join('\n')

describe('markdownLineTarget', () => {
  const source = lines(
    'Intro', //            1
    '',
    '# One', //            3
    '',
    'First', //            5
    'still first',
    '',
    '- a', //              8
    '- b',
    '  - nested', //      10
    '',
    '## Two', //          12
    '',
    '| h | i |', //       14
    '| - | - |',
    '| 1 | 2 |', //       16
    '',
    '```ts', //           18
    'const a = 1',
    'const b = 2',
    '```', //             21
    '',
    'Last', //            23
  )

  test.each([
    [1, { section: 0, kind: 'paragraph', index: 0, ratio: 0 }],
    [3, { section: 1, kind: 'heading', index: 0, ratio: 0 }],
    [6, { section: 1, kind: 'paragraph', index: 0, ratio: 0.5 }],
    [8, { section: 1, kind: 'item', index: 0, ratio: 0 }],
    [10, { section: 1, kind: 'item', index: 2, ratio: 0 }],
    [12, { section: 2, kind: 'heading', index: 0, ratio: 0 }],
    [16, { section: 2, kind: 'row', index: 1, ratio: 0 }],
    [20, { section: 2, kind: 'embed', index: 0, ratio: 0.5 }],
    [23, { section: 2, kind: 'paragraph', index: 0, ratio: 0 }],
  ])('finds the block holding line %i', (line, target) => {
    expect(markdownLineTarget(source, line)).toEqual(target)
  })

  test('falls back to the block above a blank line or past the end', () => {
    expect(markdownLineTarget(source, 11)).toMatchObject({ section: 1, kind: 'item', index: 2 })
    expect(markdownLineTarget(source, 999)).toMatchObject({ section: 2, kind: 'paragraph', index: 0, ratio: 0 })
    expect(markdownLineTarget('', 1)).toBeNull()
  })

  test('treats HTML and the Markdown it wraps as one block', () => {
    const html = lines('# A', '', '<details>', '', '## Inside', '', '</details>', '', 'After')
    expect(markdownLineTarget(html, 5)).toMatchObject({ section: 1, kind: 'embed', index: 0 })
    expect(markdownLineTarget(html, 9)).toMatchObject({ section: 1, kind: 'paragraph', index: 0 })
  })

  test('ignores footnote definitions, which render at the end', () => {
    const notes = lines('One[^1]', '', '[^1]: Note', '', 'Two')
    expect(markdownLineTarget(notes, 5)).toMatchObject({ section: 0, kind: 'paragraph', index: 1 })
  })
})

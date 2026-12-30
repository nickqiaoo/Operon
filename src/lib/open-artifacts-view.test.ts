import { createIntl } from 'react-intl'
import { expect, it } from 'vitest'
import type { OpenArtifactsView } from '@shared/open-artifacts'
import { describeContextBlock } from './context-blocks'
import { describeArtifactView } from './open-artifacts-view'

const intl = createIntl({ locale: 'en' })
const view = (
  type: string,
  context: Record<string, unknown>,
  more: Partial<OpenArtifactsView> = {},
): OpenArtifactsView => ({
  url: 'open-artifacts://artifact/art_1',
  title: 'From bug report to review',
  type,
  root: '/work/deck',
  context,
  ...more,
})
const slide = {
  mode: 'edit',
  slideId: 'cover',
  slideIndex: 1,
  slideCount: 3,
  slideTitle: 'Where’s the fix?',
  selected: [] as string[],
  edits: 0,
}

it('names the slide on screen until something on it is selected', () => {
  const idle = describeArtifactView(view('slides', slide), intl)
  expect(idle.label).toBe('From bug report to review · Slide 1 of 3')
  expect(idle.text).toContain('Slide on screen: 1 of 3, "Where’s the fix?" (id cover)')
  expect(idle.text).toContain('Folder: /work/deck')
  expect(idle.text).not.toContain('Selected')

  const picked = describeArtifactView(
    view('slides', {
      ...slide,
      selected: ['e0/1'],
      selection: [{ id: 'e0/1', kind: 'text', label: 'Where’s the fix?' }],
    }),
    intl,
  )
  expect(picked.label).toBe('Slide 1 · “Where’s the fix?”')
  expect(picked.text).toContain('- text "Where’s the fix?" (id e0/1)')

  const several = describeArtifactView(
    view('slides', { ...slide, selectedSlides: ['a', 'b'], selectedCount: 24 }),
    intl,
  )
  expect(several.label).toBe('Slide 1 · 24 items selected')
  expect(several.text).toContain('Selected (2 of 24):')
})

it('quotes a document’s words, and tells a selection from the cursor', () => {
  const context = { tab: 't1', rev: 9, selected: ['b1'], dirty: false }
  const cursor = describeArtifactView(view('docs', context, { title: 'Notes', excerpt: 'Hello world' }), intl)
  expect(cursor.label).toBe('Notes · “Hello world”')
  expect(cursor.text).toContain('The cursor is in this text:\n> Hello world')
  expect(cursor.text).not.toContain('Selected text')

  const range = describeArtifactView(view('docs', { ...context, range: 'b1:0-5' }, { excerpt: 'Hello' }), intl)
  expect(range.text).toContain('Selected text:\n> Hello\n(tab t1, block b1)')
})

it('does not change while the person only saves, scrolls or edits elsewhere', () => {
  const board = { viewport: { x: 0 }, claim: 'a', edits: 1, dirty: true, selected: ['n1'], page: 'p1' }
  const before = describeArtifactView(view('whiteboard', board), intl)
  expect(
    describeArtifactView(
      view('whiteboard', { ...board, viewport: { x: 9 }, claim: 'b', edits: 2, dirty: false }),
      intl,
    ),
  ).toEqual(before)
  expect(before.label).toBe('From bug report to review · 1 item selected')
  expect(before.text).toContain('Page state: {"page":"p1"}')
})

it('shows in the sent message as the thing that was selected', () => {
  const { label, text } = describeArtifactView(view('slides', slide), intl)
  const block = describeContextBlock({ filename: `App · Open Artifacts · ${label}`, content: text })
  expect(block).toMatchObject({
    kind: 'app-mention',
    mention: { name: label, app: 'Open Artifacts', uri: 'open-artifacts://artifact/art_1' },
  })
})

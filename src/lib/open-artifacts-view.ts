import type { IntlShape } from 'react-intl'
import { record } from '@shared/mcp-apps'
import type { OpenArtifactsView } from '@shared/open-artifacts'

/** What an artifact page has selected, in words: a short label for the person, the full text for the model. */
export interface ViewSummary {
  label: string
  text: string
}

interface SelectedItem {
  id?: string
  kind?: string
  label?: string
}

const LABEL_CHARS = 60
/** Changes while nothing the person points at does, or only matters to the page itself. */
const PAGE_ONLY = new Set([
  'dirty',
  'edits',
  'rev',
  'viewer',
  'viewport',
  'claim',
  'mode',
  'codeFrames',
  'embeds',
  'readOnly',
  'selected',
  'selection',
])

const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
const clip = (value: string, max = LABEL_CHARS) => {
  const line = value.replace(/\s+/g, ' ').trim()
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line
}

/** Pages list the selected ids, and describe the newest few of them in `selection`. */
function selectedItems(context: Record<string, unknown>): { items: SelectedItem[]; count: number } {
  const described = new Map<string, SelectedItem>()
  const items: SelectedItem[] = []
  for (const entry of Array.isArray(context.selection) ? context.selection : []) {
    const item = record(entry)
    const id = string(item?.id)
    if (item && id) described.set(id, { id, kind: string(item.kind), label: string(item.label) })
  }
  for (const entry of Array.isArray(context.selected) ? context.selected : []) {
    const item = record(entry)
    if (typeof entry === 'string') items.push(described.get(entry) ?? { id: entry })
    else if (item) items.push({ id: string(item.id), kind: string(item.kind), label: string(item.label) })
  }
  const named = items.length
    ? items
    : [...strings(context.selectedSlides), ...strings(context.selectedArtboards)].map((id) => ({ id, label: id }))
  const count = typeof context.selectedCount === 'number' ? Math.max(context.selectedCount, named.length) : named.length
  return { items: named, count }
}

export function describeArtifactView(view: OpenArtifactsView, intl: IntlShape): ViewSummary {
  const { context, title, type, url } = view
  const { items, count } = selectedItems(context)
  const slide = typeof context.slideIndex === 'number' && context.slideIndex > 0 ? context.slideIndex : undefined
  const slides = typeof context.slideCount === 'number' ? context.slideCount : undefined
  const cursorOnly = view.excerpt != null && context.range == null

  const quoted = view.excerpt ?? (count === 1 ? items[0]?.label : undefined)
  const selection = quoted
    ? intl.formatMessage({ id: 'openArtifacts.selected.text', defaultMessage: '“{text}”' }, { text: clip(quoted) })
    : count > 0
      ? intl.formatMessage(
          {
            id: 'openArtifacts.selected.count',
            defaultMessage: '{count, plural, one {# item selected} other {# items selected}}',
          },
          { count },
        )
      : undefined
  const place =
    slide === undefined
      ? undefined
      : selection
        ? intl.formatMessage({ id: 'openArtifacts.slide', defaultMessage: 'Slide {index}' }, { index: slide })
        : intl.formatMessage(
            { id: 'openArtifacts.slideOf', defaultMessage: 'Slide {index} of {count}' },
            { index: slide, count: slides ?? slide },
          )
  const label = [selection && place ? undefined : clip(title), place, selection].filter(Boolean).join(' · ')

  const lines = [
    // `describeContextBlock` reads this line back to show the artifact in the sent message.
    `Currently viewing Open Artifact "${title}" (${type}, ${url}). Use Artifact, ArtifactData, or ArtifactComments with this url when the user asks about it.`,
  ]
  if (view.root) lines.push(`Folder: ${view.root}`)
  if (slide !== undefined) {
    const name = string(context.slideTitle)
    const id = string(context.slideId)
    lines.push(
      `Slide on screen: ${slide}${slides ? ` of ${slides}` : ''}${name ? `, "${name}"` : ''}${id ? ` (id ${id})` : ''}`,
    )
  }
  if (view.excerpt) {
    lines.push(
      cursorOnly ? 'The cursor is in this text:' : 'Selected text:',
      ...view.excerpt.split('\n').map((line) => `> ${line}`),
    )
    const blocks = strings(context.selected)
    if (blocks.length) lines.push(`(tab ${String(context.tab)}, block ${blocks.join(', ')})`)
  } else if (count > 0) {
    lines.push(count > items.length ? `Selected (${items.length} of ${count}):` : 'Selected:')
    for (const item of items) {
      const words = [item.kind, item.label && item.label !== item.id ? `"${item.label}"` : undefined]
        .filter(Boolean)
        .join(' ')
      lines.push(`- ${words ? `${words} (id ${item.id})` : item.id}`)
    }
  }
  if (slide === undefined && !view.excerpt) {
    const rest = Object.entries(context).filter(([key, value]) => {
      if (PAGE_ONLY.has(key) || value == null || value === false || value === '') return false
      return !Array.isArray(value) || value.length > 0
    })
    if (rest.length) lines.push(`Page state: ${JSON.stringify(Object.fromEntries(rest)).slice(0, 1500)}`)
  }
  if (count > 0 && !cursorOnly) lines.push('When the user says "this" or "here", they most likely mean the selection.')
  return { label, text: lines.join('\n') }
}

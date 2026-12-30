import { z } from 'zod'
import { UI_TEXT_NODE, type UiSourceNode } from './parse'

/**
 * What a ```ui block may contain. Anything else is dropped and the rest still
 * renders: the model's output is data, and these rules are all that stands
 * between it and the page, so a prop here must never carry raw CSS or a URL.
 */

const text = z.string().trim().min(1).max(200)
const nonNegative = z.string().trim().min(1).transform(Number).pipe(z.number().finite().nonnegative())
const positive = z.string().trim().min(1).transform(Number).pipe(z.number().finite().positive())
const longText = z.string().trim().min(1).max(400)
const finite = z.string().trim().min(1).transform(Number).pipe(z.number().finite())
const columns = z.enum(['1', '2', '3', '4']).transform(Number).optional()
const flag = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')
  .optional()
const onChange = z.string().regex(/^\d+(?:\.\d+)*:onChange$/)
const onClick = z.string().regex(/^\d+(?:\.\d+)*:onClick$/)

/**
 * Spacing steps on the 4px grid: 0, 4, 8, 12, 16, 24, 32px. ui-block.tsx maps
 * each to a Tailwind class, so the model picks a step, never a length.
 */
export const UI_SPACES = ['0', '1', '2', '3', '4', '5', '6'] as const
const space = z.enum(UI_SPACES).transform(Number).optional()

/** Cross-axis alignment of a building block's children, and their text. */
export const UI_ALIGNS = ['start', 'center', 'end'] as const
export type UiAlign = (typeof UI_ALIGNS)[number]
const align = z.enum(UI_ALIGNS).optional()

/**
 * Named colors a part may take. ui-block.tsx maps each to theme tokens (chart-*,
 * brand, muted), so a block follows light/dark and the ported themes, and the
 * model still cannot write a color of its own. A tone is a category (every
 * server one tone); what state something is in is a `status`.
 */
export const UI_TONES = ['blue', 'green', 'amber', 'orange', 'pink', 'purple', 'gray'] as const
export type UiTone = (typeof UI_TONES)[number]
const tone = z.enum(UI_TONES).optional()

/** States, mapped to the status-* tokens tuned for text, tint and thin borders. */
export const UI_STATUSES = ['ok', 'warn', 'error', 'info'] as const
export type UiStatus = (typeof UI_STATUSES)[number]
const status = z.enum(UI_STATUSES).optional()

/** The icons a block may name. ui-block.tsx maps each to its glyph. */
export const UI_ICONS = [
  'alert',
  'bell',
  'box',
  'check',
  'clock',
  'cloud',
  'code',
  'cpu',
  'database',
  'file',
  'folder',
  'git',
  'globe',
  'key',
  'layers',
  'layout',
  'lock',
  'mail',
  'message',
  'network',
  'package',
  'play',
  'refresh',
  'search',
  'server',
  'settings',
  'shield',
  'smartphone',
  'terminal',
  'user',
  'users',
  'workflow',
  'x',
  'zap',
] as const
export type UiIconName = (typeof UI_ICONS)[number]

const TEXT = UI_TEXT_NODE

/**
 * Building blocks and data blocks: what a layout may hold. Bare text is kept
 * too (it reads as a `text`), so `<box>Node A</box>` still says something.
 */
const BLOCKS = [
  TEXT,
  'col',
  'row',
  'box',
  'title',
  'text',
  'badge',
  'icon',
  'divider',
  'link',
  'metric',
  'bar-chart',
  'line-chart',
  'timeline',
  'compare',
  'slider',
  'checkbox',
  'button',
] as const

const CATALOG = {
  [TEXT]: { props: { text: z.string() }, children: [] },
  col: { props: { gap: space, align }, children: BLOCKS },
  row: { props: { columns, gap: space, align, fit: flag }, children: BLOCKS },
  box: {
    props: { id: text.optional(), padding: space, gap: space, border: flag, tone, status, align },
    children: BLOCKS,
  },
  title: { props: { size: z.enum(['sm', 'md', 'lg']).optional(), tone, status }, children: [TEXT, 'icon'] },
  text: {
    props: {
      size: z.enum(['sm', 'md']).optional(),
      weight: z.enum(['normal', 'medium']).optional(),
      muted: flag,
      mono: flag,
      tone,
      status,
    },
    children: [TEXT],
  },
  badge: { props: { tone, status }, children: [TEXT] },
  icon: { props: { name: z.enum(UI_ICONS), tone, status }, children: [] },
  divider: { props: {}, children: [] },
  slider: {
    props: {
      label: text,
      min: finite,
      max: finite,
      step: positive.optional(),
      value: finite,
      onChange,
      disabled: flag,
    },
    children: [],
  },
  checkbox: {
    props: { label: text, checked: flag.unwrap(), onChange, disabled: flag },
    children: [],
  },
  button: { props: { onClick, disabled: flag }, children: [TEXT] },
  link: {
    props: {
      from: text,
      to: text,
      label: text.optional(),
      tone,
      dashed: flag,
      dir: z.enum(['forward', 'back', 'both', 'none']).optional(),
    },
    children: [],
  },
  compare: { props: { title: text.optional(), columns }, children: ['option'] },
  option: {
    props: { title: text, summary: longText.optional(), badge: z.string().trim().min(1).max(24).optional() },
    children: ['pro', 'con'],
  },
  pro: { props: { text: longText }, children: [] },
  con: { props: { text: longText }, children: [] },
  timeline: { props: { title: text.optional() }, children: ['step'] },
  step: {
    props: {
      title: text,
      desc: longText.optional(),
      time: z.string().trim().min(1).max(40).optional(),
      status: z.enum(['done', 'active', 'pending', 'failed']).optional(),
    },
    children: [],
  },
  'line-chart': {
    props: {
      title: text.optional(),
      min: finite.optional(),
      max: finite.optional(),
      points: z.string().trim().min(1).transform(Number).pipe(z.number().int().min(2).max(60)).optional(),
      unit: z.string().trim().max(12).optional(),
      tone,
    },
    children: ['point'],
  },
  point: { props: { label: text, value: finite }, children: [] },
  metric: { props: { label: text, value: text, hint: text.optional(), tone }, children: [] },
  'bar-chart': {
    props: { title: text.optional(), max: positive.optional(), unit: z.string().trim().max(12).optional(), tone },
    children: ['bar'],
  },
  bar: { props: { label: text, value: nonNegative, tone }, children: [] },
} satisfies Record<string, { props: z.ZodRawShape; children: readonly string[] }>

type Catalog = typeof CATALOG
export type UiElementType = keyof Catalog

export type UiElement = {
  [K in UiElementType]: {
    key: string
    type: K
    props: z.output<z.ZodObject<Catalog[K]['props']>>
    children: UiElement[]
  }
}[UiElementType]

export type UiDiagnosticCode = 'unknown_component' | 'wrong_parent' | 'unknown_prop' | 'invalid_value' | 'missing_prop'

export interface UiDiagnostic {
  code: UiDiagnosticCode
  key: string
  name: string
}

export interface UiValidation {
  elements: UiElement[]
  diagnostics: UiDiagnostic[]
}

function validateChildren(nodes: UiSourceNode[], allowed: readonly string[], diagnostics: UiDiagnostic[]): UiElement[] {
  const elements: UiElement[] = []
  for (const node of nodes) {
    // hasOwn: a tag named `constructor` must not resolve to Object.prototype's.
    if (!Object.hasOwn(CATALOG, node.type)) {
      diagnostics.push({ code: 'unknown_component', key: node.key, name: node.type })
      continue
    }
    if (!allowed.includes(node.type)) {
      diagnostics.push({ code: 'wrong_parent', key: node.key, name: node.type })
      continue
    }

    const definition = CATALOG[node.type as UiElementType]
    const shape: Record<string, z.ZodType> = definition.props
    const props: Record<string, unknown> = {}
    for (const [name, raw] of Object.entries(node.props)) {
      if (!Object.hasOwn(shape, name)) {
        diagnostics.push({ code: 'unknown_prop', key: node.key, name })
        continue
      }
      const parsed = shape[name].safeParse(raw)
      if (parsed.success) props[name] = parsed.data
      else diagnostics.push({ code: 'invalid_value', key: node.key, name })
    }

    const missing = Object.keys(shape).filter((name) => !(name in props) && !shape[name].safeParse(undefined).success)
    if (missing.length > 0) {
      for (const name of missing) diagnostics.push({ code: 'missing_prop', key: node.key, name })
      continue
    }
    if (node.type === 'slider') {
      const { min, max, value } = props as { min: number; max: number; value: number }
      if (min >= max || value < min || value > max) {
        diagnostics.push({ code: 'invalid_value', key: node.key, name: 'value' })
        continue
      }
    }

    elements.push({
      key: node.key,
      type: node.type,
      props,
      children: validateChildren(node.children, definition.children, diagnostics),
    } as UiElement)
  }
  return elements
}

export function validateUi(nodes: UiSourceNode[]): UiValidation {
  const diagnostics: UiDiagnostic[] = []
  return { elements: validateChildren(nodes, BLOCKS, diagnostics), diagnostics }
}

/** Reader-facing numbers: a chart's value labels. */
export const formatUiNumber = (value: number) => String(Number(value.toFixed(2)))

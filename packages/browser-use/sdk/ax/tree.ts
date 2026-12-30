/**
 * The accessibility tree of a page as the model reads it.
 *
 * Chrome's own tree is far too long to hand over: a paragraph with a bold word in
 * it is six nodes, a link repeats its label in the text below it, and most of the
 * rest are containers with nothing to say. This file turns that tree into rows
 * worth reading, numbers them, and says what changed between two readings.
 *
 * Nothing here talks to a browser, so all of it is testable from plain objects.
 */

/** One node as `capture.ts` hands it over. */
export interface AxNode {
  /** Identity across readings; see `Numbering`. */
  key: string
  /** Chrome's role, e.g. `textbox`, `StaticText`. */
  role: string
  name: string
  description?: string
  value?: string
  props: Readonly<Record<string, unknown>>
  /** Lower-case tag name, when the DOM snapshot knew it. */
  tag?: string
  inputType?: string
  domId?: string
  /** Has a click listener of its own. */
  clickable?: boolean
  /** Where the element is, for acting on it. Absent on synthetic nodes. */
  element?: ElementRef
  children: AxNode[]
}

export interface ElementRef {
  backendNodeId: number
  frameId: string
  /** Set for an element inside an out-of-process frame. */
  targetId?: string
}

/** A row, with the node it stands for. */
export interface Row {
  number: number
  depth: number
  /** Everything after the number. */
  text: string
  /** Role and name alone. */
  label: string
  parent: number | undefined
  node: AxNode
  /** Names `performSecondaryAction` accepts for it. */
  actions: readonly string[]
}

export interface Revision {
  /** Identity of the document: a different one is never compared. */
  document: string
  rows: Row[]
  byNumber: Map<number, Row>
  focused?: Row
}

/** More children than this under one parent are counted, not listed. */
const MAX_CHILDREN = 500
/** The same for a closed native select: its options are only there to be chosen
 *  from by name, and a country list is on many pages. */
const MAX_OPTIONS = 100
/** Short texts next to each other share a row up to about this length. */
const MAX_JOINED_TEXT = 400
const MAX_URL = 300
/** A tree this short is always shown whole. */
const SMALL_TREE = 1_200
/** A list of changes this close to the size of the tree saves nothing. */
const MAX_DIFF_RATIO = 0.6
/** A clickable container is worth a row of its own only around a few things: the
 *  listener on an app's root element says nothing about its contents. */
const MAX_CLICKABLE_GROUP = 12

// ---- Roles ----

const TEXT_ROLES = new Set(['StaticText', 'LineBreak', 'ListMarker'])
/** Never shown, with everything below them. */
const DROPPED_ROLES = new Set(['InlineTextBox', 'separator', 'splitter'])

/** What each role is called. A role missing here is a plain container. */
const ROLE_NAMES: Record<string, string> = {
  RootWebArea: 'web area',
  link: 'link',
  button: 'button',
  ToggleButton: 'button',
  PopUpButton: 'pop up button',
  DisclosureTriangle: 'button',
  DisclosureTriangleGrouped: 'button',
  textbox: 'text field',
  searchbox: 'search text field',
  combobox: 'combo box',
  TextFieldWithComboBox: 'combo box',
  checkbox: 'checkbox',
  radio: 'radio button',
  switch: 'switch',
  slider: 'slider',
  spinbutton: 'stepper',
  progressbar: 'progress indicator',
  meter: 'level indicator',
  scrollbar: 'scroll bar',
  Date: 'date field',
  DateTime: 'date field',
  InputTime: 'time field',
  ColorWell: 'color well',
  tab: 'tab',
  tablist: 'tab group',
  tabpanel: 'tab panel',
  menu: 'menu',
  MenuListPopup: 'menu',
  menubar: 'menu bar',
  menuitem: 'menu item',
  menuitemcheckbox: 'menu item',
  menuitemradio: 'menu item',
  MenuListOption: 'option',
  option: 'option',
  listbox: 'list',
  list: 'content list',
  DescriptionList: 'definition list',
  listitem: 'list item',
  tree: 'outline',
  treeitem: 'outline row',
  table: 'table',
  grid: 'table',
  treegrid: 'table',
  row: 'row',
  cell: 'cell',
  gridcell: 'cell',
  columnheader: 'column header',
  rowheader: 'row header',
  heading: 'heading',
  image: 'image',
  img: 'image',
  SvgRoot: 'image',
  Canvas: 'canvas',
  toolbar: 'toolbar',
  dialog: 'dialog',
  alertdialog: 'alert dialog',
  alert: 'alert',
  status: 'status',
  tooltip: 'tooltip',
  Video: 'video',
  Audio: 'audio',
  Iframe: 'iframe',
}

/** Roles a person can operate. */
const INTERACTIVE = new Set([
  'link',
  'button',
  'ToggleButton',
  'PopUpButton',
  'DisclosureTriangle',
  'DisclosureTriangleGrouped',
  'textbox',
  'searchbox',
  'combobox',
  'TextFieldWithComboBox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'Date',
  'DateTime',
  'InputTime',
  'ColorWell',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'MenuListOption',
  'option',
  'treeitem',
  'listbox',
])

/** Roles whose name already is the text inside them. */
const NAMED_BY_CONTENT = new Set([
  'link',
  'button',
  'ToggleButton',
  'PopUpButton',
  'DisclosureTriangle',
  'DisclosureTriangleGrouped',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'MenuListOption',
  'option',
  'treeitem',
  'heading',
  'checkbox',
  'radio',
  'switch',
])

/** Roles whose computed name only repeats their contents. */
const NAME_IS_NOISE = new Set(['row', 'cell', 'gridcell', 'columnheader', 'rowheader', 'listitem', 'LabelText'])

const CHECKABLE = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'])
const EDITABLE = new Set([
  'textbox',
  'searchbox',
  'TextFieldWithComboBox',
  'Date',
  'DateTime',
  'InputTime',
  'ColorWell',
])
/** Text in these runs on from what is before it. */
const INLINE_ROLES = new Set([
  'StaticText',
  'strong',
  'emphasis',
  'code',
  'mark',
  'superscript',
  'subscript',
  'time',
  'Abbr',
  'insertion',
  'deletion',
  'Ruby',
  'LineBreak',
])
const INLINE_TAGS = new Set(['span', 'b', 'i', 'em', 'strong', 'small', 'u', 's', 'a', 'font', 'bdi', 'label'])
/** Landmarks and groups are kept when they hold more than one thing. */
const GROUPS = new Set([
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'region',
  'search',
  'form',
  'article',
  'group',
  'radiogroup',
  'feed',
  'figure',
  'Details',
  'rowgroup',
  'application',
  'document',
])

// ---- From nodes to what is shown ----

interface Shown {
  node: AxNode
  text: string
  actions: readonly string[]
  children: Shown[]
  /** For a run of text: whether the next one continues the same line. */
  run?: { inline: boolean }
}

const isTrue = (value: unknown): boolean => value === true || value === 'true'
/** One line, so that a name on the page cannot pass for a row of the tree. */
const oneLine = (value: string): string => value.replace(/\s+/gu, ' ')
const clean = (value: string | undefined): string => oneLine(value ?? '').trim()
/** Keeps the lines of a value apart without giving them a line of their own. */
const cleanValue = (value: string): string => value.replace(/\r\n?|\n/gu, '\\n').replace(/[\t\f\v\u2028\u2029]/gu, ' ')

/** A link within the site is its path; anything else is as a person types it. */
export function shortUrl(url: string, origin = ''): string {
  const short =
    origin !== '' && url.startsWith(`${origin}/`) ? url.slice(origin.length) : url.replace(/^https:\/\//iu, '')
  return short.length > MAX_URL ? `${short.slice(0, MAX_URL)}…` : short
}

function describeStates(node: AxNode): string[] {
  const { props } = node
  const states: string[] = []
  if (isTrue(props.selected)) states.push('selected')
  if (props.expanded !== undefined) states.push(isTrue(props.expanded) ? 'expanded' : 'collapsed')
  if (isTrue(props.pressed)) states.push('pressed')
  if (isTrue(props.disabled)) states.push('disabled')
  else if (isSettable(node))
    states.push(CHECKABLE.has(node.role) || node.role === 'tab' ? 'settable, boolean' : 'settable')
  if (isTrue(props.readonly)) states.push('read-only')
  if (isTrue(props.required)) states.push('required')
  if (props.invalid !== undefined && props.invalid !== false && props.invalid !== 'false') states.push('invalid')
  if (isTrue(props.busy)) states.push('busy')
  if (node.role === 'dialog' || node.role === 'alertdialog') {
    if (isTrue(props.modal)) states.push('modal')
  }
  return states
}

/** Whether `setValue` has something to do with it. */
export function isSettable(node: AxNode): boolean {
  if (isTrue(node.props.disabled) || isTrue(node.props.readonly)) return false
  if (node.tag === 'select') return true
  if (EDITABLE.has(node.role) || node.role === 'tab') return true
  if (CHECKABLE.has(node.role)) return !node.role.startsWith('menuitem')
  if (node.tag === 'input' || node.tag === 'textarea')
    return (
      node.inputType !== 'file' &&
      INTERACTIVE.has(node.role) &&
      !/^(?:button|submit|reset|image)$/u.test(node.inputType ?? '')
    )
  return isTrue(node.props.settable) || (node.props.editable !== undefined && node.role === 'combobox')
}

function shownValue(node: AxNode): string | undefined {
  if (CHECKABLE.has(node.role)) {
    const checked = node.props.checked
    return checked === 'mixed' ? 'mixed' : isTrue(checked) ? '1' : '0'
  }
  if (node.role === 'tab') return isTrue(node.props.selected) ? '1' : '0'
  if (node.role === 'heading') return node.props.level === undefined ? undefined : String(node.props.level)
  if (node.role === 'StaticText' || node.role === 'image' || node.role === 'RootWebArea') return undefined
  return node.value === undefined || node.value === '' ? undefined : cleanValue(node.value)
}

function roleName(node: AxNode): string {
  if (node.role === 'textbox' && isTrue(node.props.multiline)) return 'text entry area'
  if (node.role === 'button' && node.props.hasPopup !== undefined && node.props.hasPopup !== 'false')
    return 'pop up button'
  return ROLE_NAMES[node.role] ?? 'container'
}

function actionsOf(node: AxNode): string[] {
  if (node.props.expanded === undefined || isTrue(node.props.disabled) || node.tag === 'select') return []
  return [isTrue(node.props.expanded) ? 'Collapse' : 'Expand']
}

/** The part of a row after its number. */
function describe(
  node: AxNode,
  name: string,
  actions: readonly string[],
  hidden: string | undefined,
  origin: string,
): string {
  const states = describeStates(node)
  const head = [
    roleName(node),
    ...(states.length > 0 ? [`(${states.join(', ')})`] : []),
    ...(name !== '' ? [name] : []),
    ...(hidden != null ? [`(${hidden})`] : []),
  ].join(' ')
  const details: string[] = []
  const detail = (label: string, value: string | undefined): void => {
    if (value !== undefined && value !== '') details.push(`${label}: ${value}`)
  }
  const help = clean(node.description)
  if (help !== name) detail('Help', help)
  const value = shownValue(node)
  if (value !== name || CHECKABLE.has(node.role)) detail('Value', value)
  const placeholder = clean(node.props.placeholder as string | undefined)
  if (placeholder !== name) detail('Placeholder', placeholder)
  if (node.role === 'RootWebArea') detail('URL', shortUrl(String(node.props.url ?? '')))
  else if (node.role === 'link' && typeof node.props.url === 'string') detail('URL', shortUrl(node.props.url, origin))
  if (INTERACTIVE.has(node.role) && node.role !== 'link' && node.role !== 'option' && node.role !== 'MenuListOption') {
    detail('ID', clean(node.domId))
  }
  if (actions.length > 0) detail('Secondary Actions', actions.join(', '))
  return [head, ...details].join(', ')
}

const isText = (shown: Shown): boolean => shown.run != null
const textOf = (shown: Shown): string => shown.text.slice('text '.length)

/** Neighbouring texts as one row: a sentence with a bold word in it is one. */
function joinTexts(items: Shown[]): Shown[] {
  const out: Shown[] = []
  let open: { shown: Shown; text: string; inline: boolean } | undefined
  const close = (): void => {
    if (open == null) return
    const text = clean(open.text)
    if (text !== '') out.push({ ...open.shown, text: `text ${text}` })
    open = undefined
  }
  for (const item of items) {
    if (item.run == null) {
      close()
      out.push(item)
      continue
    }
    const text = textOf(item)
    if (open == null) {
      open = { shown: item, text, inline: item.run.inline }
    } else if ((open.inline && item.run.inline) || open.text.length + text.length <= MAX_JOINED_TEXT) {
      // Whitespace is part of the text inside a line and absent between blocks.
      open.text += open.inline && item.run.inline ? text : ` ${text}`
      open.inline = item.run.inline
    } else {
      close()
      open = { shown: item, text, inline: item.run.inline }
    }
  }
  close()
  return out
}

function count(items: readonly Shown[]): number {
  return items.reduce((sum, item) => sum + 1 + count(item.children), 0)
}

const bare = (value: string): string => value.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()

/** What a node comes to: itself with its children, only its children, or nothing. */
function present(node: AxNode, origin: string): Shown[] {
  if (DROPPED_ROLES.has(node.role)) return []
  if (TEXT_ROLES.has(node.role)) {
    const text = node.role === 'LineBreak' ? ' ' : node.name
    // A bullet says nothing the list does not; a number does.
    if (node.role === 'ListMarker' && !/[\p{L}\p{N}]/u.test(text)) return []
    return text === ''
      ? []
      : [{ node, text: `text ${oneLine(text)}`, actions: [], children: [], run: { inline: true } }]
  }

  let children = joinRuns(node, origin)
  const name = NAME_IS_NOISE.has(node.role) ? '' : clean(node.name)
  const focusable = isTrue(node.props.focusable)
  const interactive = INTERACTIVE.has(node.role)

  if (node.role === 'RootWebArea') return [show(node, name, children, origin)]
  if (node.role === 'Iframe') {
    // The frame's own document adds nothing to the frame.
    children = children.flatMap((child) => (child.node.role === 'RootWebArea' ? child.children : [child]))
    return children.length === 0 && name === '' ? [] : [show(node, name, children, origin)]
  }

  if (NAMED_BY_CONTENT.has(node.role) && name !== '') {
    const known = bare(name)
    // Below something operable, a picture or a heading is only its label again.
    children = strip(
      children,
      (child) =>
        (isText(child) && known.includes(bare(textOf(child)))) ||
        (!INTERACTIVE.has(child.node.role) && child.children.length === 0 && known.includes(bare(child.node.name))),
    )
    return [show(node, name, children, origin)]
  }

  if (EDITABLE.has(node.role) || node.role === 'combobox') {
    // What is typed in a field is already its value, and the parts of a date
    // field are the browser's own.
    children =
      node.tag === 'input'
        ? []
        : strip(
            children,
            (child) =>
              !INTERACTIVE.has(child.node.role) && child.node.role !== 'listbox' && child.node.role !== 'MenuListPopup',
          )
    if (node.tag === 'select')
      children = children.flatMap((child) => (child.node.role === 'MenuListPopup' ? child.children : [child]))
    return [show(node, name, children, origin)]
  }

  if (node.role === 'LabelText') {
    // The control has it for its name already.
    const named = bare(controlNames(children))
    return strip(children, (child) => isText(child) && named.includes(bare(textOf(child))))
  }

  if (node.role === 'listitem') {
    if (children.length === 0) return []
    if (children.length === 1) return children.map((child) => (isText(child) ? { ...child, run: undefined } : child))
    return [show(node, '', children, origin)]
  }

  if (node.role === 'cell' || node.role === 'gridcell' || node.role === 'columnheader' || node.role === 'rowheader') {
    if (children.length === 1 && isText(children[0]!)) return [show(node, textOf(children[0]!), [], origin)]
    return [show(node, '', children, origin)]
  }

  if (interactive || ROLE_NAMES[node.role] != null) {
    const alone = children.length === 1 && isText(children[0]!) ? textOf(children[0]!) : undefined
    const wantsRow =
      interactive || name !== '' || children.length > 0 || node.role === 'Canvas' || (node.value ?? '') !== ''
    // A decorative picture has no name; one that can be clicked still matters.
    if (!wantsRow && !focusable && node.clickable !== true) return []
    if (alone !== undefined && (name === '' || bare(name) === bare(alone))) return [show(node, alone, [], origin)]
    return [show(node, name, children, origin)]
  }

  // Everything else is a container.
  const alone = children.length === 1 && isText(children[0]!) ? textOf(children[0]!) : undefined
  if (focusable || node.clickable === true) {
    if (alone !== undefined) return [show(node, alone, [], origin)]
    if (
      children.length > 0 &&
      count(children) <= MAX_CLICKABLE_GROUP &&
      !(children.length === 1 && INTERACTIVE.has(children[0]!.node.role))
    ) {
      return [show(node, name, children, origin)]
    }
    if (children.length === 0 && (name !== '' || focusable)) return [show(node, name, [], origin)]
  }
  if (name !== '' && children.length > 0) {
    return bare(name) === bare(alone ?? '') ? children : [show(node, name, children, origin)]
  }
  if (GROUPS.has(node.role) && children.length > 1) return [show(node, name, children, origin)]
  return children
}

function controlNames(items: readonly Shown[]): string {
  return items.map((item) => (INTERACTIVE.has(item.node.role) ? item.node.name : controlNames(item.children))).join(' ')
}

/** Drop matching rows at any depth; what a dropped row held stays. */
function strip(items: Shown[], drop: (item: Shown) => boolean): Shown[] {
  return items.flatMap((item) => {
    const children = strip(item.children, drop)
    return drop({ ...item, children }) ? children : [{ ...item, children }]
  })
}

/** The children of a node, their texts joined, marked for joining further up. */
function joinRuns(node: AxNode, origin: string): Shown[] {
  const inline = INLINE_ROLES.has(node.role) || INLINE_TAGS.has(node.tag ?? '')
  const items = node.children.flatMap((child) => present(child, origin))
  if (inline) return items
  return joinTexts(items).map((item) => (item.run == null ? item : { ...item, run: { inline: false } }))
}

function show(node: AxNode, name: string, children: Shown[], origin: string): Shown {
  const limit = node.tag === 'select' || node.role === 'MenuListPopup' ? MAX_OPTIONS : MAX_CHILDREN
  const actions = actionsOf(node)
  const kept = children.length > limit ? children.slice(0, limit) : children
  const hidden = kept === children ? undefined : `showing 0-${limit} of ${children.length} items`
  return { node, text: describe(node, name, actions, hidden, origin), actions, children: kept }
}

// ---- Numbers ----

/**
 * The numbers of one document's elements.
 *
 * An element keeps its number for as long as the document lives, through every
 * reading and even if it goes away and comes back. A number is never given to a
 * second element, so an old one can fail but cannot hit the wrong thing.
 */
export class Numbering {
  #next = 0
  readonly #numbers = new Map<string, number>()

  of(key: string): number {
    let number = this.#numbers.get(key)
    if (number == null) {
      number = this.#next++
      this.#numbers.set(key, number)
    }
    return number
  }
}

function originOf(root: AxNode): string {
  const { url } = root.props
  if (typeof url !== 'string' || !URL.canParse(url)) return ''
  const { origin } = new URL(url)
  return origin === 'null' ? '' : origin
}

export function revise(root: AxNode, document: string, numbering: Numbering): Revision {
  const rows: Row[] = []
  const byNumber = new Map<number, Row>()
  let focused: Row | undefined
  const add = (shown: Shown, depth: number, parent: number | undefined): void => {
    const row: Row = {
      number: numbering.of(shown.node.key),
      depth,
      text: shown.text,
      label: `${roleName(shown.node)} ${clean(shown.node.name)}`.trim(),
      parent,
      node: shown.node,
      actions: shown.actions,
    }
    rows.push(row)
    byNumber.set(row.number, row)
    if (isTrue(shown.node.props.focused) && shown.node.role !== 'RootWebArea') focused = row
    for (const child of shown.children) add(child, depth + 1, row.number)
  }
  for (const shown of present(root, originOf(root))) add(shown, 0, undefined)
  return { document, rows, byNumber, ...(focused != null ? { focused } : {}) }
}

// ---- Text ----

const line = (row: Row): string => `${'\t'.repeat(row.depth)}${row.number} ${row.text}`
const focusLine = (revision: Revision): string[] =>
  revision.focused == null ? [] : [`The focused element is ${revision.focused.number} ${revision.focused.label}`]

export function renderTree(revision: Revision): string {
  return [...revision.rows.map(line), ...focusLine(revision)].join('\n')
}

export const NO_CHANGE = 'No changes in the accessibility tree since the previous state. Element numbers are unchanged.'
export const CHANGES =
  'Changes since the previous state: + added, ~ changed. Elements not listed are as before, with the same numbers. A row without a mark only shows where an added one is.'

/** "4-6, 10" */
function ranges(numbers: number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b)
  const runs: Array<[number, number]> = []
  for (const number of sorted) {
    const run = runs[runs.length - 1]
    if (run != null && number === run[1] + 1) run[1] = number
    else runs.push([number, number])
  }
  return runs.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(', ')
}

/** The rows that are not where they were: the fewest whose moving explains the
 *  new order, so one row dragged to the top is one, not everything below it. */
function movedRows(before: Revision, after: Revision): Set<number> {
  const position = new Map(before.rows.map((row, index) => [row.number, index]))
  const moved = new Set<number>()
  const siblings = new Map<number | undefined, Row[]>()
  for (const row of after.rows) {
    const old = before.byNumber.get(row.number)
    if (old == null) continue
    if (old.parent !== row.parent) {
      moved.add(row.number)
      continue
    }
    const list = siblings.get(row.parent)
    if (list == null) siblings.set(row.parent, [row])
    else list.push(row)
  }
  for (const list of siblings.values()) {
    // Longest increasing run of old positions; whatever is outside it moved.
    const tails: number[] = []
    const previous: number[] = []
    const at = list.map((row) => position.get(row.number)!)
    for (let i = 0; i < at.length; i += 1) {
      let low = 0
      let high = tails.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (at[tails[middle]!]! < at[i]!) low = middle + 1
        else high = middle
      }
      previous[i] = low > 0 ? tails[low - 1]! : -1
      tails[low] = i
    }
    const kept = new Set<number>()
    for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i]!) kept.add(i)
    list.forEach((row, index) => {
      if (!kept.has(index)) moved.add(row.number)
    })
  }
  return moved
}

/** What changed, or undefined when the whole tree is the better thing to show. */
export function renderChanges(before: Revision, after: Revision): string | undefined {
  if (before.document !== after.document) return undefined
  const moved = movedRows(before, after)
  const removed = before.rows.filter((row) => !after.byNumber.has(row.number)).map((row) => row.number)
  const lines: string[] = []
  const written = new Set<number>()
  const previousSibling = new Map<number | undefined, Row>()
  for (const row of after.rows) {
    const old = before.byNumber.get(row.number)
    const added = old == null || moved.has(row.number)
    if (added) {
      const parent = row.parent == null ? undefined : after.byNumber.get(row.parent)
      // Which row an added one is in is what tells two "Delete" buttons apart.
      const neighbour = previousSibling.get(row.parent) ?? parent
      if (neighbour != null && neighbour.depth > 0 && !written.has(neighbour.number)) {
        lines.push(` ${line(neighbour)}`)
        written.add(neighbour.number)
      }
      lines.push(`+${line(row)}${old != null ? ' (moved)' : ''}`)
      written.add(row.number)
    } else if (old.text !== row.text) {
      lines.push(`~${line(row)}`)
      written.add(row.number)
    }
    previousSibling.set(row.parent, row)
  }
  if (lines.length === 0 && removed.length === 0) return [NO_CHANGE, ...focusLine(after)].join('\n')
  const full = renderTree(after)
  if (full.length < SMALL_TREE) return undefined
  const text = [
    CHANGES,
    ...(removed.length > 0 ? [`Removed: ${ranges(removed)}`] : []),
    ...lines,
    ...focusLine(after),
  ].join('\n')
  return text.length > full.length * MAX_DIFF_RATIO ? undefined : text
}

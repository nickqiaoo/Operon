import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  BellIcon,
  BoxIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDotIcon,
  CircleIcon,
  ClockIcon,
  CloudIcon,
  CodeIcon,
  CpuIcon,
  DatabaseIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  KeyRoundIcon,
  LayersIcon,
  LayoutPanelTopIcon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  MinusIcon,
  NetworkIcon,
  PackageIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  SmartphoneIcon,
  TerminalIcon,
  TriangleAlertIcon,
  UserIcon,
  UsersIcon,
  WorkflowIcon,
  XCircleIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from 'lucide-react'
import {
  formatUiNumber,
  validateUi,
  type UiAlign,
  type UiElement,
  type UiIconName,
  type UiStatus,
  type UiTone,
} from '@/lib/ui-block/catalog'
import {
  LINK_LABEL_GAP,
  LINK_LAYER_GAP,
  LINK_LAYER_GAP_LABELED,
  LINK_U_SPACE,
  LINK_U_SPACE_LABELED,
  arrowHead,
  routeLinks,
  type UiLinkInput,
  type UiLinkRoute,
  type UiPoint,
  type UiRect,
} from '@/lib/ui-block/link-route'
import { parseUi } from '@/lib/ui-block/parse'
import type { UiProgram } from '@shared/ui-program'
import type { UiInput } from '@/lib/ui-block/frame'
import { useUiProgram } from '@/lib/ui-block/use-ui-program'
import { pauseReplyHeatmaps } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * A ```ui block in a reply. The streamed default and each isolated runtime
 * update share the catalog and the same native React components. A control
 * can only send a scalar back to its own local runtime.
 *
 * - building blocks (col, row, box, title, text, badge, icon, divider, link):
 *   the model lays out its own diagram from them, in fixed spacing steps and
 *   named colors;
 * - data blocks (metric, bar-chart, line-chart, timeline, compare): common
 *   shapes that would take many building blocks to say.
 *
 * What is already on screen must not shift when the next piece arrives: a row's
 * column count is stated up front, a box takes its column's width, and links are
 * drawn over the layout instead of taking part in it.
 */

const SURFACE = 'rounded-xl border border-border/50 dark:border-border/35'

/** The untoned look: a gray tile, for a part whose tone is `gray`. */
const NEUTRAL = {
  surface: 'border-border/50 bg-muted/70 dark:border-border/35 dark:bg-muted',
  soft: 'bg-muted/70 dark:bg-muted',
  title: 'text-foreground',
  icon: 'text-muted-foreground',
  fill: 'bg-muted-foreground/60',
  stroke: 'stroke-muted-foreground',
}

/**
 * A `tone` is a category color, not a status: it groups the parts that belong
 * together (all servers blue, all stores green). Each maps to a theme token so
 * it follows light/dark and the ported themes. Written out in full so Tailwind
 * sees every class.
 *
 * - `surface`: a tinted box with a border in its tone.
 * - `soft`: the tint without a border (a borderless box, a badge).
 * - `title`: the tile's title. The raw chart color is a fill color and too pale
 *   as small text on its own tint (amber ~2:1), so it is mixed toward the
 *   foreground: darker in light, lighter in dark, ~4.5:1 or better on both.
 */
const TONES: Record<
  UiTone,
  { surface: string; soft: string; title: string; icon: string; fill: string; stroke: string }
> = {
  blue: {
    surface: 'border-chart-1/35 bg-chart-1/8 dark:bg-chart-1/12',
    soft: 'bg-chart-1/8 dark:bg-chart-1/14',
    title: 'text-[color-mix(in_oklab,var(--color-chart-1)_65%,var(--color-foreground))]',
    icon: 'text-chart-1',
    fill: 'bg-chart-1',
    stroke: 'stroke-chart-1',
  },
  green: {
    surface: 'border-chart-3/35 bg-chart-3/8 dark:bg-chart-3/12',
    soft: 'bg-chart-3/8 dark:bg-chart-3/14',
    title: 'text-[color-mix(in_oklab,var(--color-chart-3)_65%,var(--color-foreground))]',
    icon: 'text-chart-3',
    fill: 'bg-chart-3',
    stroke: 'stroke-chart-3',
  },
  amber: {
    surface: 'border-chart-4/40 bg-chart-4/10 dark:bg-chart-4/12',
    soft: 'bg-chart-4/10 dark:bg-chart-4/14',
    title: 'text-[color-mix(in_oklab,var(--color-chart-4)_65%,var(--color-foreground))]',
    icon: 'text-chart-4',
    fill: 'bg-chart-4',
    stroke: 'stroke-chart-4',
  },
  orange: {
    surface: 'border-chart-2/35 bg-chart-2/8 dark:bg-chart-2/12',
    soft: 'bg-chart-2/8 dark:bg-chart-2/14',
    title: 'text-[color-mix(in_oklab,var(--color-chart-2)_65%,var(--color-foreground))]',
    icon: 'text-chart-2',
    fill: 'bg-chart-2',
    stroke: 'stroke-chart-2',
  },
  pink: {
    surface: 'border-chart-5/40 bg-chart-5/10 dark:bg-chart-5/12',
    soft: 'bg-chart-5/10 dark:bg-chart-5/14',
    title: 'text-[color-mix(in_oklab,var(--color-chart-5)_65%,var(--color-foreground))]',
    icon: 'text-chart-5',
    fill: 'bg-chart-5',
    stroke: 'stroke-chart-5',
  },
  purple: {
    surface: 'border-brand/35 bg-brand/8 dark:bg-brand/12',
    soft: 'bg-brand/8 dark:bg-brand/14',
    title: 'text-[color-mix(in_oklab,var(--color-brand)_65%,var(--color-foreground))]',
    icon: 'text-brand',
    fill: 'bg-brand',
    stroke: 'stroke-brand',
  },
  gray: NEUTRAL,
}

/**
 * A `status` says what state something is in, so it uses the status-* tokens,
 * which are tuned per theme for text, a light tint and a thin border. Kept apart
 * from tones, which only group things.
 */
const STATUSES: Record<UiStatus, { text: string; surface: string; soft: string; icon: string }> = {
  ok: {
    text: 'text-status-ok',
    surface: 'border-status-ok/30 bg-status-ok/8',
    soft: 'bg-status-ok/10',
    icon: 'text-status-ok',
  },
  warn: {
    text: 'text-status-warn',
    surface: 'border-status-warn/30 bg-status-warn/8',
    soft: 'bg-status-warn/10',
    icon: 'text-status-warn',
  },
  error: {
    text: 'text-status-error',
    surface: 'border-status-error/30 bg-status-error/8',
    soft: 'bg-status-error/10',
    icon: 'text-status-error',
  },
  info: {
    text: 'text-status-info',
    surface: 'border-status-info/30 bg-status-info/8',
    soft: 'bg-status-info/10',
    icon: 'text-status-info',
  },
}

/** Spacing steps 0–6 on the 4px grid; written out so Tailwind sees every class. */
const GAP = ['gap-0', 'gap-1', 'gap-2', 'gap-3', 'gap-4', 'gap-6', 'gap-8']
const PADDING = ['p-0', 'p-1', 'p-2', 'p-3', 'p-4', 'p-6', 'p-8']
const SPACE_PX = [0, 4, 8, 12, 16, 24, 32]

const ITEMS: Record<UiAlign, string> = {
  start: 'items-start text-left',
  center: 'items-center text-center',
  end: 'items-end text-right',
}

/*
 * No enter animations here. The markdown renderer re-parents a ```ui block's
 * container into a fresh placeholder on every streamed chunk, and moving a node
 * restarts its CSS animations: a fade-in would replay on every part, on every
 * chunk, and the whole block would flicker while it streams.
 */

const ICONS: Record<UiIconName, LucideIcon> = {
  alert: TriangleAlertIcon,
  bell: BellIcon,
  box: BoxIcon,
  check: CheckIcon,
  clock: ClockIcon,
  cloud: CloudIcon,
  code: CodeIcon,
  cpu: CpuIcon,
  database: DatabaseIcon,
  file: FileTextIcon,
  folder: FolderIcon,
  git: GitBranchIcon,
  globe: GlobeIcon,
  key: KeyRoundIcon,
  layers: LayersIcon,
  layout: LayoutPanelTopIcon,
  lock: LockIcon,
  mail: MailIcon,
  message: MessageSquareIcon,
  network: NetworkIcon,
  package: PackageIcon,
  play: PlayIcon,
  refresh: RefreshCwIcon,
  search: SearchIcon,
  server: ServerIcon,
  settings: SettingsIcon,
  shield: ShieldIcon,
  smartphone: SmartphoneIcon,
  terminal: TerminalIcon,
  user: UserIcon,
  users: UsersIcon,
  workflow: WorkflowIcon,
  x: XIcon,
  zap: ZapIcon,
}

const SourceFallback = ({ source }: { source: string }) => (
  <pre className={cn(SURFACE, 'my-2 overflow-x-auto p-3 font-mono text-xs text-muted-foreground')}>{source}</pre>
)

class UiBlockBoundary extends Component<{ source: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidUpdate(previous: { source: string }) {
    if (this.state.failed && previous.source !== this.props.source) this.setState({ failed: false })
  }

  render() {
    return this.state.failed ? <SourceFallback source={this.props.source} /> : this.props.children
  }
}

type ElementOf<T extends UiElement['type']> = Extract<UiElement, { type: T }>

const MAX_COLUMNS = 4

function childrenOfType<T extends UiElement['type']>(element: UiElement, type: T): ElementOf<T>[] {
  return element.children.filter((child): child is ElementOf<T> => child.type === type)
}

/**
 * Equal columns across the full width. `columns` is stated up front so the first
 * item already has its final width; without it the count so far is the best
 * guess, and items narrow as more arrive. Below the container's md width the
 * grid drops to `narrowColumns`.
 */
function ColumnGrid({
  columns,
  count,
  narrowColumns,
  className = 'gap-3',
  style,
  children,
}: {
  columns?: number
  count: number
  narrowColumns: number
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  const resolved = columns ?? Math.min(Math.max(count, 1), MAX_COLUMNS)
  return (
    <div
      className={cn(
        'grid grid-cols-[repeat(var(--ui-cols),minmax(0,1fr))] @max-md:grid-cols-[repeat(var(--ui-cols-narrow),minmax(0,1fr))]',
        className,
      )}
      style={
        { ...style, '--ui-cols': resolved, '--ui-cols-narrow': Math.min(resolved, narrowColumns) } as CSSProperties
      }
    >
      {children}
    </div>
  )
}

/** What the whole block knows that a part needs: which boxes are linked, and how. */
interface BlockContext {
  links: ElementOf<'link'>[]
  /** Box ids anywhere under each element, by element key. */
  idsUnder: Map<string, Set<string>>
  linked: Set<string>
}

interface PartContext {
  block: BlockContext
  dispatch?: (input: UiInput) => void
  /** Framed boxes around this part; the outermost frame is a card, inner ones are smaller. */
  frames: number
}

function collectBlock(elements: UiElement[]): BlockContext {
  const links: ElementOf<'link'>[] = []
  const idsUnder = new Map<string, Set<string>>()
  const visit = (element: UiElement): Set<string> => {
    if (element.type === 'link') links.push(element)
    const ids = new Set<string>()
    if (element.type === 'box' && element.props.id) ids.add(element.props.id)
    for (const child of element.children) for (const id of visit(child)) ids.add(id)
    idsUnder.set(element.key, ids)
    return ids
  }
  elements.forEach(visit)
  const linked = new Set(links.flatMap((link) => [link.props.from, link.props.to]))
  return { links, idsUnder, linked }
}

const textOf = (element: UiElement) =>
  element.children.flatMap((child) => (child.type === '#text' ? [child.props.text] : [])).join(' ')

/** A part with nothing in it yet (a box just opened mid-stream) is not drawn, so no empty frame flashes up. */
function isEmpty(element: UiElement): boolean {
  switch (element.type) {
    case 'col':
    case 'row':
    case 'box':
      return element.children.every((child) => child.type === 'link' || isEmpty(child))
    case 'title':
      return !textOf(element) && childrenOfType(element, 'icon').length === 0
    case 'text':
    case 'badge':
    case 'button':
    case '#text':
      return element.type === '#text' ? !element.props.text : !textOf(element)
    default:
      return false
  }
}

/**
 * Children stacked top to bottom. Where a link crosses from one child to the
 * next, the gap between them grows so the line, its bend and its label have
 * room; the line itself is drawn later, over the finished layout.
 */
function Column({
  children,
  gap = 3,
  align,
  context,
}: {
  children: UiElement[]
  gap?: number
  align?: UiAlign
  context: PartContext
}) {
  const parts = children.filter((child) => child.type !== 'link' && !isEmpty(child))
  const { links, idsUnder } = context.block
  const indexOf = (id: string) => parts.findIndex((part) => idsUnder.get(part.key)?.has(id))
  const crossings = links
    .map((link) => {
      const from = indexOf(link.props.from)
      const to = indexOf(link.props.to)
      return { low: Math.min(from, to), high: Math.max(from, to), labeled: Boolean(link.props.label) }
    })
    .filter(({ low, high }) => low >= 0 && high > low)
  const gapPx = SPACE_PX[gap]
  return (
    <div className={cn('flex min-w-0 flex-col', GAP[gap], align && ITEMS[align])}>
      {parts.map((part, index) => {
        const crossing = crossings.filter(({ low, high }) => low < index && high >= index)
        const needed =
          crossing.length === 0 ? 0 : crossing.some((item) => item.labeled) ? LINK_LAYER_GAP_LABELED : LINK_LAYER_GAP
        // In a flex column the spacer sits between two gaps.
        const extra = needed - 2 * gapPx
        return [
          extra > 0 ? <div key={`${part.key}-space`} aria-hidden style={{ height: extra }} /> : null,
          renderPart(part, context),
        ]
      })}
    </div>
  )
}

function Row({ element, context }: { element: ElementOf<'row'>; context: PartContext }) {
  const { columns, gap = 3, align, fit } = element.props
  const parts = element.children.filter((child) => child.type !== 'link' && !isEmpty(child))
  const { links, idsUnder, linked } = context.block
  const ids = idsUnder.get(element.key) ?? new Set<string>()
  // A row holding a linked box keeps its columns on a phone: folding it would
  // reroute every line through the boxes it stacked.
  const pinned = [...ids].some((id) => linked.has(id))
  // Two of its children linked to each other: the line runs as a U beneath them.
  const childOf = (id: string) => parts.findIndex((part) => idsUnder.get(part.key)?.has(id))
  const beneath = links.filter((link) => {
    const from = childOf(link.props.from)
    const to = childOf(link.props.to)
    return from >= 0 && to >= 0 && from !== to
  })
  const below =
    beneath.length === 0 ? undefined : beneath.some((link) => link.props.label) ? LINK_U_SPACE_LABELED : LINK_U_SPACE
  const style = below ? { paddingBottom: below } : undefined
  const items = align ? ITEMS[align] : undefined
  if (fit) {
    return (
      <div className={cn('flex min-w-0 flex-wrap', GAP[gap], items ?? 'items-center')} style={style}>
        {parts.map((part) => renderPart(part, context))}
      </div>
    )
  }
  const metricsOnly = parts.length > 0 && parts.every((part) => part.type === 'metric')
  const resolved = columns ?? Math.min(Math.max(parts.length, 1), MAX_COLUMNS)
  return (
    <ColumnGrid
      columns={columns}
      count={parts.length}
      narrowColumns={pinned ? resolved : metricsOnly ? 2 : 1}
      className={cn(GAP[gap], items)}
      style={style}
    >
      {parts.map((part) => renderPart(part, context))}
    </ColumnGrid>
  )
}

/**
 * The only framed surface among the building blocks. Unframed by default; a
 * border draws the outline, a tone or status tints it. The outermost frame is a
 * card (rounded-xl), frames inside it are a size down (rounded-lg).
 */
function Box({ element, context }: { element: ElementOf<'box'>; context: PartContext }) {
  const { id, padding, gap = 1, border, tone, status, align } = element.props
  const framed = Boolean(border || tone || status)
  const look = status
    ? border
      ? cn('border', STATUSES[status].surface)
      : STATUSES[status].soft
    : tone
      ? border
        ? cn('border', TONES[tone].surface)
        : TONES[tone].soft
      : border
        ? 'border border-border/50 dark:border-border/35'
        : undefined
  const inner = { ...context, frames: context.frames + (framed ? 1 : 0) }
  return (
    <div
      data-ui-id={id}
      className={cn(
        'min-w-0',
        look,
        framed && (context.frames === 0 ? 'rounded-xl' : 'rounded-lg'),
        PADDING[padding ?? (framed ? 3 : 0)],
      )}
    >
      <Column gap={gap} align={align} context={inner}>
        {element.children}
      </Column>
    </div>
  )
}

const TITLE_SIZES = { sm: 'text-sm', md: 'text-base', lg: 'text-lg' } as const

function colorOf({ tone, status }: { tone?: UiTone; status?: UiStatus }) {
  return status ? STATUSES[status].text : tone ? TONES[tone].title : undefined
}

function UiIcon({ element }: { element: ElementOf<'icon'> }) {
  const Icon = ICONS[element.props.name]
  const { tone, status } = element.props
  return (
    <Icon
      className={cn(
        'h-4 w-4 flex-none',
        status ? STATUSES[status].icon : tone ? TONES[tone].icon : 'text-muted-foreground',
      )}
      aria-hidden
    />
  )
}

function Title({ element }: { element: ElementOf<'title'> }) {
  const icons = childrenOfType(element, 'icon')
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-1.5 leading-snug font-semibold break-words',
        TITLE_SIZES[element.props.size ?? 'sm'],
        colorOf(element.props) ?? 'text-foreground',
      )}
    >
      {icons.map((icon) => (
        <UiIcon key={icon.key} element={icon} />
      ))}
      <span className="min-w-0">{textOf(element)}</span>
    </div>
  )
}

function Text({ element }: { element: ElementOf<'text'> }) {
  const { size = 'md', weight, muted, mono, tone, status } = element.props
  return (
    <div
      className={cn(
        'min-w-0 break-words',
        size === 'sm' ? 'text-xs leading-4' : 'text-sm leading-5',
        weight === 'medium' && 'font-medium',
        mono && 'font-mono',
        colorOf({ tone, status }) ?? (muted ? 'text-muted-foreground' : 'text-foreground'),
      )}
    >
      {textOf(element)}
    </div>
  )
}

function Badge({ element }: { element: ElementOf<'badge'> }) {
  const { tone, status } = element.props
  return (
    <span
      className={cn(
        'inline-flex w-fit max-w-full items-center rounded-full px-2 py-0.5 text-xs leading-4 break-words',
        status
          ? cn(STATUSES[status].soft, STATUSES[status].text)
          : tone
            ? cn(TONES[tone].soft, TONES[tone].title)
            : 'border border-border/60 text-muted-foreground dark:border-border/35',
      )}
    >
      {textOf(element)}
    </span>
  )
}

interface LinkGeometry {
  routes: UiLinkRoute[]
  /** The block's width, which a label must stay inside. */
  width: number
}

/** A label never runs wider than this, even with room to spare. */
const LABEL_MAX_WIDTH = 240
/** Less room than this right of a line, and its label moves to the left side. */
const LABEL_MIN_SPACE = 96

/**
 * Keeps a label inside the block: it wraps to the room it has, and a label
 * whose line runs near the right edge goes on the line's other side.
 */
function labelPlacement(
  label: NonNullable<UiLinkRoute['label']>,
  width: number,
): { className: string; style: CSSProperties } {
  if (label.anchor === 'top') {
    const room = 2 * Math.max(0, Math.min(label.x, width - label.x))
    return {
      className: '-translate-x-1/2 text-center',
      style: { left: label.x, top: label.y, maxWidth: Math.min(room, LABEL_MAX_WIDTH) },
    }
  }
  const right = width - label.x
  // label.x is the line plus the gap; the other side starts the same gap left of the line.
  const left = label.x - 2 * LINK_LABEL_GAP
  if (right >= LABEL_MIN_SPACE || right >= left) {
    return {
      className: '-translate-y-1/2 text-left',
      style: { left: label.x, top: label.y, maxWidth: Math.min(right, LABEL_MAX_WIDTH) },
    }
  }
  return {
    className: '-translate-y-1/2 text-right',
    style: { right: width - left, top: label.y, maxWidth: Math.min(left, LABEL_MAX_WIDTH) },
  }
}

const LINK_STROKE = 'stroke-[color-mix(in_oklab,var(--color-muted-foreground)_60%,var(--color-background))]'

const pathOf = (points: UiPoint[]) =>
  points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`).join('')

/**
 * Lines between boxes, drawn over the finished layout. Each render measures the
 * boxes the links name (relative to the block) and routes the lines; a link
 * whose other end has not streamed in yet is simply not drawn.
 */
function LinkLayer({ links, rootRef }: { links: ElementOf<'link'>[]; rootRef: RefObject<HTMLDivElement | null> }) {
  const [geometry, setGeometry] = useState<LinkGeometry>({ routes: [], width: 0 })
  const inputs = useMemo<UiLinkInput[]>(
    () =>
      links.map((link) => ({
        key: link.key,
        from: link.props.from,
        to: link.props.to,
        label: link.props.label,
        dir: link.props.dir,
      })),
    [links],
  )
  const measure = useCallback(() => {
    const root = rootRef.current
    if (!root?.isConnected) return
    const base = root.getBoundingClientRect()
    // Mid re-parent (see the note on animations) every box measures 0×0: keep
    // the last lines rather than clearing them for a frame.
    if (base.width === 0) return
    const rects = new Map<string, UiRect>()
    for (const box of root.querySelectorAll<HTMLElement>('[data-ui-id]')) {
      const id = box.dataset.uiId
      // A repeated id keeps the first box: later ones are not link ends.
      if (!id || rects.has(id)) continue
      const rect = box.getBoundingClientRect()
      rects.set(id, { x: rect.left - base.left, y: rect.top - base.top, width: rect.width, height: rect.height })
    }
    const next = { routes: routeLinks(inputs, rects), width: base.width }
    setGeometry((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
  }, [inputs, rootRef])

  // After every render: the text just grew, and boxes may have moved with it.
  useLayoutEffect(measure)
  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [measure, rootRef])

  const byKey = new Map(links.map((link) => [link.key, link]))
  if (geometry.routes.length === 0) return null
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
        {geometry.routes.map((route) => {
          const link = byKey.get(route.key)
          if (!link) return null
          // Opaque on purpose: lines of a bus share segments, and a translucent
          // stroke would draw every shared stretch darker.
          const stroke = link.props.tone ? TONES[link.props.tone].stroke : LINK_STROKE
          const heads = [
            route.endHead && arrowHead(route.points),
            route.startHead && arrowHead([...route.points].reverse()),
          ].filter((head): head is string => Boolean(head))
          return (
            <g key={route.key} className={cn('fill-none', stroke)} strokeWidth={1.25}>
              <path
                d={pathOf(route.points)}
                strokeDasharray={link.props.dashed ? '4 3' : undefined}
                strokeLinejoin="round"
              />
              {heads.map((head, index) => (
                <path key={index} d={head} strokeLinecap="round" strokeLinejoin="round" />
              ))}
            </g>
          )
        })}
      </svg>
      {geometry.routes.map((route) => {
        const link = byKey.get(route.key)
        if (!link || !route.label) return null
        const placement = labelPlacement(route.label, geometry.width)
        return (
          <div
            key={`${route.key}-label`}
            className={cn(
              'pointer-events-none absolute w-max text-xs leading-4 break-words',
              link.props.tone ? TONES[link.props.tone].title : 'text-muted-foreground',
              placement.className,
            )}
            style={placement.style}
          >
            {route.label.text}
          </div>
        )
      })}
    </>
  )
}

function Metric({ element }: { element: ElementOf<'metric'> }) {
  const { label, value, hint } = element.props
  return (
    <div
      className={cn(
        'min-w-0 rounded-xl border p-3',
        element.props.tone ? TONES[element.props.tone].surface : 'border-border/50 dark:border-border/35',
      )}
    >
      <div className="truncate text-xs text-muted-foreground" title={label}>
        {label}
      </div>
      <div className="mt-1 truncate text-lg font-semibold tabular-nums" title={value}>
        {value}
      </div>
      {hint && (
        <div className="mt-0.5 truncate text-xs text-muted-foreground" title={hint}>
          {hint}
        </div>
      )}
    </div>
  )
}

const BlockTitle = ({ title }: { title?: string }) =>
  title ? <div className="mb-3 text-sm font-semibold break-words">{title}</div> : null

function BarChart({ element }: { element: ElementOf<'bar-chart'> }) {
  const { title, unit = '', tone = 'blue' } = element.props
  const bars = element.children.filter((child): child is ElementOf<'bar'> => child.type === 'bar')
  // A missing max is the model's slip: bars then rescale as taller ones arrive.
  const max = element.props.max ?? Math.max(1, ...bars.map((bar) => bar.props.value))
  // A word needs a space ("85 orders"); a symbol or short unit does not ("42ms").
  const suffix = unit.length > 2 ? ` ${unit}` : unit
  // One row per bar, in fixed columns: a new bar only adds a line below, and a
  // chart of three fills the width just as one of twenty does.
  return (
    <div className={cn(SURFACE, 'p-4')}>
      <BlockTitle title={title} />
      <div className="flex flex-col gap-2">
        {bars.map((bar) => (
          <div key={bar.key} className="flex items-center gap-3">
            <div
              className="line-clamp-2 w-28 flex-none text-xs break-words text-muted-foreground"
              title={bar.props.label}
            >
              {bar.props.label}
            </div>
            <div className="h-5 min-w-0 flex-1 overflow-hidden rounded bg-muted/40">
              <div
                className={cn('h-full rounded', TONES[bar.props.tone ?? tone].fill)}
                style={{ width: `${Math.min(bar.props.value / max, 1) * 100}%` }}
              />
            </div>
            <div className="w-20 flex-none truncate text-right text-xs tabular-nums text-muted-foreground">
              {formatUiNumber(bar.props.value)}
              {suffix}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function CompareOption({ element }: { element: ElementOf<'option'> }) {
  const { title, summary, badge } = element.props
  return (
    <div className={cn(SURFACE, 'min-w-0 p-3')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-sm font-semibold break-words">{title}</div>
        {badge && (
          <span className="flex-none rounded bg-status-ok/10 px-1.5 py-0.5 text-xs text-status-ok">{badge}</span>
        )}
      </div>
      {summary && <div className="mt-1 text-xs break-words text-muted-foreground">{summary}</div>}
      {element.children.length > 0 && (
        <ul className="mt-2 flex list-none flex-col gap-1.5 p-0">
          {element.children.map((child) =>
            child.type === 'pro' || child.type === 'con' ? (
              <li key={child.key} className="m-0 flex gap-1.5 text-xs break-words">
                {child.type === 'pro' ? (
                  <PlusIcon className="mt-px h-3.5 w-3.5 flex-none text-status-ok" aria-hidden />
                ) : (
                  <MinusIcon className="mt-px h-3.5 w-3.5 flex-none text-status-error" aria-hidden />
                )}
                <span className="min-w-0">{child.props.text}</span>
              </li>
            ) : null,
          )}
        </ul>
      )}
    </div>
  )
}

function Compare({ element }: { element: ElementOf<'compare'> }) {
  const options = childrenOfType(element, 'option')
  return (
    <div>
      <BlockTitle title={element.props.title} />
      <ColumnGrid columns={element.props.columns} count={options.length} narrowColumns={1}>
        {options.map((option) => (
          <CompareOption key={option.key} element={option} />
        ))}
      </ColumnGrid>
    </div>
  )
}

const STEP_MARKERS: Record<
  NonNullable<ElementOf<'step'>['props']['status']>,
  { icon: LucideIcon; className: string }
> = {
  done: { icon: CheckCircle2Icon, className: 'text-status-ok' },
  active: { icon: CircleDotIcon, className: 'text-status-info' },
  pending: { icon: CircleIcon, className: 'text-muted-foreground' },
  failed: { icon: XCircleIcon, className: 'text-status-error' },
}

function Timeline({ element }: { element: ElementOf<'timeline'> }) {
  const steps = childrenOfType(element, 'step')
  return (
    <div className={cn(SURFACE, 'p-4')}>
      <BlockTitle title={element.props.title} />
      <div className="flex flex-col">
        {steps.map((step, index) => {
          const { icon: Marker, className } = STEP_MARKERS[step.props.status ?? 'pending']
          return (
            <div key={step.key} className="relative flex gap-3 pb-4 last:pb-0">
              {index < steps.length - 1 && <div className="absolute top-5 bottom-0 left-[7px] w-px bg-border/60" />}
              <Marker className={cn('mt-0.5 h-4 w-4 flex-none', className)} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="min-w-0 text-sm font-medium break-words">{step.props.title}</div>
                  {step.props.time && (
                    <div className="flex-none text-xs tabular-nums text-muted-foreground">{step.props.time}</div>
                  )}
                </div>
                {step.props.desc && (
                  <div className="mt-0.5 text-xs break-words text-muted-foreground">{step.props.desc}</div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** With more points than this, only every nth x label is drawn. */
const MAX_X_LABELS = 8
const MAX_POINT_VALUES = 12

function LineChart({ element }: { element: ElementOf<'line-chart'> }) {
  const { title, unit = '', tone = 'blue' } = element.props
  const points = childrenOfType(element, 'point')
  const values = points.map((point) => point.props.value)
  // A missing bound or count is the model's slip: the line then rescales as points arrive.
  const min = element.props.min ?? Math.min(0, ...values)
  const stated = element.props.max ?? Math.max(...values, min + 1)
  const max = stated > min ? stated : min + 1
  const slots = Math.max(element.props.points ?? points.length, points.length, 2)
  const labelEvery = Math.ceil(slots / MAX_X_LABELS)
  const showValues = slots <= MAX_POINT_VALUES
  const suffix = unit.length > 2 ? ` ${unit}` : unit

  const xOf = (index: number) => (index / (slots - 1)) * 100
  const yOf = (value: number) => (1 - (Math.min(Math.max(value, min), max) - min) / (max - min)) * 100

  return (
    <div className={cn(SURFACE, 'p-4')}>
      <BlockTitle title={title} />
      <div className="mx-6 pt-5">
        <div className="relative h-36">
          {[0, 50, 100].map((top) => (
            <div key={top} className="absolute inset-x-0 h-px bg-border/40" style={{ top: `${top}%` }} />
          ))}
          <svg
            className="absolute inset-0 size-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden
          >
            <polyline
              className={cn('fill-none', TONES[tone].stroke)}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              points={points.map((point, index) => `${xOf(index)},${yOf(point.props.value)}`).join(' ')}
            />
          </svg>
          {points.map((point, index) => (
            <div
              key={point.key}
              className="absolute"
              style={{ left: `${xOf(index)}%`, top: `${yOf(point.props.value)}%` }}
              title={`${point.props.label}: ${formatUiNumber(point.props.value)}${suffix}`}
            >
              <div className={cn('absolute -top-1 -left-1 size-2 rounded-full', TONES[tone].fill)} />
              {(showValues || index === points.length - 1) && (
                <div className="absolute bottom-1.5 left-0 -translate-x-1/2 text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                  {formatUiNumber(point.props.value)}
                  {suffix}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="relative mt-1 h-4">
          {points.map((point, index) =>
            index % labelEvery === 0 ? (
              <div
                key={point.key}
                className="absolute max-w-20 -translate-x-1/2 truncate text-xs text-muted-foreground"
                style={{ left: `${xOf(index)}%` }}
                title={point.props.label}
              >
                {point.props.label}
              </div>
            ) : null,
          )}
        </div>
      </div>
    </div>
  )
}

function renderPart(element: UiElement, context: PartContext): ReactNode {
  switch (element.type) {
    case 'slider': {
      const { label, min, max, step, value, onChange, disabled } = element.props
      return (
        context.dispatch && (
          <label key={element.key} className="flex min-w-0 flex-col gap-1 text-sm has-disabled:opacity-50">
            <span className="flex justify-between gap-3">
              <span className="min-w-0 break-words">{label}</span>
              <span aria-hidden className="font-medium tabular-nums">
                {value}
              </span>
            </span>
            <input
              className="h-6 w-full cursor-pointer accent-brand disabled:cursor-default"
              type="range"
              min={min}
              max={max}
              step={step}
              value={value}
              disabled={disabled}
              onInput={(event) => context.dispatch?.({ key: onChange, value: event.currentTarget.valueAsNumber })}
            />
          </label>
        )
      )
    }
    case 'checkbox': {
      const { label, checked, onChange, disabled } = element.props
      return (
        context.dispatch && (
          <label
            key={element.key}
            className="flex min-w-0 cursor-pointer items-center gap-2 py-1 text-sm has-disabled:cursor-default has-disabled:opacity-50"
          >
            <input
              className="size-4 shrink-0 accent-brand"
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(event) => context.dispatch?.({ key: onChange, value: event.currentTarget.checked })}
            />
            <span className="min-w-0 break-words">{label}</span>
          </label>
        )
      )
    }
    case 'button':
      return (
        context.dispatch && (
          <Button
            key={element.key}
            type="button"
            variant="secondary"
            size="sm"
            disabled={element.props.disabled}
            className="h-auto min-h-8 max-w-full self-start py-1 whitespace-normal break-words"
            onClick={() => context.dispatch?.({ key: element.props.onClick, value: null })}
          >
            {textOf(element)}
          </Button>
        )
      )
    case '#text':
      return (
        <div key={element.key} className="min-w-0 text-sm leading-5 break-words">
          {element.props.text}
        </div>
      )
    case 'col':
      return (
        <Column key={element.key} gap={element.props.gap} align={element.props.align} context={context}>
          {element.children}
        </Column>
      )
    case 'row':
      return <Row key={element.key} element={element} context={context} />
    case 'box':
      return <Box key={element.key} element={element} context={context} />
    case 'title':
      return <Title key={element.key} element={element} />
    case 'text':
      return <Text key={element.key} element={element} />
    case 'badge':
      return <Badge key={element.key} element={element} />
    case 'icon':
      return <UiIcon key={element.key} element={element} />
    case 'divider':
      return <div key={element.key} className="w-full border-t border-border/40 dark:border-border/35" />
    case 'metric':
      return <Metric key={element.key} element={element} />
    case 'bar-chart':
      return <BarChart key={element.key} element={element} />
    case 'compare':
      return <Compare key={element.key} element={element} />
    case 'timeline':
      return <Timeline key={element.key} element={element} />
    case 'line-chart':
      return <LineChart key={element.key} element={element} />
    default:
      // Links are drawn by the LinkLayer; the remaining tags by their parents.
      return null
  }
}

export function UiBlock({ code, program }: { code: string; program?: UiProgram }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const source = code.split(/^ {0,3}---[ \t]*\r?$/m, 1)[0]
  const fallback = useMemo(() => {
    const parsed = parseUi(source)
    return { ...validateUi(parsed.nodes), pending: parsed.pending }
  }, [source])
  const matches = program && program.fallback.replaceAll('\r\n', '\n') === source.trim().replaceAll('\r\n', '\n')
  const live = useUiProgram(rootRef, matches ? program : undefined)
  const interactive = !!live && !live.elements.every(isEmpty)
  useLayoutEffect(() => (interactive ? pauseReplyHeatmaps() : undefined), [interactive])
  const elements = interactive ? live.elements : fallback.elements
  const block = useMemo(() => collectBlock(elements), [elements])

  // Nothing the catalog accepts: show what was written. Only empty parts so far
  // (a box just opened): wait for their content.
  if (elements.length === 0) return fallback.pending || !source.trim() ? null : <SourceFallback source={source} />
  if (elements.every(isEmpty)) return null
  return (
    <UiBlockBoundary source={source}>
      <div
        ref={rootRef}
        className={cn('@container relative my-2 w-full', interactive && 'ph-no-capture')}
        data-ui-block
        data-ui-dropped={fallback.diagnostics.length}
      >
        <Column context={{ block, frames: 0, dispatch: interactive ? live.dispatch : undefined }}>{elements}</Column>
        {block.links.length > 0 && <LinkLayer links={block.links} rootRef={rootRef} />}
      </div>
    </UiBlockBoundary>
  )
}

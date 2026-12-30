import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import { ArrowLeft, Check, ChevronDown } from 'lucide-react'
import { useIntl } from 'react-intl'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { basename } from '@/lib/workspace-files'
import { usePageVisible } from '@/lib/page-visibility'
import { MobileSheet } from './MobileSheet'
import { NativeFeaturesContext } from './useMobileTabs'
import { hasNativeTabBar, nativeTopBarTakesSpace } from '@/lib/native'

/** One of a page's own header actions. `symbol` is its SF Symbol in the native iOS bar. */
export interface MobileHeaderAction {
  id: string
  label: string
  icon: ReactNode
  symbol: string
  onClick: () => void
}

/** A segmented switch in place of the context switcher. */
export interface MobileHeaderSegments {
  /** `added` and `removed`: line counts after the label, in the diff colors. Only the floating switch shows them. */
  items: { id: string; label: string; added?: string; removed?: string }[]
  selected: string
  onSelect: (id: string) => void
}

/**
 * A pull-down's contents: choices (`selected` set, ticked when true), commands
 * (`selected` left out: never ticked) and groups of them —
 * listed in place (`inline`, a titled section) or behind a row of their own (a
 * submenu, `detail` naming the current choice). Ids come back through `onSelect`.
 */
export type MobileMenuNode =
  | { kind: 'item'; id: string; label: string; selected?: boolean }
  | { kind: 'group'; id: string; label: string; inline?: boolean; detail?: string; children: MobileMenuNode[] }

/** A pull-down in the header: a system menu in the iOS bar, a sheet elsewhere. */
export interface MobileHeaderMenu {
  label: string
  icon: ReactNode
  /** SF Symbol for the native bar. */
  symbol: string
  nodes: MobileMenuNode[]
  onSelect: (id: string) => void
}

/** A floating native Liquid Glass footer action bar (iOS). */
export interface MobileHeaderFooterAction {
  id: string
  label: string
  symbol?: string
  badge?: string
  muted?: boolean
  onClick: () => void
}

export interface MobileHeaderFooter {
  caption?: string
  actions: MobileHeaderFooterAction[]
}

/**
 * What a list screen's one top row holds. Leading: the project › workspace
 * switcher, or `segments`. Trailing: a `menu`, the page's `actions`, then the
 * inbox bell, which every header has.
 */
export interface MobileHeaderSpec {
  title?: string
  search?: { placeholder: string; query: string; onChange: (query: string) => void }
  navigation?: { title: string; subtitle?: string; onBack: () => void; onTitlePress?: () => void }
  segments?: MobileHeaderSegments
  menu?: MobileHeaderMenu
  actions?: MobileHeaderAction[]
  footer?: MobileHeaderFooter
}

/** Shared workspace context, root actions and native bar integration. */
export interface MobileHeaderShell {
  /** Top padding that clears the status bar (and the native bar, when it is up). */
  topInset: string
  projectName: string | null
  workspaceName: string | null
  openContext: () => void
  rootMenu?: MobileHeaderMenu
  rootActions?: MobileHeaderAction[]
  bell: ReactNode
  /** The native bar draws the header row (iOS), floating over the page. */
  native: boolean
  nativeRootHeaders?: boolean
  /** That bar's height, below the status bar. */
  barHeight: number
  /** The floating tab bar's height while it floats over the page (iOS), else 0. */
  tabBarOverlay: number
  /** The page stops above a tab bar that takes its own space, so its bottom is not the screen's. */
  aboveTabBar?: boolean
  publishHeader: (owner: object, spec: MobileHeaderSpec) => void
  clearHeader: (owner: object) => void
}

export const MobileHeaderContext = createContext<MobileHeaderShell | null>(null)

const FALLBACK_INSET = 'env(safe-area-inset-top)'

/** For pages that draw their own top row (a pushed page, a full-screen conversation). */
export function useMobileTopInset(): string {
  return useContext(MobileHeaderContext)?.topInset ?? FALLBACK_INSET
}

/**
 * Bottom padding for a page's scrolling content. The page itself always reaches the
 * edge of the screen: only its last row is kept clear of what floats there — the iOS
 * tab bar, else the home indicator. Goes on the scroller, never on a box around it.
 */
export function useMobileContentBottom(): string {
  const shell = useContext(MobileHeaderContext)
  if (shell?.tabBarOverlay) return `${shell.tabBarOverlay}px`
  return shell?.aboveTabBar ? '0px' : 'env(safe-area-inset-bottom)'
}

/**
 * Top padding for a full-screen page opened over a conversation, where the
 * native bar is a lone back button: iOS floats it (clear the status bar and the
 * bar), Android's bar already took its space, a browser has only the status bar.
 */
export function useMobileBackBarOffset(): string {
  const shell = useContext(MobileHeaderContext)
  if (!hasNativeTabBar()) return FALLBACK_INSET
  if (nativeTopBarTakesSpace()) return '0px'
  return `calc(${FALLBACK_INSET} + ${shell?.barHeight ?? 44}px)`
}

/**
 * Top padding for a list screen's scrolling content. Where the native bar draws
 * the header it floats over the page, so the content starts below it and
 * scrolls underneath; where MobileHeader draws the row it takes its own space
 * and nothing extra is needed.
 */
export function useMobileContentOffset(): string {
  return floatingOffset(useContext(MobileHeaderContext)) ?? '0px'
}

function floatingOffset(shell: MobileHeaderShell | null) {
  // Android's bar takes its space out of the web view instead of floating.
  return shell?.native && !nativeTopBarTakesSpace() ? `calc(${shell.topInset} + ${shell.barHeight}px)` : undefined
}

/** A pushed page can replace its web toolbar only when the shell supports
 * navigation titles and a floating back button. Keep the existing rows elsewhere. */
export function useFloatingHeaderOffset(): string | undefined {
  const shell = useContext(MobileHeaderContext)
  return shell?.nativeRootHeaders ? floatingOffset(shell) : undefined
}

/** Bottom padding that clears the native footer: 48px of buttons, 8px above the home indicator. */
export const NATIVE_FOOTER_SPACE = 'calc(max(env(safe-area-inset-bottom), 0.75rem) + 4.5rem)'

/** What the native switch below a title takes: 6px down from the bar, 36px tall. */
export const FLOATING_SWITCH_SPACE = 42

/** With a title in the bar the switch has no room there, and floats below it. */
export const hasFloatingSwitch = (spec: MobileHeaderSpec) => !!spec.navigation && !!spec.segments

/** True when the iOS native shell draws floating Liquid Glass accessory segments and footer pills. */
export function useNativeFloatingControls(): boolean {
  const { floatingControls } = useContext(NativeFeaturesContext)
  const floats = useFloatingHeaderOffset() != null
  return !!floatingControls && floats
}

/** Keep the filename visible even when the parent path has to truncate. */
export function fileNavigation(file: string, onBack: () => void) {
  const path = file.replaceAll('\\', '/')
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  return { title: basename(path), subtitle: folder || undefined, onBack }
}

/** An icon button in a phone header: 44px, the smallest target iOS and Android both call comfortable. */
export function MobileHeaderButton({
  className,
  ...props
}: ComponentPropsWithoutRef<'button'> & { 'aria-label': string }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-row-hover disabled:opacity-50 [&_svg]:size-5',
        className,
      )}
    />
  )
}

/** Back, wherever the web draws it. Every phone page uses this one, so it never changes shape or place. */
export function MobileBackButton({ className, ...props }: Omit<ComponentPropsWithoutRef<'button'>, 'children'>) {
  const intl = useIntl()
  return (
    <MobileHeaderButton
      aria-label={intl.formatMessage({ id: 'common.back', defaultMessage: 'Back' })}
      {...props}
      className={cn('text-foreground', className)}
    >
      <ArrowLeft />
    </MobileHeaderButton>
  )
}

/**
 * The top row of a pushed phone page where no native bar draws it: Back, the title, then
 * the page's own buttons (`menu`, `actions`, or `children` for anything else). `inset` is
 * the status bar's height, for a page whose parent has not already made room for it.
 */
export function MobilePageHeader({
  title,
  subtitle,
  onBack,
  backTestId,
  backDisabled,
  onTitlePress,
  menu,
  actions,
  inset,
  className,
  children,
}: {
  title: ReactNode
  subtitle?: ReactNode
  onBack: () => void
  backTestId?: string
  backDisabled?: boolean
  onTitlePress?: () => void
  menu?: MobileHeaderMenu
  actions?: MobileHeaderAction[]
  inset?: string
  className?: string
  children?: ReactNode
}) {
  const text = (
    <span className="min-w-0">
      <h1 className="truncate text-base font-semibold leading-5">{title}</h1>
      {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
    </span>
  )
  return (
    <header className={cn('shrink-0 border-b border-border/40 bg-background', className)} style={{ paddingTop: inset }}>
      <div className="flex h-12 items-center px-1">
        <MobileBackButton onClick={onBack} disabled={backDisabled} data-testid={backTestId} />
        <div className="flex min-w-0 flex-1 items-center pl-1 pr-2">
          {onTitlePress ? (
            <button type="button" onClick={onTitlePress} className="flex h-11 min-w-0 items-center gap-2 text-left">
              {text}
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ) : (
            text
          )}
        </div>
        <HeaderButtons menu={menu} actions={actions} />
        {children}
      </div>
    </header>
  )
}

/**
 * The top of a pushed page: the native bar where it floats over the page, else the row
 * above. The page pads its content by `useFloatingHeaderOffset`, which is unset for the row.
 */
export function MobilePageBar({
  navigation,
  segments,
  menu,
  actions,
  footer,
}: Pick<MobileHeaderSpec, 'segments' | 'menu' | 'actions' | 'footer'> & {
  navigation: NonNullable<MobileHeaderSpec['navigation']>
}) {
  const floats = useFloatingHeaderOffset() != null
  const inset = useMobileTopInset()
  return floats ? (
    <MobileHeader navigation={navigation} segments={segments} menu={menu} actions={actions} footer={footer} />
  ) : (
    <MobilePageHeader {...navigation} menu={menu} actions={actions} inset={inset} />
  )
}

function HeaderButtons({ menu, actions }: Pick<MobileHeaderSpec, 'menu' | 'actions'>) {
  return (
    <>
      {menu && <MenuButton {...menu} />}
      {actions?.map((action) => (
        <MobileHeaderButton key={action.id} onClick={action.onClick} aria-label={action.label}>
          {action.icon}
        </MobileHeaderButton>
      ))}
    </>
  )
}

/** Radius, and how far down (%) it is full and gone. Each adds to the ones before. */
const EDGE_BLUR = [
  [1, 68, 84],
  [2, 60, 78],
  [4, 48, 70],
  [8, 20, 60],
]
/** How much of the page's own color covers it, and where (%). It holds to the end of a two-line title (about 70). */
const EDGE_TINT = [
  [94, 0],
  [92, 45],
  [85, 66],
  [62, 77],
  [18, 88],
  [0, 98],
]
  .map(([amount, at]) => `color-mix(in srgb, var(--color-background) ${amount}%, transparent) ${at}%`)
  .join(', ')

/**
 * What iOS puts at the top of a scroll view under a bar, which web content does not get.
 * The title and the clock are drawn straight over the page, with no glass of their own:
 * strongest at the screen's edge and fading to nothing, so it has no end of its own to see.
 * Only the top has one (DESIGN.md M3): controls at the bottom bring their own glass, and
 * the page stays visible around them to the very edge.
 */
export function TopScrollEdge({ height }: { height: string }) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-20" style={{ height }}>
      {EDGE_BLUR.map(([radius, full, gone]) => (
        <div
          key={radius}
          className="absolute inset-0"
          style={{
            backdropFilter: `blur(${radius}px)`,
            maskImage: `linear-gradient(to bottom, black ${full}%, transparent ${gone}%)`,
          }}
        />
      ))}
      <div className="absolute inset-0" style={{ background: `linear-gradient(to bottom, ${EDGE_TINT})` }} />
    </div>
  )
}

/** Native bars float over the list on iOS and sit above it on Android. */
export function MobileHeader(props: MobileHeaderSpec) {
  const shell = useContext(MobileHeaderContext)
  const spec =
    shell?.rootActions && !props.navigation
      ? { ...props, menu: props.menu ?? shell.rootMenu, actions: [...(props.actions ?? []), ...shell.rootActions] }
      : props
  const native = shell?.native ?? false
  const visible = usePageVisible()
  const owner = useRef({}).current
  const publishHeader = shell?.publishHeader
  const clearHeader = shell?.clearHeader

  // Re-published every render so the native bar's taps reach this render's
  // callbacks; the shell only redraws the bar when what it shows changes.
  useEffect(() => {
    if (native && visible) publishHeader?.(owner, spec)
  })
  useEffect(() => {
    if (!native || !visible) return
    return () => clearHeader?.(owner)
  }, [native, visible, clearHeader, owner])

  // Android's native bar sits above the web view: nothing to draw or reserve.
  if (native && nativeTopBarTakesSpace()) return null
  // iOS: the bar floats over the content, which scrolls under it.
  if (native) {
    const bars = (shell?.barHeight ?? 44) + (hasFloatingSwitch(spec) ? FLOATING_SWITCH_SPACE : 0)
    return <TopScrollEdge height={`calc(${shell?.topInset ?? FALLBACK_INSET} + ${bars + 28}px)`} />
  }

  const inset = shell?.topInset ?? FALLBACK_INSET
  if (spec.navigation)
    return <MobilePageHeader {...spec.navigation} menu={spec.menu} actions={spec.actions} inset={inset} />
  return (
    <header className="shrink-0 border-b border-border/40 bg-background" style={{ paddingTop: inset }}>
      <div className="flex h-12 items-center pl-2 pr-1">
        <div className="flex min-w-0 flex-1 items-center">
          {spec.title ? (
            <h1 className="text-xl font-semibold">{spec.title}</h1>
          ) : spec.segments ? (
            <HeaderSegments {...spec.segments} />
          ) : (
            <MobileContextChip />
          )}
        </div>
        <HeaderButtons menu={spec.menu} actions={spec.actions} />
        {shell?.bell}
      </div>
    </header>
  )
}

function HeaderSegments({ items, selected, onSelect }: MobileHeaderSegments) {
  const intl = useIntl()
  return (
    <SegmentedControl
      aria-label={intl.formatMessage({ id: 'task.toolbar.view', defaultMessage: 'View' })}
      value={selected}
      onValueChange={onSelect}
      options={items.map((item) => ({ value: item.id, label: item.label }))}
    />
  )
}

/** `project › workspace ▾`, left-aligned and only as wide as its text. */
function MobileContextChip() {
  const shell = useContext(MobileHeaderContext)
  return (
    <button
      type="button"
      onClick={shell?.openContext}
      className="flex h-9 min-w-0 max-w-full items-center gap-1.5 rounded-lg px-2 text-left active:bg-row-hover"
    >
      <span className="truncate text-[15px] font-semibold text-foreground/90">{shell?.projectName ?? 'operon'}</span>
      {shell?.workspaceName && (
        <>
          <span className="shrink-0 text-muted-foreground/70">›</span>
          <span className="min-w-0 truncate text-[14px] text-muted-foreground">{shell.workspaceName}</span>
        </>
      )}
      <ChevronDown className="size-4 shrink-0 text-muted-foreground/70" />
    </button>
  )
}

/** Off the iOS bar the menu is a sheet: sections for the groups, a tick on each choice. */
function MenuButton({ label, icon, nodes, onSelect }: MobileHeaderMenu) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <MobileHeaderButton onClick={() => setOpen(true)} aria-label={label}>
        {icon}
      </MobileHeaderButton>
      <MobileSheet open={open} onClose={() => setOpen(false)} title={label}>
        <MenuNodes
          nodes={nodes}
          onSelect={(id) => {
            setOpen(false)
            onSelect(id)
          }}
        />
      </MobileSheet>
    </>
  )
}

function MenuNodes({ nodes, onSelect }: { nodes: MobileMenuNode[]; onSelect: (id: string) => void }) {
  return (
    <div className="space-y-3 pb-2">
      {nodes.map((node) =>
        node.kind === 'item' ? (
          <MenuRow key={node.id} label={node.label} selected={node.selected} onClick={() => onSelect(node.id)} />
        ) : (
          <div key={node.id}>
            <div className="px-3 pb-1 text-[13px] font-medium text-muted-foreground">{node.label}</div>
            <div className="space-y-0.5">
              {node.children.map((child) =>
                child.kind === 'item' ? (
                  <MenuRow
                    key={child.id}
                    label={child.label}
                    selected={child.selected}
                    onClick={() => onSelect(child.id)}
                  />
                ) : (
                  <MenuNodes key={child.id} nodes={[child]} onSelect={onSelect} />
                ),
              )}
            </div>
          </div>
        ),
      )}
    </div>
  )
}

function MenuRow({ label, selected, onClick }: { label: string; selected?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-base',
        selected ? 'bg-row-selected text-foreground' : 'text-foreground/85 active:bg-row-hover',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected && <Check className="size-4 shrink-0 text-brand" />}
    </button>
  )
}

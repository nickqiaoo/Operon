import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown } from 'lucide-react'
import { useIntl } from 'react-intl'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'

const DEFAULT_SHARE = 58
const clamp = (percent: number) => Math.max(20, Math.min(80, Math.round(percent)))

export function SidebarScroll({ children }: { children: ReactNode }) {
  return (
    <ScrollArea
      className="min-h-0 min-w-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block [&>[data-slot=scroll-area-viewport]>div]:!min-w-0"
      viewportClassName="scroll-fade-y overscroll-contain [--scroll-fade-size:12px] [--scroll-fade-gutter:0px]"
    >
      {children}
    </ScrollArea>
  )
}

// Scroll only this pane. In particular, never move the strip of machine pages sideways.
export function revealSidebarRow(row: HTMLElement | null) {
  if (!row) return
  requestAnimationFrame(() => {
    const viewport = row.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!viewport || row.closest('[aria-hidden="true"]')) return
    const bounds = viewport.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < bounds.top + 12) viewport.scrollTop += rect.top - bounds.top - 12
    else if (rect.bottom > bounds.bottom - 12) viewport.scrollTop += rect.bottom - bounds.bottom + 12
  })
}

// Only follow activity already surfaced by a row or a collapsed group badge.
// Scrolling to it does not change selection or acknowledge the notification.
function SidebarGroupsPane({ children }: { children: ReactNode }) {
  const intl = useIntl()
  const pane = useRef<HTMLDivElement>(null)
  const [next, setNext] = useState<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const viewport = pane.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (!viewport) return
    let frame = 0
    const measure = () => {
      frame = 0
      const bottom = viewport.getBoundingClientRect().bottom
      const rows = viewport.querySelectorAll<HTMLElement>('[data-sidebar-activity]')
      for (const row of rows) {
        const rect = row.getBoundingClientRect()
        if (rect.height && rect.top + rect.height / 2 > bottom) {
          setNext(row)
          return
        }
      }
      setNext(null)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(viewport)
    const updates = new MutationObserver(schedule)
    updates.observe(viewport, { childList: true, subtree: true, attributeFilter: ['data-sidebar-activity'] })
    viewport.addEventListener('scroll', schedule, { passive: true })
    measure()
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('scroll', schedule)
      updates.disconnect()
      resize.disconnect()
    }
  }, [])

  return (
    <div ref={pane} className="relative flex min-h-0 min-w-0 flex-col">
      <SidebarScroll>{children}</SidebarScroll>
      {next && (
        <button
          type="button"
          className="absolute bottom-1 right-10 z-10 inline-flex h-6 items-center gap-1 rounded-full bg-popover px-2.5 text-xs font-medium text-foreground shadow-float ring-1 ring-border/50 transition-colors hover:text-status-info"
          onClick={() => {
            const viewport = next.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
            if (!viewport) return
            const rect = next.getBoundingClientRect()
            const bounds = viewport.getBoundingClientRect()
            viewport.scrollBy({
              top: rect.top - bounds.top + (rect.height - bounds.height) / 2,
              behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
            })
          }}
        >
          <ArrowDown className="size-3.5 text-status-info" strokeWidth={2.25} />
          {intl.formatMessage({ id: 'sidebar.activityBelow', defaultMessage: 'New activity' })}
        </button>
      )}
    </div>
  )
}

export function SidebarSplit({
  groups,
  children,
  folded,
}: {
  groups: ReactNode
  children: ReactNode
  folded: boolean
}) {
  const intl = useIntl()
  const container = useRef<HTMLDivElement>(null)
  const saved = useCoordinatorUiStore((s) => s.sidebarGroupShare)
  const save = useCoordinatorUiStore((s) => s.setSidebarGroupShare)
  const [drag, setDrag] = useState<number | null>(null)
  const share = drag ?? saved ?? DEFAULT_SHARE
  const main = useNavigationStore((s) => s.main)
  const label = intl.formatMessage({ id: 'sidebar.resizeGroups', defaultMessage: 'Resize sidebar sections' })
  useLayoutEffect(() => {
    const selected = container.current?.firstElementChild?.querySelector<HTMLElement>('[aria-current="page"]')
    if (selected) revealSidebarRow(selected)
  }, [main])

  // The upper pane takes only what it needs, up to the chosen share. A folded
  // tree needs just its heading, so let the other groups use the remaining space.
  const limit = folded ? 'calc(100% - 48px)' : `calc((100% - 10px) * ${share / 100})`
  return (
    <div
      ref={container}
      className="grid min-h-0 flex-1 grid-cols-1"
      style={{ gridTemplateRows: `fit-content(${limit}) 10px minmax(0, 1fr)` }}
    >
      <SidebarGroupsPane>{groups}</SidebarGroupsPane>
      {folded ? (
        <div />
      ) : (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={label}
          title={label}
          aria-valuemin={20}
          aria-valuemax={80}
          aria-valuenow={share}
          tabIndex={0}
          className="group/split mx-2 flex cursor-row-resize touch-none select-none items-center justify-center outline-none"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const bounds = container.current!.getBoundingClientRect()
            setDrag(clamp((100 * (e.clientY - bounds.top - 5)) / (bounds.height - 10)))
          }}
          onPointerUp={() => {
            if (drag != null) save(drag)
          }}
          onLostPointerCapture={() => setDrag(null)}
          onDoubleClick={() => save(DEFAULT_SHARE)}
          onKeyDown={(e) => {
            const next = { ArrowUp: share - 5, ArrowDown: share + 5, Home: 20, End: 80, Enter: DEFAULT_SHARE }[e.key]
            if (next == null) return
            e.preventDefault()
            save(clamp(next))
          }}
        >
          <div className="pointer-events-none flex h-px w-full items-center justify-center bg-gradient-to-r from-transparent via-foreground/10 to-transparent">
            <div className="h-0.5 w-8 rounded-full bg-muted-foreground opacity-0 transition-opacity duration-150 group-hover/split:opacity-60 group-active/split:opacity-75 group-focus-visible/split:opacity-90" />
          </div>
        </div>
      )}
      <SidebarScroll>{children}</SidebarScroll>
    </div>
  )
}

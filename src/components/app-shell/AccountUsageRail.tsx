import { useRef, useState, type PointerEvent } from 'react'
import { useIntl } from 'react-intl'
import { ArrowUpRight, Loader2 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { openExternalUrl } from '@/lib/open-external'
import { machineDisplayName } from '@/lib/machine-device'
import { cn } from '@/lib/utils'
import { UsageRing, type ArcState } from './UsageRing'
import {
  BOTTOM_ARC,
  percentLeft,
  PROVIDER_NAME,
  TOP_ARC,
  useUsageDetails,
  useUsageSlots,
  type UsageRow,
} from './usage-rings'
import type { UsageGroup, UsageMachine } from './useAccountUsage'

/**
 * The top wedge — the one the pointer must be in to read the 5-hour window —
 * runs out to the middle of each gap, so the hit areas meet exactly where the
 * two arcs part and the reading follows the arc under the pointer.
 */
const TOP_WEDGE_HALF = (TOP_ARC.to + BOTTOM_ARC.from) / 2

type WindowKey = 'short' | 'long'

/** Where each provider lets you see and buy more of the same budget. */
const MANAGE_USAGE_URL: Record<string, string> = {
  'claude-code': 'https://claude.ai/settings/usage',
  codex: 'https://chatgpt.com/settings/usage',
}

function DetailRow({ label, value, hint }: UsageRow) {
  return (
    <div className="px-3.5 py-1.5">
      <div className="flex items-baseline justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="whitespace-nowrap tabular-nums">{value}</span>
      </div>
      {hint ? <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">{hint}</div> : null}
    </div>
  )
}

/** What a click on the ring opens: both windows, when they reset, and the plan they come from. */
function UsageDetails({ usage, showMachines }: { usage: UsageGroup; showMachines: boolean }) {
  const { header, machines, rows } = useUsageDetails(usage)
  return (
    <>
      <div className="px-3.5 pb-2 pt-2.5 text-xs text-muted-foreground">
        {showMachines && <div className="mb-1 break-words font-medium text-foreground">{machines}</div>}
        {header}
      </div>
      <div className="border-t border-border/40 py-1.5">
        {rows.map((row, index) => (
          <DetailRow key={index} {...row} />
        ))}
      </div>
    </>
  )
}

function ProviderUsageRing({ groups, showMachines }: { groups: UsageGroup[]; showMachines: boolean }) {
  const usage = groups[0]
  const sources = showMachines ? usage.machines.map(machineDisplayName).join(' · ') : ''
  const manageUrl = MANAGE_USAGE_URL[usage.providerId]
  const intl = useIntl()
  const name = PROVIDER_NAME[usage.providerId] ?? usage.providerId
  // `open` is the hover tooltip (mouse only); `detailsOpen` the click popover.
  const [open, setOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [active, setActive] = useState<WindowKey>('short')
  // Set when the popover is dismissed by a click elsewhere, so focus is not
  // handed back to the ring — Radix's tooltip would take that focus as a cue
  // to open. Escape still hands focus back, which keyboard users need.
  const dismissedByPointer = useRef(false)
  const ringRef = useRef<HTMLSpanElement>(null)

  // The reading follows the arc under the pointer: the angle from the ring's
  // centre picks the wedge. A finger has no hover, so touch goes straight to
  // the popover instead.
  const pickWindow = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse') return
    const ring = ringRef.current?.getBoundingClientRect()
    if (!ring) return
    const dx = event.clientX - (ring.left + ring.width / 2)
    const dy = event.clientY - (ring.top + ring.height / 2)
    // Dead centre (on the logo) has no direction: keep the current reading.
    if (dx * dx + dy * dy < 4) return
    const fromTop = Math.abs((Math.atan2(dx, -dy) * 180) / Math.PI)
    const next: WindowKey = fromTop <= TOP_WEDGE_HALF ? 'short' : 'long'
    setActive((current) => (current === next ? current : next))
  }

  // Literal ids: formatjs extracts statically.
  const shortLabel =
    usage.shortPercent === undefined
      ? ''
      : intl.formatMessage(
          { id: 'usageRail.shortLeft', defaultMessage: '5 hours · {percent}% left' },
          { percent: percentLeft(usage.shortPercent) },
        )
  const longLabel =
    usage.longPercent === undefined
      ? ''
      : intl.formatMessage(
          { id: 'usageRail.longLeft', defaultMessage: 'Weekly · {percent}% left' },
          { percent: percentLeft(usage.longPercent) },
        )
  // A window with no reading falls back to the other one.
  const shown: WindowKey = active === 'short' ? (shortLabel ? 'short' : 'long') : longLabel ? 'long' : 'short'
  const label = shown === 'short' ? shortLabel : longLabel
  const tooltipOpen = open && !detailsOpen
  const arcState = (key: WindowKey): ArcState => (!tooltipOpen ? 'rest' : shown === key ? 'active' : 'dimmed')

  return (
    <Popover
      open={detailsOpen}
      onOpenChange={(next) => {
        setDetailsOpen(next)
        if (next) setOpen(false)
      }}
    >
      <Tooltip delayDuration={0} disableHoverableContent open={tooltipOpen} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`${name}: ${[sources, shortLabel, longLabel].filter(Boolean).join(', ')}`}
              data-testid={`rail-usage-${usage.providerId}`}
              data-window={tooltipOpen ? shown : undefined}
              onPointerEnter={pickWindow}
              onPointerMove={pickWindow}
              onKeyDown={(event) => {
                // Keyboard: up / down step between the two arcs.
                if (event.key === 'ArrowUp') setActive('short')
                else if (event.key === 'ArrowDown') setActive('long')
                else return
                event.preventDefault()
              }}
              // The hover plate is the whole 40px cell, not the nav items' inset 32px
              // one: the ring is 28px, and a plate it nearly fills reads as a disc
              // stuck on top of it rather than as a highlight around it.
              className={cn(
                'flex size-10 items-center justify-center self-center rounded-xl outline-none transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50',
                detailsOpen && 'bg-row-selected',
              )}
            >
              <span ref={ringRef}>
                <UsageRing groups={groups} shortState={arcState('short')} longState={arcState('long')} />
              </span>
            </button>
          </TooltipTrigger>
        </PopoverTrigger>
        <TooltipContent side="top" sideOffset={5} collisionPadding={8} className="pointer-events-none overflow-hidden">
          {/* Swapped in place, no transition: it has to keep up with the pointer. */}
          {sources && <span className="block max-w-60 break-words text-xs opacity-80">{sources}</span>}
          <span className="block tabular-nums">{label}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        collisionPadding={8}
        sideOffset={8}
        data-testid={`rail-usage-details-${usage.providerId}`}
        className="w-64 p-0"
        onPointerDownOutside={() => {
          dismissedByPointer.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (dismissedByPointer.current) event.preventDefault()
          dismissedByPointer.current = false
        }}
      >
        <div className="max-h-[min(60vh,26rem)] divide-y divide-border/50 overflow-y-auto overscroll-contain">
          {groups.map((group, index) => (
            <section key={index}>
              <UsageDetails usage={group} showMachines={showMachines} />
            </section>
          ))}
        </div>
        {manageUrl && (
          <div className="border-t border-border/40 p-1.5">
            <button
              type="button"
              onClick={() => {
                openExternalUrl(manageUrl)
                setDetailsOpen(false)
              }}
              className="flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2 text-sm outline-none transition-colors hover:bg-row-hover focus-visible:bg-row-hover"
            >
              {intl.formatMessage({ id: 'usageRail.manage', defaultMessage: 'Manage usage' })}
              <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

/**
 * Account quota for every signed-in provider, at the head of the rail's bottom
 * group: one split ring per provider, its logo in the middle. It is the app's,
 * not a conversation's, so it sits with the app-level chrome.
 */
export function AccountUsageRail({
  className,
  machines,
  selected,
}: {
  className?: string
  machines?: UsageMachine[]
  selected?: string | null
}) {
  const slots = useUsageSlots(machines, selected)
  const showMachines = (machines?.length ?? 1) > 1
  if (slots.length === 0) return null
  return (
    <div data-testid="rail-usage" className={cn('flex flex-col', className)}>
      {slots.map(({ id, groups }) =>
        groups.length ? (
          <ProviderUsageRing key={id} groups={groups} showMachines={showMachines} />
        ) : (
          // The ring's own cell, so the ring replaces the spinner in place.
          <span key={id} className="flex size-10 items-center justify-center self-center">
            <Loader2
              role="progressbar"
              aria-label={PROVIDER_NAME[id]}
              className="size-4 animate-spin text-muted-foreground"
            />
          </span>
        ),
      )}
    </div>
  )
}

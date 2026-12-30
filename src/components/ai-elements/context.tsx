'use client'

import { Button } from '@/components/ui/button'
import {
  HOVER_CARD_CLOSE_DELAY_MS,
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import type { DetailedContextUsage, DetailedContextUsageCategory } from '@/types/context-usage'
import type { LanguageModelUsage } from 'ai'
import { type ComponentProps, createContext, useContext } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'

const PERCENT_MAX = 100
const ICON_RADIUS = 10
const ICON_VIEWBOX = 24
const ICON_CENTER = 12
const ICON_STROKE_WIDTH = 2
const metricTriggerClassName =
  'h-8 gap-2 rounded-full border-border/60 bg-background/70 px-3 text-xs shadow-none hover:bg-accent-hover'

interface ContextSchema {
  usedTokens?: number
  maxTokens?: number
  usage?: LanguageModelUsage
  chatId?: number
  detailedContextUsage?: DetailedContextUsage
}

const ContextContext = createContext<ContextSchema | null>(null)

const useContextValue = () => {
  const context = useContext(ContextContext)

  if (!context) {
    throw new Error('Context components must be used within Context')
  }

  return context
}

export type ContextProps = ComponentProps<typeof HoverCard> & ContextSchema

export const Context = ({ usedTokens, maxTokens, usage, chatId, detailedContextUsage, ...props }: ContextProps) => (
  <ContextContext.Provider
    value={{
      usedTokens,
      maxTokens,
      usage,
      chatId,
      detailedContextUsage,
    }}
  >
    <HoverCard closeDelay={HOVER_CARD_CLOSE_DELAY_MS} openDelay={HOVER_CARD_OPEN_DELAY_MS} {...props} />
  </ContextContext.Provider>
)

const ContextIcon = ({
  fraction,
  className,
  strokeWidth = ICON_STROKE_WIDTH,
}: {
  fraction?: number
  className?: string
  strokeWidth?: number
}) => {
  const intl = useIntl()
  const circumference = 2 * Math.PI * ICON_RADIUS
  const dashOffset = circumference * (1 - Math.min(1, Math.max(0, fraction ?? 0)))

  return (
    <svg
      aria-label={intl.formatMessage({ id: 'editor.context.usage', defaultMessage: 'Context window usage' })}
      className={cn('size-3.5 shrink-0', className)}
      role="img"
      style={{ color: 'currentcolor' }}
      viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}
    >
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.25"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeWidth={strokeWidth}
      />
      {fraction != null && fraction > 0 && (
        <circle
          cx={ICON_CENTER}
          cy={ICON_CENTER}
          fill="none"
          opacity="0.7"
          r={ICON_RADIUS}
          stroke="currentColor"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
          strokeWidth={strokeWidth}
          style={{ transformOrigin: 'center', transform: 'rotate(-90deg)' }}
        />
      )}
    </svg>
  )
}

export function ContextUsageIndicator({ fraction, details }: { fraction: number; details?: ContextSummary }) {
  const intl = useIntl()
  if (!Number.isFinite(fraction)) return null
  const label = intl.formatMessage(
    { id: 'editor.context.used', defaultMessage: 'Context window: {percent} used' },
    { percent: formatPercent(Math.max(0, Math.min(1, fraction))) },
  )
  if (details) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="flex size-8 shrink-0 items-center justify-center rounded-full"
          >
            <ContextIcon fraction={fraction} className="size-5" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          sideOffset={8}
          collisionPadding={12}
          aria-label={intl.formatMessage({ id: 'editor.context.title', defaultMessage: 'Context window' })}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="w-64 space-y-2 rounded-xl text-sm tabular-nums"
        >
          <div className="flex justify-between font-semibold">
            <FormattedMessage id="editor.context.title" defaultMessage="Context window" />
            <span className="text-brand">{details.percent}</span>
          </div>
          <Progress value={fraction * 100} className="h-1.5" />
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              <FormattedMessage id="editor.context.tokensUsed" defaultMessage="Tokens used" />
            </span>
            {details.used}
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              <FormattedMessage id="usageRail.available" defaultMessage="Available" />
            </span>
            {details.remaining}
          </div>
        </PopoverContent>
      </Popover>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={label}
          className="group/context inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground focus-visible:outline-ring"
        >
          <ContextIcon
            fraction={fraction}
            strokeWidth={3.5}
            className="size-4 motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:group-hover/context:scale-110 motion-safe:group-focus-visible/context:scale-110"
          />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export type ContextTriggerProps = ComponentProps<typeof Button>

export const ContextTrigger = ({ children, ...props }: ContextTriggerProps) => {
  const { usedTokens, maxTokens, usage } = useContextValue()
  const { className, ...buttonProps } = props
  const hasPercent = usedTokens != null && maxTokens != null && maxTokens > 0

  const cumulativeTokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0)
  const label = hasPercent
    ? new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 }).format(usedTokens / maxTokens)
    : new Intl.NumberFormat('en-US', { notation: 'compact' }).format(
        cumulativeTokens > 0 ? cumulativeTokens : (usedTokens ?? 0),
      ) + ' tokens'

  return (
    <HoverCardTrigger asChild>
      {children ?? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(metricTriggerClassName, className)}
          {...buttonProps}
        >
          <span className="font-mono text-xs text-muted-foreground">{label}</span>
          <ContextIcon fraction={hasPercent ? usedTokens / maxTokens : undefined} />
        </Button>
      )}
    </HoverCardTrigger>
  )
}

export type ContextContentProps = ComponentProps<typeof HoverCardContent>

export const ContextContent = ({ className, ...props }: ContextContentProps) => (
  <HoverCardContent
    align="end"
    className={cn(
      // w-72 rather than the hover card's default w-64: the breakdown's longest row
      // label ("System tools (deferred)") needs 134px and only got 124 at 256px wide,
      // so it truncated mid-word — the swatch column costs the label 18px.
      'w-72 min-w-60 divide-y divide-border/50 overflow-hidden rounded-xl border-border/40 p-0 shadow-float',
      className,
    )}
    {...props}
  />
)

export const compact = (n: number) =>
  new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)

export const formatPercent = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 }).format(n)

export type ContextCategoryKind = 'used' | 'free' | 'buffer' | 'deferred'

export interface ContextCategorySlice {
  name: string
  tokens: number
  kind: ContextCategoryKind
  /** CSS colour for this row's swatch and its segment of the bar. */
  swatch: string
  /** Share of the window, or null for deferred rows, which sit outside it. */
  share: number | null
}

export interface ContextBreakdown {
  /** The window every share is measured against. */
  windowTokens: number
  slices: ContextCategorySlice[]
}

/**
 * Fixed slot order, assigned in sequence and never cycled (see --color-chart-* in
 * globals.css for why these six and how they were validated). A breakdown deeper
 * than six content rows paints the tail neutral rather than reusing a hue: repeating
 * blue five rows down would claim two rows are the same thing.
 */
const CHART_SLOTS = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
  'var(--color-chart-6)',
]
const CHART_NEUTRAL = 'var(--color-chart-neutral)'
const CHART_EMPTY = 'var(--color-chart-empty)'

/**
 * `kind` is what the row *is*; the English name is just its label. Claude's SDK has
 * sent `kind` since 0.3.276 and the Operon engine fills it in too, so the name
 * sniffing below only covers a provider predating both — classify on `kind`.
 */
const categoryKind = (category: DetailedContextUsageCategory): ContextCategoryKind => {
  if (category.kind) return category.kind
  if (category.isDeferred) return 'deferred'
  if (category.name === 'Free space') return 'free'
  if (/buffer/i.test(category.name)) return 'buffer'
  return 'used'
}

/**
 * Normalises a provider's category list into rows the panel can paint.
 *
 * Shares are measured against `rawMaxTokens` — the window the provider computed its
 * own `percentage` against — so the rows sum to the header's number instead of
 * disagreeing with it by whatever the compaction reserve is. `maxTokens` can be the
 * smaller post-reserve figure, which would push every row's percentage up a notch
 * while the header stayed put.
 *
 * Deferred rows (out-of-window tool schemas) get no share at all: they are listed for
 * awareness and are excluded from the usage math, so giving them a percentage of a
 * window they do not sit in would be inventing a number.
 */
export const contextBreakdown = (detailed: DetailedContextUsage): ContextBreakdown => {
  const windowTokens = detailed.rawMaxTokens || detailed.maxTokens
  const rows = detailed.categories.map((category) => ({ category, kind: categoryKind(category) }))

  // Providers that report no free row leave it to be inferred. Everything the window
  // holds counts against it, reserve included, so both come off the remainder.
  if (!rows.some((row) => row.kind === 'free')) {
    const spoken = rows.reduce((sum, row) => (row.kind === 'deferred' ? sum : sum + row.category.tokens), 0)
    rows.push({
      category: {
        name: 'Free space',
        tokens: Math.max(0, windowTokens - Math.max(spoken, detailed.totalTokens)),
        color: '',
      },
      kind: 'free',
    })
  }

  // Rows are grouped by what they are, not by the order the provider happened to
  // list them in: content first, then the reserve, the remainder, and finally the
  // rows that sit outside the window entirely. Claude's SDK interleaves its deferred
  // rows with the content ones, which breaks the colour run in the bar's legend and
  // drops two "—" rows into the middle of a column of percentages. Sorting is stable,
  // so the provider's ordering still decides the sequence within each group — for
  // content rows that is largest-first, which is what the bar reads left to right.
  const groupOrder: Record<ContextCategoryKind, number> = { used: 0, buffer: 1, free: 2, deferred: 3 }
  rows.sort((a, b) => groupOrder[a.kind] - groupOrder[b.kind])

  let nextSlot = 0
  const slices = rows.map(({ category, kind }): ContextCategorySlice => {
    let swatch = CHART_NEUTRAL
    if (kind === 'free') {
      swatch = CHART_EMPTY
    } else if (kind === 'used') {
      swatch = CHART_SLOTS[nextSlot] ?? CHART_NEUTRAL
      nextSlot += 1
    }
    return {
      name: category.name,
      tokens: category.tokens,
      kind,
      swatch,
      share: kind === 'deferred' ? null : windowTokens > 0 ? category.tokens / windowTokens : 0,
    }
  })

  return { windowTokens, slices }
}

/** Match the Session panel, including the space reserved for compaction. */
export function contextSummary({ detailedContextUsage: detailed, usedTokens, maxTokens }: ContextSchema) {
  const breakdown = detailed && contextBreakdown(detailed)
  const capacity = breakdown?.windowTokens ?? maxTokens
  const used = detailed?.totalTokens ?? usedTokens
  if (!capacity || capacity <= 0 || used == null || !Number.isFinite(used) || !Number.isFinite(capacity)) return
  const free = breakdown?.slices.find((slice) => slice.kind === 'free')?.tokens ?? capacity - used
  const ratio = detailed ? detailed.percentage / 100 : used / capacity
  const fraction = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : used / capacity))
  return {
    fraction,
    percent: formatPercent(fraction),
    used: `${compact(used)} / ${compact(capacity)}`,
    remaining: compact(Math.max(0, free)),
  }
}

export type ContextSummary = NonNullable<ReturnType<typeof contextSummary>>

/**
 * The window as one stacked bar. Segments sit in row order so the bar reads left to
 * right as the list reads top to bottom, and carry a hairline gap so two adjacent
 * fills never melt into one block. Deferred rows are absent by definition — they are
 * not in the window this bar depicts.
 */
const ContextBreakdownBar = ({ slices }: { slices: ContextCategorySlice[] }) => {
  const segments = slices.filter((slice) => slice.kind !== 'deferred' && slice.tokens > 0)

  if (segments.length === 0) {
    return null
  }

  return (
    <div aria-hidden className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
      {segments.map((slice) => (
        <div
          className="h-full min-w-0.5"
          key={slice.name}
          style={{ backgroundColor: slice.swatch, flexBasis: 0, flexGrow: slice.tokens }}
        />
      ))}
    </div>
  )
}

const CategoryRow = ({ slice }: { slice: ContextCategorySlice }) => (
  <>
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: slice.swatch }} />
      <span className="truncate text-muted-foreground">{slice.name}</span>
    </span>
    <span className="text-right tabular-nums">{compact(slice.tokens)}</span>
    <span className="text-right tabular-nums text-muted-foreground">
      {slice.share === null ? '—' : formatPercent(slice.share)}
    </span>
  </>
)

export type ContextDetailedContentProps = ComponentProps<'div'>

export const ContextDetailedContent = ({ className, ...props }: ContextDetailedContentProps) => {
  const { usedTokens, maxTokens, usage, detailedContextUsage: detailed } = useContextValue()

  // When detailed data is available (pushed via streaming metadata), show full breakdown
  if (detailed) {
    const { windowTokens, slices } = contextBreakdown(detailed)

    return (
      <div className={cn('space-y-3 p-3', className)} {...props}>
        {/* Header, then the window as a single stacked bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">
              <FormattedMessage id="editor.context.title" defaultMessage="Context window" />
            </span>
            <span className="tabular-nums text-muted-foreground">
              {compact(detailed.totalTokens)} / {compact(windowTokens)} (
              {formatPercent(detailed.percentage / PERCENT_MAX)})
            </span>
          </div>
          <ContextBreakdownBar slices={slices} />
        </div>

        {/* Category breakdown — doubles as the bar's legend */}
        <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2 gap-y-1 text-xs">
          {slices.map((slice) => (
            <CategoryRow key={slice.name} slice={slice} />
          ))}
        </div>

        {/* How many files are behind the "Memory files" row above. Their token total
            is that row's job — repeating it here just printed the same number twice. */}
        {detailed.memoryFiles.length > 0 && (
          <div className="flex items-center justify-between border-t border-border/40 pt-2 text-xs text-muted-foreground">
            <span>
              <FormattedMessage id="editor.context.memoryFiles" defaultMessage="Memory files" />
            </span>
            <span className="tabular-nums">
              <FormattedMessage
                id="editor.context.fileCount"
                defaultMessage="{count, plural, one {# file} other {# files}}"
                values={{ count: detailed.memoryFiles.length }}
              />
            </span>
          </div>
        )}
      </div>
    )
  }

  // Fallback: standard usage breakdown when detailed data is not available
  const inputTotal = usage?.inputTokens ?? 0
  const outputTokens = usage?.outputTokens ?? 0
  const reasoningTokens = usage?.outputTokenDetails?.reasoningTokens ?? 0
  const cacheRead = usage?.inputTokenDetails?.cacheReadTokens ?? 0
  const cacheWrite = usage?.inputTokenDetails?.cacheWriteTokens ?? 0
  // How full the window is — NOT the same number as this turn's input. `usedTokens`
  // carries the provider's own prompt-token count (see useRecentDerivedState:
  // "promptTokens from provider is authoritative"); `usage.inputTokens` is what the
  // turn was billed for, which counts cache reads and so runs far higher on a warm
  // cache. Reading the billed number here made this panel disagree with the trigger
  // right next to it — 31.9% vs 6% off the same state. Fall back to the billed
  // total only when the provider reports no prompt count at all.
  const contextTokens = usedTokens ?? inputTotal
  const hasPercent = maxTokens != null && maxTokens > 0 && (usedTokens != null || contextTokens > 0)

  return (
    <div className={cn('space-y-2 p-3', className)} {...props}>
      <div className="flex items-center justify-between gap-3 text-xs">
        {hasPercent ? (
          <p>{formatPercent(contextTokens / maxTokens)}</p>
        ) : (
          <p className="text-muted-foreground">
            <FormattedMessage id="editor.context.tokenUsage" defaultMessage="Token usage" />
          </p>
        )}
        <p className="tabular-nums text-muted-foreground">
          {hasPercent
            ? `${compact(contextTokens)} / ${compact(maxTokens)}`
            : `${compact(inputTotal || outputTokens)} tokens`}
        </p>
      </div>
      {hasPercent && <Progress className="bg-muted" value={(contextTokens / maxTokens) * PERCENT_MAX} />}
      {usage && (
        <div className="space-y-1">
          {inputTotal > 0 && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                <FormattedMessage id="editor.context.input" defaultMessage="Input" />
              </span>
              <span className="tabular-nums">{compact(inputTotal)}</span>
            </div>
          )}
          {cacheRead > 0 && (
            <div className="flex items-center justify-between text-xs">
              <span className="pl-2 text-muted-foreground">
                <FormattedMessage id="editor.context.cacheRead" defaultMessage="Cache read" />
              </span>
              <span className="tabular-nums text-muted-foreground">{compact(cacheRead)}</span>
            </div>
          )}
          {cacheWrite > 0 && (
            <div className="flex items-center justify-between text-xs">
              <span className="pl-2 text-muted-foreground">
                <FormattedMessage id="editor.context.cacheWrite" defaultMessage="Cache write" />
              </span>
              <span className="tabular-nums text-muted-foreground">{compact(cacheWrite)}</span>
            </div>
          )}
          {outputTokens > 0 && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                <FormattedMessage id="editor.context.output" defaultMessage="Output" />
              </span>
              <span className="tabular-nums">{compact(outputTokens)}</span>
            </div>
          )}
          {reasoningTokens > 0 && (
            <div className="flex items-center justify-between text-xs">
              <span className="pl-2 text-muted-foreground">
                <FormattedMessage id="editor.context.reasoning" defaultMessage="Reasoning" />
              </span>
              <span className="tabular-nums text-muted-foreground">{compact(reasoningTokens)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

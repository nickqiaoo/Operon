'use client'

import { Gauge } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useIntl, type IntlShape } from 'react-intl'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import { Button } from '@/components/ui/button'
import {
  HOVER_CARD_CLOSE_DELAY_MS,
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { Progress } from '@/components/ui/progress'
import { nativeUsageTones, usageBarTone, usageTextTone } from './rate-limit-tone'
import { cn } from '@/lib/utils'
import { CLOCK_24H } from '@/lib/format'
import { hasNativeTabBar, NativeShell } from '@/lib/native'
import type { ClaudeRateLimits, ClaudeRateLimitWindow } from '../utils/chatMetadata'

interface ClaudeRateLimitsButtonProps {
  rateLimits?: ClaudeRateLimits | null
  className?: string
}

// Fixed display order + labels for the plan quota windows the SDK reports.
const WINDOW_ORDER: Array<{ key: string; label: string }> = [
  { key: 'five_hour', label: '5-hour' },
  { key: 'seven_day', label: 'Weekly' },
  { key: 'seven_day_opus', label: 'Weekly · Opus' },
  { key: 'seven_day_sonnet', label: 'Weekly · Sonnet' },
  // The push's name for the per-model weekly window (the CLI calls it "Fable
  // limit"). The runtime files it under `model_scoped:<name>` once a poll has
  // named that window, so this row only shows before the first poll (or on an
  // account with several per-model windows, where the push can't be attributed).
  { key: 'seven_day_overage_included', label: 'Weekly · Fable' },
  { key: 'overage', label: 'Overage' },
]

type DisplayWindow = { key: string; label: string; window: ClaudeRateLimitWindow; used: number }

/** The runtime already reports 0-100 — a value under 1 is under 1%, not a fraction. */
const normalizePercent = (value: number): number => Math.max(0, Math.min(100, value))

const formatPercent = (value: number): string => `${value.toFixed(value >= 10 ? 0 : 1)}%`

const formatResetTime = (value: number | undefined, intl: IntlShape): string => {
  if (!value) return intl.formatMessage({ id: 'editor.claude.unknown', defaultMessage: 'Unknown' })
  // The SDK may hand back epoch seconds or milliseconds — normalize to ms.
  const timestamp = value > 1_000_000_000_000 ? value : value * 1000
  return intl.formatDate(timestamp, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...CLOCK_24H,
  })
}

// Per-model weekly windows (e.g. Fable) come through with the server-supplied
// model name embedded in the key, since the set of buckets is dynamic.
const MODEL_SCOPED_PREFIX = 'model_scoped:'

const collectWindows = (rateLimits?: ClaudeRateLimits | null): DisplayWindow[] => {
  if (!rateLimits?.windows) return []
  const result: DisplayWindow[] = []
  for (const { key, label } of WINDOW_ORDER) {
    const window = rateLimits.windows[key]
    if (!window || typeof window.utilization !== 'number') continue
    result.push({ key, label, window, used: normalizePercent(window.utilization) })
  }
  for (const key of Object.keys(rateLimits.windows).sort()) {
    if (!key.startsWith(MODEL_SCOPED_PREFIX)) continue
    const window = rateLimits.windows[key]
    if (!window || typeof window.utilization !== 'number') continue
    result.push({
      key,
      label: `Weekly · ${key.slice(MODEL_SCOPED_PREFIX.length)}`,
      window,
      used: normalizePercent(window.utilization),
    })
  }
  return result
}

// The 5-hour window drives the trigger badge — it is the quota that actually
// gates the next few turns. Fall back to the most-consumed window only when the
// plan reports no 5-hour bucket at all.
const bindingWindow = (windows: DisplayWindow[]): DisplayWindow | null =>
  windows.find((w) => w.key === 'five_hour') ??
  windows.reduce<DisplayWindow | null>((max, w) => (max === null || w.used > max.used ? w : max), null)

const renderWindowBlock = (item: DisplayWindow, intl: IntlShape, showRemaining: boolean) => {
  const percent = showRemaining ? 100 - item.used : item.used

  return (
    <div className="space-y-1.5" key={item.key}>
      <div className="flex items-center justify-between gap-3 text-[11px]">
        <span className="text-muted-foreground">{item.label}</span>
        <span className="tabular-nums text-foreground">
          {showRemaining
            ? intl.formatMessage(
                { id: 'usageRail.percentLeft', defaultMessage: '{percent}% left' },
                { percent: Math.round(percent) },
              )
            : intl.formatMessage(
                { id: 'editor.claude.percentUsed', defaultMessage: '{percent} used' },
                { percent: formatPercent(percent) },
              )}
        </span>
      </div>
      <Progress className="h-1.5 bg-muted/70" indicatorClassName={usageBarTone(item.used)} value={percent} />
      <div className="flex items-center justify-end text-[11px] text-muted-foreground">
        <span>
          {intl.formatMessage(
            { id: 'editor.claude.resets', defaultMessage: 'Resets {time}' },
            { time: formatResetTime(item.window.resetsAt, intl) },
          )}
        </span>
      </div>
    </div>
  )
}

/** Shared popover/sheet body — the ordered list of quota windows. */
function ClaudeRateLimitsContent({
  windows,
  subscriptionType,
  showRemaining = false,
}: {
  windows: DisplayWindow[]
  subscriptionType?: string
  showRemaining?: boolean
}) {
  const intl = useIntl()
  return (
    <div className="space-y-4">
      {subscriptionType ? (
        <p className="px-1 text-[11px] uppercase tracking-wide text-muted-foreground">
          {intl.formatMessage({ id: 'editor.claude.plan', defaultMessage: '{plan} plan' }, { plan: subscriptionType })}
        </p>
      ) : null}
      {windows.length > 0 ? (
        windows.map((item) => renderWindowBlock(item, intl, showRemaining))
      ) : (
        <div className="rounded-lg bg-muted/35 px-3 py-3 text-sm text-muted-foreground">
          {intl.formatMessage({ id: 'editor.claude.noData', defaultMessage: 'No usage data yet.' })}
        </div>
      )}
    </div>
  )
}

function TriggerContent({ windows }: { windows: DisplayWindow[] }) {
  const binding = bindingWindow(windows)
  return (
    <>
      {binding ? <span className="text-xs tabular-nums">{formatPercent(binding.used)}</span> : null}
      <Gauge className={cn('size-3.5', binding ? usageTextTone(binding.used) : undefined)} />
    </>
  )
}

const triggerClassName =
  'h-8 gap-2 rounded-full border-border/60 bg-background/70 px-3 text-xs shadow-none hover:bg-accent-hover'

/** Session panel: show available quota to match the sidebar. */
export function ClaudeRateLimitsDetails({ rateLimits }: Pick<ClaudeRateLimitsButtonProps, 'rateLimits'>) {
  const windows = useMemo(() => collectWindows(rateLimits), [rateLimits])
  if (windows.length === 0) return null
  return <ClaudeRateLimitsContent windows={windows} subscriptionType={rateLimits?.subscriptionType} showRemaining />
}

/** Desktop: quota summary on hover, like the context usage chip beside it. */
export function ClaudeRateLimitsButton({ rateLimits, className }: ClaudeRateLimitsButtonProps) {
  const intl = useIntl()
  const windows = useMemo(() => collectWindows(rateLimits), [rateLimits])

  if (windows.length === 0) return null

  return (
    <HoverCard closeDelay={HOVER_CARD_CLOSE_DELAY_MS} openDelay={HOVER_CARD_OPEN_DELAY_MS}>
      <HoverCardTrigger asChild>
        <Button
          aria-label={intl.formatMessage({
            id: 'editor.claude.aria',
            defaultMessage: 'Open subscription usage details',
          })}
          className={cn(triggerClassName, className)}
          size="sm"
          type="button"
          variant="outline"
        >
          <TriggerContent windows={windows} />
        </Button>
      </HoverCardTrigger>
      <HoverCardContent
        align="start"
        className="w-[340px] rounded-xl border border-border/40 bg-background/95 p-3 shadow-float backdrop-blur"
        side="top"
      >
        <ClaudeRateLimitsContent windows={windows} subscriptionType={rateLimits?.subscriptionType} />
      </HoverCardContent>
    </HoverCard>
  )
}

/** Mobile: same trigger opens a bottom sheet with the full breakdown on tap. */
export function MobileClaudeRateLimits({ rateLimits, className }: ClaudeRateLimitsButtonProps) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const windows = useMemo(() => collectWindows(rateLimits), [rateLimits])

  // Packaged apps: the same blocks as ClaudeRateLimitsContent, as a native info sheet.
  const openSheet = () => {
    if (!hasNativeTabBar()) {
      setOpen(true)
      return
    }
    void NativeShell.presentInfoSheet({
      title: intl.formatMessage({ id: 'editor.claude.title', defaultMessage: 'Subscription usage' }),
      caption: rateLimits?.subscriptionType
        ? intl.formatMessage(
            { id: 'editor.claude.plan', defaultMessage: '{plan} plan' },
            { plan: rateLimits.subscriptionType },
          )
        : undefined,
      sections: windows.map((item) => ({
        header: item.label,
        value: intl.formatMessage(
          { id: 'editor.claude.percentUsed', defaultMessage: '{percent} used' },
          { percent: formatPercent(item.used) },
        ),
        progress: item.used / 100,
        ...nativeUsageTones(item.used),
        footer: intl.formatMessage(
          { id: 'editor.claude.resets', defaultMessage: 'Resets {time}' },
          { time: formatResetTime(item.window.resetsAt, intl) },
        ),
      })),
    }).catch(() => setOpen(true))
  }

  if (windows.length === 0) return null

  return (
    <>
      <Button
        aria-label={intl.formatMessage({ id: 'editor.claude.aria', defaultMessage: 'Open subscription usage details' })}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(triggerClassName, className)}
        onClick={openSheet}
        size="sm"
        type="button"
        variant="outline"
      >
        <TriggerContent windows={windows} />
      </Button>
      <MobileSheet
        open={open}
        onClose={() => setOpen(false)}
        title={intl.formatMessage({ id: 'editor.claude.title', defaultMessage: 'Subscription usage' })}
      >
        <ClaudeRateLimitsContent windows={windows} subscriptionType={rateLimits?.subscriptionType} />
      </MobileSheet>
    </>
  )
}

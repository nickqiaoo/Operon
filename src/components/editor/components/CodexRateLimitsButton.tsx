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
import { hasNativeTabBar, NativeShell, type NativeInfoSection } from '@/lib/native'
import type { ContextUsageMetadata, RateLimitSnapshot } from '../utils/chatMetadata'

type CodexAccountState = NonNullable<ContextUsageMetadata['codexAccount']>
type CodexRateLimitsState = NonNullable<ContextUsageMetadata['codexRateLimits']>

interface CodexRateLimitsButtonProps {
  account?: CodexAccountState
  rateLimits?: CodexRateLimitsState
  className?: string
}

const formatPercent = (value: number): string => `${value.toFixed(value >= 10 ? 0 : 1)}%`

/** `usedPercent` is already 0-100 — a value under 1 is under 1%, not a fraction. */
const normalizePercentValue = (value: number): number => Math.max(0, Math.min(100, value))

const formatWindowLabel = (value: number | null | undefined, intl: IntlShape): string => {
  if (!value) return intl.formatMessage({ id: 'editor.codex.window', defaultMessage: 'Window' })
  if (value === 10080) return intl.formatMessage({ id: 'editor.codex.weekly', defaultMessage: 'Weekly' })
  if (value % 1440 === 0) {
    const days = value / 1440
    return days === 7
      ? intl.formatMessage({ id: 'editor.codex.weekly', defaultMessage: 'Weekly' })
      : intl.formatMessage({ id: 'editor.codex.days', defaultMessage: '{count} days' }, { count: days })
  }
  if (value % 60 === 0) {
    const hours = value / 60
    return intl.formatMessage({ id: 'editor.codex.hours', defaultMessage: '{count} hours' }, { count: hours })
  }
  return intl.formatMessage({ id: 'editor.codex.minutes', defaultMessage: '{count} min' }, { count: value })
}

const formatResetTime = (value: number | null | undefined, intl: IntlShape): string => {
  if (!value) return intl.formatMessage({ id: 'editor.codex.unknown', defaultMessage: 'Unknown' })
  const timestamp = value > 1_000_000_000_000 ? value : value * 1000
  return intl.formatDate(timestamp, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...CLOCK_24H,
  })
}

const getSnapshotKey = (snapshot: RateLimitSnapshot): string => snapshot.limitId ?? snapshot.limitName ?? 'default'

const getSnapshotLabel = (snapshot: RateLimitSnapshot): string => snapshot.limitName ?? snapshot.limitId ?? 'Default'

/**
 * A bucket with no window and no credits says nothing — codex reports the
 * `premium` pool that way for accounts that have none, and rendering it just
 * adds a name and a zero to the card.
 */
const hasCreditsToShow = (snapshot: RateLimitSnapshot): boolean =>
  Boolean(snapshot.credits?.unlimited || snapshot.credits?.hasCredits)

const isInformative = (snapshot: RateLimitSnapshot): boolean =>
  Boolean(snapshot.primary || snapshot.secondary) || hasCreditsToShow(snapshot)

/** Shortest window a bucket reports, used to float the plan quota to the top. */
const shortestWindowMins = (snapshot: RateLimitSnapshot): number => {
  const windows = [snapshot.primary, snapshot.secondary].flatMap((windowValue) =>
    windowValue?.windowDurationMins ? [windowValue.windowDurationMins] : [],
  )
  return windows.length > 0 ? Math.min(...windows) : Number.POSITIVE_INFINITY
}

const collectSnapshots = (rateLimits?: CodexRateLimitsState): RateLimitSnapshot[] => {
  if (!rateLimits) return []

  const allSnapshots = [
    ...(rateLimits.rateLimits ? [rateLimits.rateLimits] : []),
    ...Object.values(rateLimits.rateLimitsByLimitId ?? {}),
  ]

  const uniqueSnapshots = new Map<string, RateLimitSnapshot>()
  for (const snapshot of allSnapshots) {
    uniqueSnapshots.set(getSnapshotKey(snapshot), snapshot)
  }

  // Plan quota first (it owns the 5-hour window), then longer-window pools like
  // the reserve, then anything that only carries credits.
  return [...uniqueSnapshots.values()].filter(isInformative).sort((left, right) => {
    const byWindow = shortestWindowMins(left) - shortestWindowMins(right)
    if (byWindow !== 0 && Number.isFinite(byWindow)) return byWindow
    return getSnapshotLabel(left).localeCompare(getSnapshotLabel(right), 'en-US')
  })
}

// Keep the badge on the plan's 5-hour window. Other pools also report a
// `primary`, so taking the highest primary can show reserve usage instead.
const getTriggerUsedPercent = (snapshots: RateLimitSnapshot[]): number | null => {
  const plan = snapshots.find((snapshot) => snapshot.limitId === 'codex')
  const windowValue = (plan ? [plan] : snapshots)
    .flatMap((snapshot) => [snapshot.primary, snapshot.secondary])
    .find((window) => window?.windowDurationMins === 300)
  return windowValue ? normalizePercentValue(windowValue.usedPercent) : null
}

const renderWindowBlock = (windowValue: RateLimitSnapshot['primary'], intl: IntlShape, showRemaining: boolean) => {
  if (!windowValue) return null

  const usedPercent = normalizePercentValue(windowValue.usedPercent)
  const percent = showRemaining ? 100 - usedPercent : usedPercent

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[11px]">
        <span className="text-muted-foreground">{formatWindowLabel(windowValue.windowDurationMins, intl)}</span>
        <span className="tabular-nums text-foreground">
          {showRemaining
            ? intl.formatMessage(
                { id: 'usageRail.percentLeft', defaultMessage: '{percent}% left' },
                { percent: Math.round(percent) },
              )
            : intl.formatMessage(
                { id: 'editor.codex.percentUsed', defaultMessage: '{percent} used' },
                { percent: formatPercent(percent) },
              )}
        </span>
      </div>
      <Progress className="h-1.5 bg-muted/70" indicatorClassName={usageBarTone(usedPercent)} value={percent} />
      <div className="flex items-center justify-end gap-3 text-[11px] text-muted-foreground">
        <span>
          {intl.formatMessage(
            { id: 'editor.codex.resets', defaultMessage: 'Resets {time}' },
            { time: formatResetTime(windowValue.resetsAt, intl) },
          )}
        </span>
      </div>
    </div>
  )
}

/** Shared hover-card / sheet body — each limit with its windows. */
function CodexRateLimitsContent({
  snapshots,
  showRemaining = false,
}: {
  snapshots: RateLimitSnapshot[]
  showRemaining?: boolean
}) {
  const intl = useIntl()
  return (
    <div className="space-y-4">
      {snapshots.length > 0 ? (
        snapshots.map((snapshot) => (
          <div className="space-y-3" key={getSnapshotKey(snapshot)}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {snapshot.limitName ??
                    snapshot.limitId ??
                    intl.formatMessage({ id: 'editor.codex.default', defaultMessage: 'Default' })}
                </p>
                {snapshot.planType ? (
                  <p className="text-[11px] text-muted-foreground">
                    {intl.formatMessage(
                      { id: 'editor.codex.plan', defaultMessage: 'Plan: {plan}' },
                      { plan: snapshot.planType },
                    )}
                  </p>
                ) : null}
              </div>
              {snapshot.credits && hasCreditsToShow(snapshot) ? (
                <div className="text-right text-[11px] text-muted-foreground">
                  <p>
                    {snapshot.credits.unlimited
                      ? intl.formatMessage({ id: 'editor.codex.unlimitedCredits', defaultMessage: 'Unlimited credits' })
                      : intl.formatMessage({ id: 'editor.codex.credits', defaultMessage: 'Credits' })}
                  </p>
                  {!snapshot.credits.unlimited && snapshot.credits.balance ? (
                    <p className="tabular-nums text-foreground">{snapshot.credits.balance}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
            {renderWindowBlock(snapshot.primary, intl, showRemaining)}
            {renderWindowBlock(snapshot.secondary, intl, showRemaining)}
          </div>
        ))
      ) : (
        <div className="rounded-lg bg-muted/35 px-3 py-3 text-sm text-muted-foreground">
          {intl.formatMessage({ id: 'editor.codex.noData', defaultMessage: 'No usage limit data yet.' })}
        </div>
      )}
    </div>
  )
}

const triggerClassName =
  'h-8 gap-2 rounded-full border-border/60 bg-background/70 px-3 text-xs text-muted-foreground shadow-none hover:bg-accent-hover hover:text-foreground'

/** Session panel: show available quota to match the sidebar. */
export function CodexRateLimitsDetails({ account, rateLimits }: Omit<CodexRateLimitsButtonProps, 'className'>) {
  const snapshots = useMemo(() => collectSnapshots(rateLimits), [rateLimits])
  if (!account && snapshots.length === 0) return null
  return <CodexRateLimitsContent snapshots={snapshots} showRemaining />
}

function TriggerContent({ usedPercent }: { usedPercent: number | null }) {
  return (
    <>
      {usedPercent != null ? (
        <span className={cn('text-xs tabular-nums', usageTextTone(usedPercent))}>{formatPercent(usedPercent)}</span>
      ) : null}
      <Gauge className={cn('size-3.5', usedPercent != null ? usageTextTone(usedPercent) : undefined)} />
    </>
  )
}

/** Desktop: account and rate limits on hover, like the context usage chip beside it. */
export function CodexRateLimitsButton({ account, rateLimits, className }: CodexRateLimitsButtonProps) {
  const intl = useIntl()
  const snapshots = useMemo(() => collectSnapshots(rateLimits), [rateLimits])
  const usedPercent = getTriggerUsedPercent(snapshots)

  if (!account && snapshots.length === 0) {
    return null
  }

  return (
    <HoverCard closeDelay={HOVER_CARD_CLOSE_DELAY_MS} openDelay={HOVER_CARD_OPEN_DELAY_MS}>
      <HoverCardTrigger asChild>
        <Button
          aria-label={intl.formatMessage({
            id: 'editor.codex.aria',
            defaultMessage: 'Open account and usage limit details',
          })}
          className={cn(triggerClassName, className)}
          size="sm"
          type="button"
          variant="outline"
        >
          <TriggerContent usedPercent={usedPercent} />
        </Button>
      </HoverCardTrigger>
      <HoverCardContent
        align="start"
        className="w-[360px] rounded-xl border border-border/40 bg-background/95 p-3 shadow-float backdrop-blur"
        side="top"
      >
        <CodexRateLimitsContent snapshots={snapshots} />
      </HoverCardContent>
    </HoverCard>
  )
}

/**
 * Mobile: touch has no hover, so the same trigger opens a sheet on tap — the
 * native info sheet in the packaged apps, a web bottom sheet otherwise.
 */
export function MobileCodexRateLimits({ account, rateLimits, className }: CodexRateLimitsButtonProps) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const snapshots = useMemo(() => collectSnapshots(rateLimits), [rateLimits])
  const usedPercent = getTriggerUsedPercent(snapshots)

  const title = intl.formatMessage({ id: 'editor.codex.title', defaultMessage: 'Usage limits' })

  const openSheet = () => {
    if (!hasNativeTabBar()) {
      setOpen(true)
      return
    }
    const namePrefix = snapshots.length > 1
    const sections: NativeInfoSection[] = snapshots.flatMap((snapshot) => {
      const name = getSnapshotLabel(snapshot)
      const windowSections = [snapshot.primary, snapshot.secondary].flatMap((windowValue) => {
        if (!windowValue) return []
        const used = normalizePercentValue(windowValue.usedPercent)
        const label = formatWindowLabel(windowValue.windowDurationMins, intl)
        return [
          {
            header: namePrefix ? `${name} · ${label}` : label,
            value: intl.formatMessage(
              { id: 'editor.codex.percentUsed', defaultMessage: '{percent} used' },
              { percent: formatPercent(used) },
            ),
            progress: used / 100,
            ...nativeUsageTones(used),
            footer: intl.formatMessage(
              { id: 'editor.codex.resets', defaultMessage: 'Resets {time}' },
              { time: formatResetTime(windowValue.resetsAt, intl) },
            ),
          },
        ]
      })
      const credits = snapshot.credits
      if (!credits || !hasCreditsToShow(snapshot)) return windowSections
      return [
        ...windowSections,
        {
          rows: [
            {
              label: credits.unlimited
                ? intl.formatMessage({ id: 'editor.codex.unlimitedCredits', defaultMessage: 'Unlimited credits' })
                : intl.formatMessage({ id: 'editor.codex.credits', defaultMessage: 'Credits' }),
              value: !credits.unlimited && credits.balance ? String(credits.balance) : undefined,
            },
          ],
        },
      ]
    })
    const plan = snapshots.find((snapshot) => snapshot.planType)?.planType
    void NativeShell.presentInfoSheet({
      title,
      caption: plan
        ? intl.formatMessage({ id: 'editor.codex.plan', defaultMessage: 'Plan: {plan}' }, { plan })
        : undefined,
      sections,
    }).catch(() => setOpen(true))
  }

  if (!account && snapshots.length === 0) {
    return null
  }

  return (
    <>
      <Button
        aria-label={intl.formatMessage({
          id: 'editor.codex.aria',
          defaultMessage: 'Open account and usage limit details',
        })}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(triggerClassName, className)}
        onClick={openSheet}
        size="sm"
        type="button"
        variant="outline"
      >
        <TriggerContent usedPercent={usedPercent} />
      </Button>
      <MobileSheet open={open} onClose={() => setOpen(false)} title={title}>
        <CodexRateLimitsContent snapshots={snapshots} />
      </MobileSheet>
    </>
  )
}

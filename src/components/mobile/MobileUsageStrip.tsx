import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useIntl } from 'react-intl'
import { UsageRing } from '@/components/app-shell/UsageRing'
import { percentLeft, PROVIDER_NAME, useUsageDetails, useUsageSlots } from '@/components/app-shell/usage-rings'
import type { UsageGroup, UsageMachine } from '@/components/app-shell/useAccountUsage'
import { usageTextTone } from '@/components/editor/components/rate-limit-tone'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { useMachinePages, useOtherMachines, useThisMachineLabel } from '@/components/project/RemoteMachineTrees'
import { cn } from '@/lib/utils'
import { useProjectStore } from '@/stores/project-store'
import { MobileSheet } from './MobileSheet'

/**
 * The number beside a ring: always the 5-hour window, so the providers compare. The
 * week is the ring's lower arc and a row in the sheet. A provider with one budget
 * only (Grok) shows that one.
 */
const shownUsed = ({ shortPercent, longPercent }: UsageGroup) => shortPercent ?? longPercent ?? 0

/**
 * Account quota at the top of Focus: the desktop sidebar's rings, each with its
 * number beside it because a phone has no hover to read it with. The whole row
 * is one button (a 28px ring is too small to aim at) and opens every provider's
 * details in one sheet. Polls only while Focus is showing.
 */
export function MobileUsageStrip({ active }: { active: boolean }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  // Focus stays mounted under other pages: don't leave the sheet over them.
  if (open && !active) setOpen(false)

  const others = useMachinePages(useOtherMachines())
  const remoteProjects = useProjectStore((s) => s.remoteProjects)
  const activeNodeId = useProjectStore((s) => s.activeNodeId)
  const thisMachine =
    useThisMachineLabel() ?? intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' })
  const machines: UsageMachine[] = [
    { label: thisMachine },
    ...others.filter((machine) => remoteProjects[machine.nodeId]?.error == null),
  ]
  const slots = useUsageSlots(machines, activeNodeId, active)
  if (slots.length === 0) return null

  const percent = (usage: UsageGroup) => percentLeft(shownUsed(usage))
  const ready = slots.filter(({ groups }) => groups.length > 0)
  const title = intl.formatMessage({ id: 'mobile.usage.title', defaultMessage: 'Usage' })
  const summary = ready.map(
    ({ id, groups }) =>
      `${PROVIDER_NAME[id]} ${intl.formatMessage({ id: 'usageRail.percentLeft', defaultMessage: '{percent}% left' }, { percent: percent(groups[0]) })}`,
  )

  return (
    <>
      <button
        type="button"
        data-testid="mobile-usage"
        aria-label={[title, ...summary].join(', ')}
        aria-haspopup="dialog"
        disabled={ready.length === 0}
        onClick={() => setOpen(true)}
        // Even columns, so the rings don't shift as readings arrive: four on a phone,
        // fewer (and a second row) when the text size is turned up.
        className="-mx-2 mt-1 grid min-h-11 w-[calc(100%+1rem)] grid-cols-[repeat(auto-fill,minmax(4.875rem,1fr))] items-center gap-y-1.5 rounded-lg py-1.5 px-2 active:bg-row-hover"
      >
        {slots.map(({ id, groups }) => (
          <span key={id} data-provider={id} className="flex min-w-0 items-center gap-2">
            {groups.length > 0 ? (
              <>
                <UsageRing groups={groups} />
                <span className={cn('text-sm tabular-nums', usageTextTone(shownUsed(groups[0])))}>
                  {percent(groups[0])}%
                </span>
              </>
            ) : (
              <span className="flex size-7 items-center justify-center">
                <Loader2
                  role="progressbar"
                  aria-label={PROVIDER_NAME[id]}
                  className="size-4 animate-spin text-muted-foreground"
                />
              </span>
            )}
          </span>
        ))}
      </button>
      <MobileSheet open={open} onClose={() => setOpen(false)} title={title}>
        <div className="divide-y divide-border/40 px-2" data-testid="mobile-usage-details">
          {ready.flatMap(({ id, groups }) =>
            groups.map((usage, index) => (
              <UsageSection key={`${id}:${index}`} usage={usage} showMachines={machines.length > 1} />
            )),
          )}
        </div>
      </MobileSheet>
    </>
  )
}

/** One account: its plan, the machines signed in to it, and each window. */
function UsageSection({ usage, showMachines }: { usage: UsageGroup; showMachines: boolean }) {
  const { header, machines, rows } = useUsageDetails(usage)
  return (
    <section className="py-4 first:pt-1">
      <h3 className="flex items-center gap-2 text-base font-medium">
        <ProviderIcon id={usage.providerId} size={18} />
        <span className="min-w-0 truncate">{header}</span>
      </h3>
      {showMachines && <p className="mt-0.5 break-words text-sm text-muted-foreground">{machines}</p>}
      <dl className="mt-3 space-y-3">
        {rows.map((row, index) => (
          <div key={index}>
            <div className="flex items-baseline justify-between gap-4 text-base">
              <dt className="min-w-0 text-foreground/85">{row.label}</dt>
              <dd className="whitespace-nowrap tabular-nums">{row.value}</dd>
            </div>
            {row.hint && <dd className="text-sm tabular-nums text-muted-foreground">{row.hint}</dd>}
          </div>
        ))}
      </dl>
    </section>
  )
}

import { useIntl } from 'react-intl'
import { formatAcpQuotaLabel } from '@/i18n/acp-quota'
import { Progress } from '@/components/ui/progress'
import { CLOCK_24H } from '@/lib/format'
import { usageBarTone } from './rate-limit-tone'
import type { AcpAccountUsage } from '../utils/chatMetadata'

type Bucket = AcpAccountUsage['buckets'][number]

/**
 * Account quota an ACP agent's CLI reports, for the Session panel: each model group, each of its windows, as the Codex card lays
 * out its limits. The reading only refreshes while the agent runs, so its age is
 * stated rather than implied.
 */
export function AcpQuotaDetails({ usage }: { usage: AcpAccountUsage }) {
  const intl = useIntl()
  const groups = new Map<string, Bucket[]>()
  for (const bucket of usage.buckets) groups.set(bucket.group, [...(groups.get(bucket.group) ?? []), bucket])
  const formatTime = (ms: number) =>
    intl.formatDate(ms, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...CLOCK_24H })

  return (
    <div className="space-y-4">
      {[...groups].map(([group, buckets]) => (
        <div className="space-y-3" key={group}>
          <p className="text-sm font-medium text-foreground">{formatAcpQuotaLabel(intl, group, 'panel')}</p>
          {buckets.map((bucket, index) => {
            const left = bucket.remainingPercent
            return (
              <div key={`${bucket.label}-${index}`} className="space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="text-muted-foreground">{formatAcpQuotaLabel(intl, bucket.label, 'panel')}</span>
                  <span className="tabular-nums text-foreground">
                    {bucket.disabled
                      ? intl.formatMessage({ id: 'usageRail.disabled', defaultMessage: 'Disabled' })
                      : left === undefined
                        ? intl.formatMessage({ id: 'usageRail.available', defaultMessage: 'Available' })
                        : intl.formatMessage(
                            { id: 'usageRail.percentLeft', defaultMessage: '{percent}% left' },
                            { percent: Math.round(left) },
                          )}
                  </span>
                </div>
                {left !== undefined && !bucket.disabled ? (
                  <Progress className="h-1.5 bg-muted/70" indicatorClassName={usageBarTone(100 - left)} value={left} />
                ) : null}
                {bucket.resetsAt ? (
                  <div className="flex items-center justify-end gap-3 text-[11px] text-muted-foreground">
                    <span>
                      {intl.formatMessage(
                        { id: 'editor.codex.resets', defaultMessage: 'Resets {time}' },
                        { time: formatTime(bucket.resetsAt) },
                      )}
                    </span>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ))}
      <p className="text-[11px] text-muted-foreground">
        {intl.formatMessage(
          { id: 'editor.acpQuota.updated', defaultMessage: 'Updated {time}' },
          { time: formatTime(usage.fetchedAt) },
        )}
      </p>
    </div>
  )
}

import { useContext, useMemo } from 'react'
import { FormattedMessage } from 'react-intl'
import { CircleCheck, Loader2 } from 'lucide-react'
import { parseReviewReport, type ReviewFinding } from '@shared/code-review'
import { cn } from '@/lib/utils'
import { OpenFindingContext } from './finding-context'

export function PriorityBadge({ priority }: { priority: ReviewFinding['priority'] }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1 text-[11px] font-medium leading-4 tabular-nums',
        priority === 0
          ? 'bg-status-error/10 text-status-error'
          : priority === 1
            ? 'bg-status-warn/10 text-status-warn'
            : 'bg-status-info/10 text-status-info',
      )}
    >
      P{priority}
    </span>
  )
}

/** An AI review's findings where the reply lists them (an `operon-review` fence). */
export function ReviewFindings({ source, incomplete }: { source: string; incomplete: boolean }) {
  const open = useContext(OpenFindingContext)
  const report = useMemo(() => (incomplete ? null : parseReviewReport(source)), [source, incomplete])
  if (incomplete)
    return (
      <p className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        <FormattedMessage id="codeReview.findings.writing" defaultMessage="Writing down the findings…" />
      </p>
    )
  if (!report) return <pre className="overflow-auto text-xs">{source}</pre>
  if (!report.findings.length)
    return (
      <p className="my-2 flex items-center gap-2 text-sm text-status-ok">
        <CircleCheck className="size-4" />
        <FormattedMessage id="codeReview.findings.none" defaultMessage="No problems found" />
      </p>
    )
  return (
    <ul className="my-2 list-none space-y-px p-0">
      {report.findings.map((finding) => (
        <li key={finding.id} className="m-0 p-0">
          <button
            type="button"
            disabled={!open}
            onClick={() => open?.(finding)}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] leading-5 enabled:hover:bg-row-hover"
          >
            <span className="flex h-5 items-center">
              <PriorityBadge priority={finding.priority} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block break-words">{finding.title}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground">
                {finding.path}:{finding.line}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

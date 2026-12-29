import { FormattedMessage, useIntl, type IntlShape } from "react-intl"
import { cn } from "@/lib/utils"

const compactCount = (intl: IntlShape, value: number) =>
  value >= 10_000 ? intl.formatNumber(value, { notation: "compact", maximumFractionDigits: 1 }) : value.toLocaleString()

/** What compact `DiffStats` reads, for a label the system draws. A side with nothing on it is left out. */
export function diffStatsText(intl: IntlShape, { additions, deletions }: { additions: number; deletions: number }): { added?: string; removed?: string } {
  return {
    added: additions > 0 ? `+${compactCount(intl, additions)}` : undefined,
    removed: deletions > 0 ? `-${compactCount(intl, deletions)}` : undefined,
  }
}

/** `compact`: beside a label, in its font and with large counts rounded (10K). */
export function DiffStats({ additions, deletions, compact }: { additions: number; deletions: number; compact?: boolean }) {
  const intl = useIntl()
  const count = (value: number) => compact ? compactCount(intl, value) : value.toLocaleString()
  if (additions === 0 && deletions === 0) {
    return <span className="text-muted-foreground"><FormattedMessage id="review.diffStats.noChanges" defaultMessage="no changes" /></span>
  }
  return (
    <span className={cn("inline-flex items-center gap-1 tabular-nums", !compact && "font-mono")}>
      {additions > 0 && (
        <span className="text-diff-add">+{count(additions)}</span>
      )}
      {deletions > 0 && (
        <span className="text-diff-remove">-{count(deletions)}</span>
      )}
    </span>
  )
}

export function DiffStatBadges({
  additions,
  deletions,
  className,
}: {
  additions: number
  deletions: number
  className?: string
}) {
  if (additions <= 0 && deletions <= 0) return null
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium leading-none tabular-nums", className)}>
      {additions > 0 && (
        <span className="rounded bg-diff-add/12 px-1 py-0.5 text-diff-add">
          +{additions}
        </span>
      )}
      {deletions > 0 && (
        <span className="rounded bg-diff-remove/12 px-1 py-0.5 text-diff-remove">
          -{deletions}
        </span>
      )}
    </span>
  )
}

/**
 * Branch-scope selector: `head → base ▾`. The base is a searchable dropdown of
 * local + remote branches; picking one re-diffs HEAD against its merge-base.
 */

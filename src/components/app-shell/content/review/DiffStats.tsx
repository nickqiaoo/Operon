import { FormattedMessage } from "react-intl"
import { cn } from "@/lib/utils"


export function DiffStats({ additions, deletions }: { additions: number; deletions: number }) {
  if (additions === 0 && deletions === 0) {
    return <span className="text-muted-foreground"><FormattedMessage id="review.diffStats.noChanges" defaultMessage="no changes" /></span>
  }
  return (
    <span className="inline-flex items-center gap-1 font-mono tabular-nums">
      {additions > 0 && (
        <span className="text-diff-add">+{additions.toLocaleString()}</span>
      )}
      {deletions > 0 && (
        <span className="text-diff-remove">-{deletions.toLocaleString()}</span>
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

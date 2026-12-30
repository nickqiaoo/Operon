import { AlertTriangle, ChevronRight, Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { cn } from '@/lib/utils'

import { type SessionResource } from '@/lib/agent-session-queries'
import { INDENT } from './session-panel-parts'

export type Resource<T> = SessionResource<T>

// ── primitives ───────────────────────────────────────────────────────────────
/** Last few segments of a long path — the full one is in the tooltip. */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path
}

/** One fact in the overview line. The colour of its words is the only mark it gets:
 *  each fact already says what it is, so a dot in front of it added nothing. */
const STAT_TONE = {
  info: 'text-status-info',
  warn: 'text-status-warn',
  danger: 'font-medium text-destructive',
} as const

export function Stat({ tone, children }: { tone?: keyof typeof STAT_TONE; children: React.ReactNode }) {
  return <span className={cn('tabular-nums', tone ? STAT_TONE[tone] : 'text-muted-foreground')}>{children}</span>
}

/** Loading / error / empty for a section body — never all three at once. */
export function StateRow({
  res,
  empty,
  emptyText,
}: {
  res: Resource<unknown>
  empty: boolean
  emptyText: React.ReactNode
}) {
  if (!res.settled)
    return (
      <div className={cn(INDENT, 'flex items-center gap-2 py-1.5 text-xs text-muted-foreground')}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />{' '}
        <FormattedMessage id="common.loading" defaultMessage="Loading…" />
      </div>
    )
  if (res.error)
    return (
      <div className={cn(INDENT, 'flex items-start gap-2 py-1.5 text-xs text-status-error')}>
        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
        <span className="break-words">{res.error}</span>
      </div>
    )
  if (empty) return <div className={cn(INDENT, 'py-1.5 text-xs text-muted-foreground')}>{emptyText}</div>
  return null
}

// ── time helpers ─────────────────────────────────────────────────────────────
export function relTime(ts: number | null | undefined): string {
  if (ts == null) return '—'
  const diff = ts - Date.now()
  const abs = Math.abs(diff)
  const min = Math.round(abs / 60000)
  const hr = Math.round(abs / 3600000)
  const day = Math.round(abs / 86400000)
  let body: string
  if (abs < 60000) body = 'just now'
  else if (min < 60) body = `${min}m`
  else if (hr < 24) body = `${hr}h`
  else body = `${day}d`
  if (body === 'just now') return body
  return diff >= 0 ? `in ${body}` : `${body} ago`
}

/** Fill colour of a budget bar by how much of the budget is gone. */
/** A section's footer: says where the full thing lives, and goes there. */
export function SectionLink({ onClick, label }: { onClick: () => void; label: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        INDENT,
        'flex w-full items-center gap-1 py-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
      <ChevronRight className="h-3 w-3" />
    </button>
  )
}

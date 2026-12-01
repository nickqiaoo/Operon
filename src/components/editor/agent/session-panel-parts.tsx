import { Check, ChevronRight, CircleAlert, Loader2, Pause, Square, X } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'

/**
 * The Session panel's building blocks (cards, section headers, rows), shared by
 * AgentPanel and the sections that live in files of their own.
 */

// Every card in the column: the resting-card tier (border /60 + shadow-card).
export const CARD = 'rounded-xl border border-border/60 bg-popover shadow-card dark:border-border/35'

// Rows indent to their header's title, so nesting is visible before you read a word:
// 32px is the header's padding (12) + icon (14) + gap (6), so the two start on one line.
//
// No rule between rows. A divider per row plus a bordered header per section put a
// line every ~28px down a 400px column, which reads as a table of contents for a
// table of contents; the indent already says "these belong to that", and rows this
// tight do not need help staying apart. Lines are kept for the one boundary that
// carries meaning: between sections.
export const INDENT = 'pl-8 pr-3'
export const ROWS = INDENT
// An inspector should be dense — you scan it, you don't read it. 24px rows put the
// whole session on one screen, which is the difference between glancing and scrolling.
export const ROW = 'py-[3px] text-sm leading-5'

export function IconButton({
  onClick,
  label,
  disabled,
  children,
}: {
  onClick: () => void
  label: string
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-secondary-hover hover:text-foreground disabled:opacity-50"
    >
      {children}
    </button>
  )
}

/** The states a row can be in, as far as the panel draws them. */
export type RowState = 'running' | 'done' | 'failed' | 'paused' | 'waiting' | 'stopped'

const ROW_STATE_ICON: Record<RowState, { icon: React.ComponentType<{ className?: string }>; className: string }> = {
  running: { icon: Loader2, className: 'animate-spin text-status-info motion-reduce:animate-none' },
  // Finished work is history: a quiet tick, not a green light.
  done: { icon: Check, className: 'text-muted-foreground/50' },
  failed: { icon: X, className: 'text-status-error' },
  paused: { icon: Pause, className: 'text-status-warn' },
  waiting: { icon: CircleAlert, className: 'text-status-warn' },
  stopped: { icon: Square, className: 'scale-75 text-muted-foreground/40' },
}

const ROW_STATE_LABEL: Record<RowState, { id: string; defaultMessage: string }> = {
  running: { id: 'editor.session.rowState.running', defaultMessage: 'Running' },
  done: { id: 'editor.session.rowState.done', defaultMessage: 'Done' },
  failed: { id: 'editor.session.rowState.failed', defaultMessage: 'Failed' },
  paused: { id: 'editor.session.rowState.paused', defaultMessage: 'Paused' },
  waiting: { id: 'editor.session.rowState.waiting', defaultMessage: 'Needs you' },
  stopped: { id: 'editor.session.rowState.stopped', defaultMessage: 'Stopped' },
}

/**
 * A row's state, parked in the row's left indent so rows with one line up with rows
 * without. `w-0` takes no width, but it is still a flex item, so the row's `gap-2`
 * would follow it and push the text 8px right of every unmarked row — `-mr-2` gives
 * that gap back. The icon itself is drawn to the left of where the text starts.
 *
 * An icon, not a coloured dot: a dot only tells states apart by colour, so blue
 * "running", green "done" and red "failed" were three versions of the same mark. A
 * spinner, a tick and a cross say what they mean to anyone, at a glance. `null` is
 * the boring state (idle, connected) and draws nothing.
 */
export function RowStatus({ state }: { state: RowState | null }) {
  const intl = useIntl()
  if (!state) return <span className="-mr-2 w-0 shrink-0" aria-hidden />
  const { icon: Icon, className } = ROW_STATE_ICON[state]
  const label = intl.formatMessage(ROW_STATE_LABEL[state])
  return (
    <span className="relative -mr-2 w-0 shrink-0" role="img" aria-label={label} title={label}>
      <span className="absolute -left-[17px] top-1/2 flex h-3 w-3 -translate-y-1/2 items-center justify-center">
        <Icon className={cn('h-3 w-3', className)} />
      </span>
    </span>
  )
}

/**
 * What a section header says about its contents.
 *
 * `problems` are the rows that need you: a server waiting for auth, a failed task.
 * `problemKind` picks the words — "failed" for work that ended badly, "attention"
 * (the default) for anything you have to go and fix.
 */
export type SectionCounts = {
  total: number
  active?: number
  problems?: number
  problemKind?: 'attention' | 'failed'
}

/**
 * The status half of a section header, at the right edge, in words.
 *
 * It used to be a coloured dot and a bare number per state, with the total in grey
 * beside them: "● 1  18". Nobody could tell which number was which without hovering,
 * and a dot that only colour tells apart says nothing to anyone who can't see the
 * colour. Now a state is spelled out ("1 need attention", "running"), and only when
 * it is worth saying: a healthy section has nothing here at all. The total moved next
 * to the title, where a count on a heading is read as "how many there are".
 */
function SectionStatus({ total, active = 0, problems = 0, problemKind = 'attention' }: SectionCounts) {
  if (!active && !problems) return null
  return (
    <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums">
      {/* Problems first: the one you have to act on is the one nearest the title. */}
      {problems > 0 && (
        <span className="font-medium text-status-error">
          {problemKind === 'failed' ? (
            <FormattedMessage id="editor.session.status.failed" defaultMessage="{count} failed" values={{ count: problems }} />
          ) : (
            <FormattedMessage id="editor.session.status.attention" defaultMessage="{count} need attention" values={{ count: problems }} />
          )}
        </span>
      )}
      {active > 0 && (
        <span className="text-status-info">
          {/* "1 running" next to a total of 1 is the same fact twice. */}
          {active === total ? (
            <FormattedMessage id="editor.session.status.allRunning" defaultMessage="Running" />
          ) : (
            <FormattedMessage id="editor.session.status.running" defaultMessage="{count} running" values={{ count: active }} />
          )}
        </span>
      )}
    </span>
  )
}

/**
 * Splits the panel in two: what is happening now, and what this session is able to do.
 *
 * They were one flat list of eight identical headers, which made a teammate blocked on an
 * approval look exactly as urgent as the count of installed plugins. The line is drawn by
 * lifetime: the top half changes while you watch, the bottom half changes when you go and
 * change it.
 */
export function GroupHeader({ label }: { label: React.ReactNode }) {
  return (
    // Uppercase + letterspacing is what separates this tier from the section labels
    // below it, which are sentence-case and darker. Two tiers of grey uppercase text
    // would read as one.
    // `px-3` is the cards' own padding, so the label, the overview title and every
    // section icon start on one line.
    <div className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground/45">
      {label}
    </div>
  )
}

export function Section({
  icon: Icon,
  title,
  counts,
  expanded,
  onToggle,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: React.ReactNode
  counts?: SectionCounts
  expanded: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    // Each section is its own card; collapsed, the card is just its header.
    <section className={cn(CARD, 'shrink-0')}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle()
          }
        }}
        className={cn(
          // No fill, not even on hover: the card's edge already frames the header,
          // so a grey bar would be a second lid on the same box. The chevron is
          // what answers the pointer.
          'group/section flex h-9 cursor-pointer select-none items-center gap-1.5 rounded-xl px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
        )}
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
        <span className="min-w-0 truncate text-[13px] font-semibold text-foreground/85">{title}</span>
        {/* An empty section says so inside; a "0" beside its name adds nothing. */}
        {!!counts?.total && <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground/55">{counts.total}</span>}
        <span className="flex-1" />
        {counts && <SectionStatus {...counts} />}
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-muted-foreground/40 transition-[transform,color] group-hover/section:text-foreground',
            expanded && 'rotate-90',
          )}
        />
      </div>
      {expanded && <div className="pb-2">{children}</div>}
    </section>
  )
}

import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChevronDown, CircleAlert, Clock, Loader2, MessageSquare, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { PullCheck, PullOverview, PullReviewer, PullWrite } from '@shared/code-review'
import { GithubIcon } from '@/components/icons/GithubIcon'
import { Button } from '@/components/ui/button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SearchInput } from '@/components/ui/search-input'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useReviewerChoices } from '@/lib/code-review-queries'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { mergeBlockMessages, reviewStateMessages } from './merge-messages'
import { CheckIcon, PersonAvatar, PullIcon, Stopwatch } from './parts'

type Write = (input: PullWrite) => Promise<unknown>

/**
 * Where a pull request stands: its state, who reviews it, its checks. A column
 * beside the text (`card` off), or one card above it.
 */
export function PullFacts({ pr, write, card }: { pr: PullOverview; write: Write; card: boolean }) {
  const parts = { pr, write, card }
  return (
    <div
      className={cn(
        'text-[13px] phone:text-sm',
        card
          ? 'divide-y divide-border/40 rounded-xl border border-border/50 bg-field/50 px-3.5 dark:border-border/35 [&>section]:py-1.5'
          : 'space-y-6',
      )}
    >
      <State {...parts} />
      <Reviewers {...parts} />
      {pr.runs.length > 0 && <Checks runs={pr.runs} card={card} />}
    </div>
  )
}

const ROW = 'flex min-h-7 min-w-0 items-center gap-2.5 phone:min-h-10'
/** A row that does something reaches past the text, so its text stays on the line of the others. */
const ACTION = '-mx-2 w-[calc(100%+1rem)] rounded-lg px-2 text-left hover:bg-row-hover'

/** The card's rows say what they are, so only the column labels them. */
function Group({
  card,
  label,
  action,
  children,
}: {
  card: boolean
  label: ReactNode
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <section>
      {!card && (
        <div className="mb-0.5 flex h-7 items-center justify-between text-muted-foreground">
          <h3>{label}</h3>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

function State({ pr, card }: { pr: PullOverview; card: boolean }) {
  const intl = useIntl()
  return (
    <Group card={card} label={<FormattedMessage id="codeReview.status" defaultMessage="Status" />}>
      <div className={ROW}>
        <PullIcon state={pr.state} isDraft={pr.isDraft} />
        {pr.state === 'MERGED' ? (
          <FormattedMessage id="codeReview.merged" defaultMessage="Merged" />
        ) : pr.state === 'CLOSED' ? (
          <FormattedMessage id="codeReview.closed" defaultMessage="Closed" />
        ) : pr.isDraft ? (
          <FormattedMessage id="codeReview.draft" defaultMessage="Draft" />
        ) : (
          <FormattedMessage id="codeReview.open" defaultMessage="Open" />
        )}
      </div>
      {/* The other reasons it cannot merge are in the checks and reviewers below; this one is nowhere else. */}
      {pr.state === 'OPEN' && pr.mergeable === 'CONFLICTING' && (
        <div className={ROW}>
          <CircleAlert className="size-4 shrink-0 text-status-warn" />
          {intl.formatMessage(mergeBlockMessages.conflicts)}
        </div>
      )}
      {/* The phone has both the number and the link in its top bar. */}
      <button
        type="button"
        className={cn(ROW, ACTION, 'text-muted-foreground hover:text-foreground phone:hidden')}
        onClick={() => openExternalUrl(pr.url)}
        title={intl.formatMessage({ id: 'project.pull.viewOnGitHub', defaultMessage: 'View on GitHub' })}
      >
        <GithubIcon className="size-4 shrink-0" />#{pr.number}
      </button>
    </Group>
  )
}

function Reviewers({ pr, write, card }: { pr: PullOverview; write: Write; card: boolean }) {
  const intl = useIntl()
  const canAsk = pr.state === 'OPEN' && pr.viewer.canRequestReviews
  return (
    <Group
      card={card}
      label={
        pr.reviewers.length ? (
          <FormattedMessage id="codeReview.reviewers" defaultMessage="Reviewers" />
        ) : (
          <FormattedMessage id="codeReview.reviewers.none" defaultMessage="No reviewers" />
        )
      }
      action={canAsk && <RequestReview pr={pr} write={write} row={false} />}
    >
      {pr.reviewers.map((reviewer) => (
        <div key={reviewer.login} className={ROW}>
          <PersonAvatar person={reviewer} />
          <span className="min-w-0 flex-1 truncate">{reviewer.login}</span>
          <ReviewerState
            state={reviewer.state}
            label={
              reviewer.state
                ? intl.formatMessage(reviewStateMessages[reviewer.state])
                : intl.formatMessage({ id: 'codeReview.state.waiting', defaultMessage: 'Not reviewed yet' })
            }
          />
        </div>
      ))}
      {card &&
        (canAsk ? (
          <RequestReview pr={pr} write={write} row />
        ) : (
          !pr.reviewers.length && (
            <p className={cn(ROW, 'text-muted-foreground')}>
              <FormattedMessage id="codeReview.reviewers.none" defaultMessage="No reviewers" />
            </p>
          )
        ))}
    </Group>
  )
}

function ReviewerState({ state, label }: { state: PullReviewer['state']; label: string }) {
  if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') {
    return (
      <span role="img" aria-label={label} title={label}>
        <CheckIcon state={state === 'APPROVED' ? 'passed' : 'failed'} />
      </span>
    )
  }
  const Icon = state === 'COMMENTED' ? MessageSquare : Clock
  return (
    <span role="img" aria-label={label} title={label} className="shrink-0 text-muted-foreground">
      <Icon className="size-3.5" />
    </span>
  )
}

function RequestReview({ pr, write, row }: { pr: PullOverview; write: Write; row: boolean }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [asking, setAsking] = useState<string | null>(null)
  const words = useDebouncedValue(text.trim(), 250)
  const query = useReviewerChoices(pr.url, words, open)
  const label = intl.formatMessage({ id: 'codeReview.requestReview', defaultMessage: 'Request a review' })
  const people =
    query.data?.filter(
      (p) => p.login !== pr.author.login && !pr.reviewers.some((r) => r.login === p.login && !r.state),
    ) ?? []
  const request = async (login: string) => {
    setAsking(login)
    try {
      await write({ action: 'request-review', url: pr.url, login })
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : label)
    } finally {
      setAsking(null)
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {row ? (
          <button type="button" className={cn(ROW, ACTION)}>
            <Plus className="size-4 shrink-0 text-muted-foreground" />
            {label}
          </button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1.5 size-7 text-muted-foreground"
            aria-label={label}
            title={label}
          >
            <Plus className="size-4" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={row ? 'start' : 'end'} className="w-64 p-1.5">
        <SearchInput
          className="phone:h-10"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={label}
          placeholder={label}
        />
        <div className="code-scrollbar mt-1 max-h-64 overflow-y-auto">
          {query.isPending ? (
            <Loading className="py-4 text-xs" />
          ) : query.isError ? (
            <LoadFailed retry={query.refetch} />
          ) : !people.length ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              <FormattedMessage id="codeReview.requestReview.none" defaultMessage="Nobody to ask" />
            </p>
          ) : (
            people.map((person) => (
              <button
                key={person.login}
                type="button"
                disabled={!!asking}
                onClick={() => void request(person.login)}
                className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-row-hover phone:h-11 phone:text-sm"
              >
                <PersonAvatar person={person} />
                <span className="min-w-0 flex-1 truncate">{person.login}</span>
                {asking === person.login && <Loader2 className="size-3.5 animate-spin" />}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const CHECK_ORDER = ['failed', 'pending', 'cancelled', 'passed', 'skipped'] as const
const CHECKS_SHOWN = 5
const RAMP = [
  ['skipped', 'bg-muted-foreground/40'],
  ['cancelled', 'bg-muted-foreground/40'],
  ['passed', 'bg-accent-green'],
  ['pending', 'bg-accent-warm'],
  ['failed', 'bg-accent-red'],
] as const

function Checks({ runs, card }: { runs: readonly PullCheck[]; card: boolean }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const count = (state: PullCheck['state']) => runs.filter((run) => run.state === state).length
  const [failed, pending, cancelled, passed] = CHECK_ORDER.map(count)
  const sorted = [...runs].sort(
    (a, b) =>
      CHECK_ORDER.indexOf(a.state) - CHECK_ORDER.indexOf(b.state) || Number(!!b.startedAt) - Number(!!a.startedAt),
  )
  // The one that has been at it the longest.
  const since = runs.flatMap((run) => run.startedAt ?? []).sort()[0]
  const shown = all ? sorted : sorted.slice(0, CHECKS_SHOWN)
  const more = runs.length > CHECKS_SHOWN
  const note = {
    cancelled: intl.formatMessage({ id: 'codeReview.check.cancelled', defaultMessage: 'Cancelled' }),
    skipped: intl.formatMessage({ id: 'codeReview.check.skipped', defaultMessage: 'Skipped' }),
  }
  return (
    <Group card={card} label={<FormattedMessage id="codeReview.checks" defaultMessage="Checks" />}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(ROW, ACTION)}>
        <CheckIcon
          state={failed ? 'failed' : pending ? 'pending' : passed || !cancelled ? 'passed' : 'cancelled'}
          running={!!since}
          className="mx-px"
        />
        <span className="min-w-0 truncate">
          {failed ? (
            <FormattedMessage
              id="codeReview.checks.failed"
              defaultMessage="{count, plural, one {# check failed} other {# checks failed}}"
              values={{ count: failed }}
            />
          ) : pending ? (
            <>
              {card && (
                <>
                  <FormattedMessage id="codeReview.checks" defaultMessage="Checks" /> ·{' '}
                </>
              )}
              {since ? (
                <FormattedMessage id="codeReview.checks.running" defaultMessage="Running" />
              ) : (
                <FormattedMessage id="codeReview.checks.queued" defaultMessage="Queued" />
              )}
            </>
          ) : passed || !cancelled ? (
            <FormattedMessage
              id="codeReview.checks.passed"
              defaultMessage="{count, plural, one {# check passed} other {# checks passed}}"
              values={{ count: passed }}
            />
          ) : (
            <FormattedMessage
              id="codeReview.checks.cancelled"
              defaultMessage="{count, plural, one {# check cancelled} other {# checks cancelled}}"
              values={{ count: cancelled }}
            />
          )}
        </span>
        {since && <Stopwatch since={since} />}
        <ChevronDown
          className={cn('-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')}
        />
        <span aria-hidden className={cn('flex h-1 w-14 shrink-0 gap-0.5', !card && 'ml-auto')}>
          {RAMP.map(
            ([state, color]) =>
              count(state) > 0 && (
                <span
                  key={state}
                  className={cn('min-w-1 rounded-full', color)}
                  style={{ flex: `${count(state)} 1 0` }}
                />
              ),
          )}
        </span>
      </button>
      {open && (
        <ul>
          {shown.map((run, index) => (
            <Branch key={`${run.workflow}/${run.name}/${index}`} last={!more && index === shown.length - 1}>
              <button
                type="button"
                disabled={!run.url?.startsWith('https://')}
                onClick={() => run.url && openExternalUrl(run.url)}
                title={run.workflow ? `${run.workflow} / ${run.name}` : run.name}
                className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left enabled:hover:bg-row-hover phone:h-10"
              >
                <CheckIcon state={run.state} running={!!run.startedAt} />
                <span className="min-w-0 truncate text-foreground/90">{run.name}</span>
                {(run.state === 'cancelled' || run.state === 'skipped') && (
                  <span className="shrink-0 text-muted-foreground">{note[run.state]}</span>
                )}
              </button>
            </Branch>
          ))}
          {more && (
            <Branch last>
              <button
                type="button"
                aria-expanded={all}
                onClick={() => setAll(!all)}
                className="flex h-7 items-center rounded-lg px-1.5 text-muted-foreground hover:bg-row-hover hover:text-foreground phone:h-10"
              >
                {all ? (
                  <FormattedMessage id="codeReview.showLess" defaultMessage="Show less" />
                ) : (
                  <FormattedMessage id="codeReview.showMore" defaultMessage="Show more" />
                )}
              </button>
            </Branch>
          )}
        </ul>
      )}
    </Group>
  )
}

/** A row hanging off the line that comes down from the summary's icon. */
function Branch({ last, children }: { last: boolean; children: ReactNode }) {
  return (
    <li
      className={cn(
        'relative flex min-w-0 pl-[22px]',
        'before:absolute before:left-2 before:top-0 before:border-border/60',
        last
          ? 'before:h-3.5 before:w-3 before:rounded-bl-md before:border-b before:border-l phone:before:h-5'
          : 'before:h-full before:border-l',
        !last &&
          'after:absolute after:left-2 after:top-3.5 after:w-3 after:border-t after:border-border/60 phone:after:top-5',
      )}
    >
      {children}
    </li>
  )
}

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, defineMessages, useIntl } from 'react-intl'
import { motion, useTransform, type MotionValue } from 'motion/react'
import { ArrowRight, ArrowUp, ChevronDown, GitCommitHorizontal, GitPullRequest, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { PullOverview, PullPerson, PullWrite } from '@shared/code-review'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { CheckIcon, PersonAvatar, PullIcon, PullMarkdown, repoName } from './parts'
import { PullFacts } from './PullFacts'
import { timelineOf, type Commit, type TimelineEntry } from './timeline'
import { useMutation } from '@tanstack/react-query'

type Write = (input: PullWrite) => Promise<unknown>

/** The column of facts beside the text, with the gap before it. */
export const FACTS_WIDTH = 272
const TEXT_WIDTH = 768

/** `aside`: how much of the facts' column there is, 0 to 1. The rest of them is in the card above the text. */
export function PullOverviewPane({
  pr,
  write,
  column,
  aside,
}: {
  pr: PullOverview
  write: Write
  column: boolean
  aside: MotionValue<number>
}) {
  const maxWidth = useTransform(aside, (part) => TEXT_WIDTH + FACTS_WIDTH * part)
  const width = useTransform(aside, (part) => FACTS_WIDTH * part)
  const cardRows = useTransform(aside, (part) => `${1 - part}fr`)
  const cardOpacity = useTransform(aside, (part) => 1 - part)
  return (
    <div className="code-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable_both-edges]">
      <motion.div style={{ maxWidth }} className="mx-auto flex w-full px-6 pb-24 pt-16">
        <div className="min-w-0 flex-1">
          {/* Both are always there, so that one can turn into the other. */}
          <PullText
            pr={pr}
            write={write}
            facts={
              <motion.div inert={column} style={{ gridTemplateRows: cardRows, opacity: cardOpacity }} className="grid">
                <div className="min-h-0 overflow-hidden">
                  <div className="pb-7">
                    <PullFacts card pr={pr} write={write} />
                  </div>
                </div>
              </motion.div>
            }
          />
        </div>
        <motion.aside inert={!column} style={{ width, opacity: aside }} className="shrink-0">
          <div className="sticky top-16 ml-10 w-[232px]">
            <PullFacts card={false} pr={pr} write={write} />
          </div>
        </motion.aside>
      </motion.div>
    </div>
  )
}

/** The title, then `facts`, then what was written about it. */
export function PullText({ pr, write, facts }: { pr: PullOverview; write: Write; facts: ReactNode }) {
  return (
    <>
      <header className="mb-7 phone:mb-5">
        <h2 className="text-balance break-words text-xl font-semibold leading-7 tracking-tight">{pr.title}</h2>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
          <PersonAvatar person={pr.author} />
          <span className="text-foreground/85">{pr.author.login}</span>
          <span aria-hidden>·</span>
          <span
            className="flex min-w-0 items-center gap-1.5"
            title={`${pr.repo}: ${pr.headRefName} → ${pr.baseRefName}`}
          >
            <span className="truncate">{pr.headRefName}</span>
            <ArrowRight className="size-3.5 shrink-0" />
            <span className="truncate">{pr.baseRefName}</span>
            {/* The phone has the repository in its top bar. */}
            <span className="truncate phone:hidden">({repoName(pr.repo)})</span>
          </span>
          <span aria-hidden>·</span>
          <Time at={pr.createdAt} />
        </div>
      </header>
      {facts}
      <Section title={<FormattedMessage id="codeReview.description" defaultMessage="Description" />}>
        {pr.body.replace(/<!--[\s\S]*?-->/g, '').trim() ? (
          <Clamped>
            <PullMarkdown>{pr.body}</PullMarkdown>
          </Clamped>
        ) : (
          <p className="text-sm text-muted-foreground">
            <FormattedMessage id="codeReview.noDescription" defaultMessage="No description." />
          </p>
        )}
      </Section>
      <Section title={<FormattedMessage id="codeReview.activity" defaultMessage="Activity" />}>
        <CommentBox url={pr.url} viewer={pr.viewer} write={write} />
        <Timeline pr={pr} />
      </Section>
    </>
  )
}

function Time({ at }: { at: string }) {
  const relativeTime = useRelativeTime()
  return (
    <time dateTime={at} title={new Date(at).toLocaleString()} className="shrink-0 text-muted-foreground">
      {relativeTime(Date.parse(at))}
    </time>
  )
}

/** A part of the page under a heading that folds it. */
function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <section className="mb-9 phone:mb-6">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-1.5 mb-2 flex h-7 items-center gap-1.5 rounded-lg pl-1.5 pr-2.5 text-sm font-medium hover:bg-row-hover phone:mb-0.5 phone:h-11 phone:text-[15px]"
        >
          <ChevronDown className={cn('size-3.5 text-muted-foreground transition-transform', !open && '-rotate-90')} />
          {title}
        </button>
      </h3>
      {open && children}
    </section>
  )
}

const CLAMP = 380

/** Long text shows its beginning, so what comes after it is within reach. */
function Clamped({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (!body.current) return
    const observer = new ResizeObserver(([{ contentRect }]) => {
      // Hidden has no size; it stays cut off, so that it does not show in full on coming back.
      // Cutting off only a line or two is not worth a button.
      if (contentRect.width) setTall(contentRect.height > CLAMP * 1.25)
    })
    observer.observe(body.current)
    return () => observer.disconnect()
  }, [])
  const cut = tall && !open
  return (
    <>
      <div
        style={cut ? { maxHeight: CLAMP } : undefined}
        className={cn(
          cut && 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-4rem),transparent)]',
        )}
      >
        <div ref={body} className="flow-root">
          {children}
        </div>
      </div>
      {tall && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-2 mt-1.5 flex h-7 items-center gap-1 rounded-lg px-2 text-[13px] text-muted-foreground hover:bg-row-hover hover:text-foreground phone:mt-0 phone:h-11 phone:text-sm"
        >
          {open ? (
            <FormattedMessage id="codeReview.showLess" defaultMessage="Show less" />
          ) : (
            <FormattedMessage id="codeReview.showMore" defaultMessage="Show more" />
          )}
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </button>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------

const eventMessages = defineMessages({
  merged: { id: 'codeReview.event.merged', defaultMessage: '{name} merged this' },
  closed: { id: 'codeReview.event.closed', defaultMessage: '{name} closed this' },
  reopened: { id: 'codeReview.event.reopened', defaultMessage: '{name} reopened this' },
  ready: { id: 'codeReview.event.ready', defaultMessage: '{name} marked this ready for review' },
  'force-pushed': { id: 'codeReview.event.forcePushed', defaultMessage: '{name} force-pushed the branch' },
})
const reviewMessages = defineMessages({
  APPROVED: { id: 'codeReview.event.approved', defaultMessage: '{name} approved' },
  CHANGES_REQUESTED: { id: 'codeReview.event.changesRequested', defaultMessage: '{name} requested changes' },
  COMMENTED: { id: 'codeReview.event.reviewed', defaultMessage: '{name} reviewed' },
  DISMISSED: { id: 'codeReview.event.dismissed', defaultMessage: '{name}’s review was dismissed' },
  PENDING: { id: 'codeReview.event.reviewed', defaultMessage: '{name} reviewed' },
})

function Timeline({ pr }: { pr: PullOverview }) {
  const entries = useMemo(() => timelineOf(pr.activity), [pr.activity])
  const name = (
    <span key="name" className="font-medium">
      {pr.author.login}
    </span>
  )
  return (
    <ol className="text-[13px]">
      {entries.map((entry) => (
        <EntryRow key={entry.id} entry={entry} />
      ))}
      <Step last icon={<GitPullRequest className="size-3.5" />}>
        {pr.activityTruncated ? (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground hover:underline"
            onClick={() => openExternalUrl(pr.url)}
          >
            <FormattedMessage id="codeReview.olderActivity" defaultMessage="See older activity on GitHub" />
          </button>
        ) : (
          <StepText time={pr.createdAt}>
            <FormattedMessage
              id="codeReview.event.opened"
              defaultMessage="{name} opened this pull request"
              values={{ name }}
            />
          </StepText>
        )}
      </Step>
    </ol>
  )
}

/** One entry on the line that runs down from the comment box. */
function Step({ icon, last, children }: { icon: ReactNode; last?: boolean; children: ReactNode }) {
  return (
    <li
      className={cn(
        'relative pl-11 pt-4 before:absolute before:left-[23px] before:top-0 before:border-l before:border-border/60',
        last ? 'before:h-4' : 'before:h-full',
      )}
    >
      <span className="absolute left-3 top-4 flex size-6 items-center justify-center rounded-full bg-background text-muted-foreground">
        {icon}
      </span>
      <div className="min-h-6 min-w-0 leading-6">{children}</div>
    </li>
  )
}

const StepText = ({ time, children }: { time: string; children: ReactNode }) => (
  <div className="flex min-w-0 items-center gap-1.5">
    <span className="min-w-0 truncate">{children}</span>
    <span aria-hidden className="text-muted-foreground">
      ·
    </span>
    <Time at={time} />
  </div>
)

function EntryRow({ entry }: { entry: TimelineEntry }) {
  const intl = useIntl()
  if (entry.kind === 'commits') return <Commits commits={entry.commits} />
  const name = (
    <span key="name" className="font-medium">
      {entry.author.login}
    </span>
  )
  if (entry.kind === 'event')
    return (
      <Step
        icon={
          entry.event === 'merged' ? (
            <PullIcon state="MERGED" isDraft={false} className="size-3.5" />
          ) : entry.event === 'closed' ? (
            <PullIcon state="CLOSED" isDraft={false} className="size-3.5" />
          ) : (
            <GitPullRequest className="size-3.5" />
          )
        }
      >
        <StepText time={entry.at}>{intl.formatMessage(eventMessages[entry.event], { name })}</StepText>
      </Step>
    )
  const verdict =
    entry.kind === 'review' &&
    (entry.state === 'APPROVED' ? 'passed' : entry.state === 'CHANGES_REQUESTED' ? 'failed' : null)
  return (
    <Step icon={verdict ? <CheckIcon state={verdict} /> : <PersonAvatar person={entry.author} />}>
      <StepText time={entry.at}>
        {entry.kind === 'comment' ? (
          <FormattedMessage id="codeReview.event.commented" defaultMessage="{name} commented" values={{ name }} />
        ) : (
          intl.formatMessage(reviewMessages[entry.state], { name })
        )}
        {entry.kind === 'review' && entry.comments > 0 && (
          <span className="text-muted-foreground">
            {' '}
            ·{' '}
            <FormattedMessage
              id="codeReview.lineComments"
              defaultMessage="{count, plural, one {# comment on the code} other {# comments on the code}}"
              values={{ count: entry.comments }}
            />
          </span>
        )}
      </StepText>
      {entry.body && (
        <div className="mt-1.5 rounded-xl border border-border/50 px-3.5 py-2 dark:border-border/35">
          <Clamped>
            <PullMarkdown>{entry.body}</PullMarkdown>
          </Clamped>
        </div>
      )}
    </Step>
  )
}

function Commits({ commits }: { commits: readonly Commit[] }) {
  const [open, setOpen] = useState(false)
  const icon = <GitCommitHorizontal className="size-4" />
  if (commits.length === 1)
    return (
      <Step icon={icon}>
        <CommitLine commit={commits[0]} />
      </Step>
    )
  return (
    <Step icon={icon}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 hover:underline"
      >
        <FormattedMessage
          id="codeReview.commits"
          defaultMessage="{count, plural, one {# commit} other {# commits}}"
          values={{ count: commits.length }}
        />
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <Time at={commits[0].at} />
        <ChevronDown className={cn('size-3.5 text-muted-foreground transition-transform', !open && '-rotate-90')} />
      </button>
      {open && (
        <ul className="mt-1 space-y-1">
          {commits.map((commit) => (
            <li key={commit.id}>
              <CommitLine commit={commit} />
            </li>
          ))}
        </ul>
      )}
    </Step>
  )
}

const CommitLine = ({ commit }: { commit: Commit }) => (
  <StepText time={commit.at}>
    <button
      type="button"
      className="max-w-full truncate align-bottom hover:underline"
      title={`${commit.sha.slice(0, 7)} ${commit.message}`}
      onClick={() => openExternalUrl(commit.url)}
    >
      {commit.message}
    </button>
  </StepText>
)

/** Posts straight to the pull request, unlike comments on the code, which wait for the review. */
function CommentBox({ url, viewer, write }: { url: string; viewer: PullPerson; write: Write }) {
  const intl = useIntl()
  const [text, setText] = useState('')
  const label = intl.formatMessage({
    id: 'codeReview.comment.placeholder',
    defaultMessage: 'Leave a comment on GitHub',
  })
  const sendLabel = intl.formatMessage({ id: 'codeReview.comment.send', defaultMessage: 'Comment' })
  const { mutate: comment, isPending: busy } = useMutation({
    mutationFn: (body: string) => write({ action: 'comment', url, body }),
    onSuccess: () => setText(''),
    onError: (error) => toast.error(error.message || label),
  })
  const send = () => {
    if (text.trim() && !busy) comment(text.trim())
  }
  return (
    <div className="flex items-end gap-3 rounded-xl border border-border/60 py-2 pl-3 pr-2 transition-colors focus-within:bg-field dark:border-border/35">
      <PersonAvatar person={viewer} className="mb-1 size-6 phone:mb-2" />
      <textarea
        rows={1}
        value={text}
        aria-label={label}
        placeholder={label}
        onChange={(e) => setText(e.target.value)}
        className="field-sizing-content max-h-60 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm leading-5 outline-none placeholder:text-muted-foreground/70 phone:py-2 phone:text-base"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
      />
      <button
        type="button"
        aria-label={sendLabel}
        title={`${sendLabel} (⌘↩)`}
        disabled={!text.trim() || busy}
        onClick={send}
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground phone:size-10 text-background transition-opacity hover:opacity-85 disabled:bg-muted-foreground/30 disabled:opacity-100"
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
      </button>
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Check, ChevronRight, Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import type { DiffSide, PullThread, PullWrite, ReviewFinding } from '@shared/code-review'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'
import { useCodeReviewStore, type DraftComment } from '@/stores/code-review-store'
import { findingComment, type ReviewCard } from './diff-model'
import { PersonAvatar, PullMarkdown } from './parts'
import { PriorityBadge } from './ReviewFindings'
import { useSyncedState } from '@/hooks/useSyncedState'
import { useMutation } from '@tanstack/react-query'

const SMALL = 'h-7 gap-1.5 px-2.5 text-xs phone:h-10 phone:px-3 phone:text-sm'

export interface CardActions {
  url: string
  head: string
  /** Whether GitHub takes a comment on these lines. */
  canComment: (at: { path: string; side: DiffSide; line: number; startLine?: number }) => boolean
  /** Puts a question about them to the AI, where there is one. */
  ask?: (at: { path: string; side: DiffSide; line: number; startLine?: number }, question: string) => void
  write: (input: PullWrite) => Promise<unknown>
}

export function DiffCard({ card, actions }: { card: ReviewCard; actions: CardActions }) {
  if (card.kind === 'thread') return <ThreadCard thread={card.thread} actions={actions} />
  if (card.kind === 'draft') return <DraftCard draft={card.draft} actions={actions} />
  return <FindingCard finding={card.finding} outdated={card.outdated} actions={actions} />
}

function CardShell({ children, className }: { children: ReactNode; className?: string }) {
  // The diff under it selects lines on press and hover; keep what happens here to the card.
  return (
    <div
      className={cn(
        'w-full max-w-2xl min-w-0 rounded-xl border border-border/60 bg-popover p-3 font-sans text-sm shadow-card dark:border-border/35',
        className,
      )}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

function LineLabel({ at }: { at: { line: number | null; startLine?: number | null } }) {
  if (at.line === null) return null
  return (
    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {at.startLine && at.startLine !== at.line ? (
        <FormattedMessage
          id="codeReview.lines"
          defaultMessage="Lines {first}–{last}"
          values={{ first: at.startLine, last: at.line }}
        />
      ) : (
        <FormattedMessage id="codeReview.line" defaultMessage="Line {line}" values={{ line: at.line }} />
      )}
    </span>
  )
}

function useSubmitOnEnter(submit: () => void, cancel?: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submit()
    }
    if (e.key === 'Escape' && cancel) {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  }
}

/** A conversation that is on GitHub. */
function ThreadCard({ thread, actions }: { thread: PullThread; actions: CardActions }) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const [open, setOpen] = useSyncedState(!thread.isResolved)
  const [reply, setReply] = useState('')
  const write = useMutation({
    mutationFn: ({ input }: { kind: 'reply' | 'resolve'; input: PullWrite }) => actions.write(input),
    onSuccess: (_, { kind }) => {
      if (kind === 'reply') setReply('')
    },
    onError: (error) =>
      toast.error(
        error.message ||
          intl.formatMessage({ id: 'codeReview.writeFailed', defaultMessage: 'GitHub did not accept this' }),
      ),
  })
  const busy = write.isPending ? write.variables.kind : null
  const run = (kind: 'reply' | 'resolve', input: PullWrite) => write.mutate({ kind, input })
  const send = () => {
    if (reply.trim() && !busy)
      run('reply', { action: 'reply', url: actions.url, threadId: thread.id, body: reply.trim() })
  }
  const onKeyDown = useSubmitOnEnter(send)
  const first = thread.comments[0]
  if (!open)
    return (
      <CardShell className="p-0">
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-muted-foreground hover:bg-row-hover"
          onClick={() => setOpen(true)}
        >
          <Check className="size-3.5 shrink-0 text-status-ok" />
          <span className="shrink-0">
            <FormattedMessage id="codeReview.thread.resolved" defaultMessage="Resolved" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {first.author.login}: {first.body}
          </span>
          <ChevronRight className="size-3.5 shrink-0" />
        </button>
      </CardShell>
    )
  const canToggle = thread.isResolved ? thread.canUnresolve : thread.canResolve
  return (
    <CardShell>
      <div className="space-y-3">
        {thread.comments.map((comment, index) => (
          <div key={comment.id} className="flex gap-2">
            <PersonAvatar person={comment.author} className="mt-px" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground">{comment.author.login}</span>
                <span className="shrink-0">{relativeTime(Date.parse(comment.at), { compact: true })}</span>
                {index === 0 && (
                  <span className="ml-auto flex items-center gap-1.5">
                    {thread.isOutdated && (
                      <FormattedMessage id="codeReview.thread.outdated" defaultMessage="Outdated" />
                    )}
                    <LineLabel at={thread} />
                  </span>
                )}
              </div>
              <PullMarkdown>{comment.body}</PullMarkdown>
            </div>
          </div>
        ))}
      </div>
      {thread.canReply && (
        <Textarea
          rows={1}
          className="mt-3 min-h-9 text-sm"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label={intl.formatMessage({ id: 'codeReview.thread.reply', defaultMessage: 'Reply' })}
          placeholder={intl.formatMessage({
            id: 'codeReview.thread.replyPlaceholder',
            defaultMessage: 'Reply on GitHub',
          })}
        />
      )}
      <div className="mt-2 flex items-center justify-end gap-2">
        {canToggle && (
          <Button
            variant="ghost"
            size="sm"
            className={SMALL}
            disabled={!!busy}
            onClick={() =>
              run('resolve', {
                action: 'resolve',
                url: actions.url,
                threadId: thread.id,
                resolved: !thread.isResolved,
              })
            }
          >
            {busy === 'resolve' && <Loader2 className="size-3.5 animate-spin" />}
            {thread.isResolved ? (
              <FormattedMessage id="codeReview.thread.unresolve" defaultMessage="Reopen" />
            ) : (
              <FormattedMessage id="codeReview.thread.resolve" defaultMessage="Resolve" />
            )}
          </Button>
        )}
        {reply.trim() && (
          <Button variant="secondary" size="sm" className={SMALL} disabled={!!busy} onClick={send}>
            {busy === 'reply' && <Loader2 className="size-3.5 animate-spin" />}
            <FormattedMessage id="codeReview.thread.reply" defaultMessage="Reply" />
          </Button>
        )}
      </div>
    </CardShell>
  )
}

/** The user's own comment, before it is sent. */
function DraftCard({ draft, actions }: { draft: DraftComment; actions: CardActions }) {
  const intl = useIntl()
  const updateDraft = useCodeReviewStore((s) => s.updateDraft)
  const removeDrafts = useCodeReviewStore((s) => s.removeDrafts)
  const input = useRef<HTMLTextAreaElement>(null)
  const { url } = actions
  const text = draft.editing
  const editing = text !== undefined
  const allowed = actions.canComment(draft)
  // Only when it opens: a card scrolled back into view must not take the caret.
  const isNew = useRef(text === '')
  useEffect(() => {
    if (isNew.current) input.current?.focus({ preventScroll: true })
  }, [])
  const save = () => {
    if (text?.trim() && allowed) updateDraft(url, draft.id, { body: text.trim(), editing: undefined })
  }
  const cancel = () => (draft.body ? updateDraft(url, draft.id, { editing: undefined }) : removeDrafts(url, [draft.id]))
  const onKeyDown = useSubmitOnEnter(save, cancel)
  if (!editing)
    return (
      <CardShell>
        <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="rounded bg-status-warn/10 px-1 text-[11px] font-medium leading-4 text-status-warn">
            <FormattedMessage id="codeReview.draft.pending" defaultMessage="Pending" />
          </span>
          {!allowed ? (
            <FormattedMessage
              id="codeReview.draft.gone"
              defaultMessage="This line is no longer in the diff, so it won’t be sent"
            />
          ) : draft.head !== actions.head ? (
            <FormattedMessage id="codeReview.draft.older" defaultMessage="Written before the latest push" />
          ) : (
            <FormattedMessage id="codeReview.draft.unsent" defaultMessage="Sent when you submit the review" />
          )}
          <span className="ml-auto">
            <LineLabel at={draft} />
          </span>
        </div>
        <PullMarkdown>{draft.body}</PullMarkdown>
        <div className="mt-2 flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" className={SMALL} onClick={() => removeDrafts(url, [draft.id])}>
            <FormattedMessage id="common.delete" defaultMessage="Delete" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={SMALL}
            onClick={() => updateDraft(url, draft.id, { editing: draft.body })}
          >
            <FormattedMessage id="common.edit" defaultMessage="Edit" />
          </Button>
        </div>
      </CardShell>
    )
  return (
    <CardShell>
      <Textarea
        ref={input}
        rows={3}
        className="min-h-16 text-sm"
        value={text}
        onKeyDown={onKeyDown}
        onChange={(e) => updateDraft(url, draft.id, { editing: e.target.value })}
        aria-label={intl.formatMessage({ id: 'codeReview.draft.label', defaultMessage: 'Comment on this line' })}
        placeholder={intl.formatMessage({
          id: 'codeReview.draft.placeholder',
          defaultMessage: 'Leave a comment, or ask the AI about this code',
        })}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {allowed ? (
            <LineLabel at={draft} />
          ) : (
            <FormattedMessage
              id="codeReview.draft.outside"
              defaultMessage="GitHub only takes comments on lines the diff shows"
            />
          )}
        </span>
        <Button variant="ghost" size="sm" className={SMALL} onClick={cancel}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        {actions.ask && !draft.body && (
          <Button
            variant="ghost"
            size="sm"
            className={SMALL}
            disabled={!text.trim()}
            onClick={() => {
              actions.ask?.(draft, text.trim())
              removeDrafts(url, [draft.id])
            }}
          >
            <FormattedMessage id="codeReview.askAi" defaultMessage="Ask AI" />
          </Button>
        )}
        <Button variant="secondary" size="sm" className={SMALL} disabled={!text.trim() || !allowed} onClick={save}>
          {draft.body ? (
            <FormattedMessage id="common.save" defaultMessage="Save" />
          ) : (
            <FormattedMessage id="codeReview.addToReview" defaultMessage="Add to review" />
          )}
        </Button>
      </div>
    </CardShell>
  )
}

/** Something the AI found. Nobody else sees it unless it is added to the review. */
function FindingCard({
  finding,
  outdated,
  actions,
}: {
  finding: ReviewFinding
  outdated: boolean
  actions: CardActions
}) {
  const intl = useIntl()
  const { url } = actions
  const addDraft = useCodeReviewStore((s) => s.addDraft)
  const dismiss = useCodeReviewStore((s) => s.dismiss)
  const add = () => {
    addDraft(url, {
      id: crypto.randomUUID(),
      head: actions.head,
      path: finding.path,
      line: finding.line,
      side: finding.side,
      body: findingComment(finding),
      ...(finding.startLine && actions.canComment(finding) && { startLine: finding.startLine }),
    })
    dismiss(url, finding.id)
  }
  // Its own range may reach past the diff; its last line decides.
  const allowed = actions.canComment({ path: finding.path, side: finding.side, line: finding.line })
  return (
    <CardShell>
      <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <PriorityBadge priority={finding.priority} />
        <Lock className="size-3" />
        <FormattedMessage id="codeReview.finding.private" defaultMessage="Only you can see this" />
        {outdated && (
          <span>
            · <FormattedMessage id="codeReview.finding.older" defaultMessage="From an earlier version" />
          </span>
        )}
        <span className="ml-auto">
          <LineLabel at={finding} />
        </span>
      </div>
      <p className="break-words font-medium">{finding.title}</p>
      <PullMarkdown>{finding.body}</PullMarkdown>
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" className={SMALL} onClick={() => dismiss(url, finding.id)}>
          <FormattedMessage id="codeReview.finding.dismiss" defaultMessage="Dismiss" />
        </Button>
        {actions.ask && (
          <Button
            variant="ghost"
            size="sm"
            className={SMALL}
            onClick={() =>
              actions.ask?.(
                finding,
                intl.formatMessage(
                  { id: 'codeReview.finding.question', defaultMessage: 'Explain this finding in more detail: {title}' },
                  { title: finding.title },
                ),
              )
            }
          >
            <FormattedMessage id="codeReview.askAi" defaultMessage="Ask AI" />
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          className={SMALL}
          disabled={!allowed}
          onClick={add}
          title={
            allowed
              ? undefined
              : intl.formatMessage({
                  id: 'codeReview.draft.outside',
                  defaultMessage: 'GitHub only takes comments on lines the diff shows',
                })
          }
        >
          <FormattedMessage id="codeReview.addToReview" defaultMessage="Add to review" />
        </Button>
      </div>
    </CardShell>
  )
}

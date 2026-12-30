import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { MergeMethod, PullOverview, PullWrite, ReviewEvent } from '@shared/code-review'
import { Button } from '@/components/ui/button'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import { useCodeReviewStore, usePullState, type DraftComment } from '@/stores/code-review-store'
import { mergeMethodMessages } from './merge-messages'
import { useMutation } from '@tanstack/react-query'

interface DialogProps {
  open: boolean
  pr: PullOverview
  /** The version on screen. The server refuses when GitHub has a newer one. */
  head: string
  write: (input: PullWrite) => Promise<unknown>
  onClose: () => void
}

/** Runs one write and keeps the dialog open with GitHub's answer when it is refused. */
function useDialogWrite({ write, onClose }: Pick<DialogProps, 'write' | 'onClose'>) {
  const {
    mutate,
    reset,
    error,
    isPending: busy,
  } = useMutation({
    mutationFn: ({ input }: { input: PullWrite; done: () => void }) => write(input),
    onSuccess: (_, { done }) => {
      done()
      onClose()
    },
  })
  const run = (input: PullWrite, done: () => void) => mutate({ input, done })
  const close = () => {
    if (busy) return
    reset()
    onClose()
  }
  return { busy, error: error?.message, run, close }
}

export function SubmitReviewDialog({
  open,
  pr,
  head,
  comments,
  left,
  write,
  onClose,
}: DialogProps & {
  comments: readonly DraftComment[]
  /** Comments whose lines are gone from the diff; they stay behind. */
  left: number
}) {
  const intl = useIntl()
  const { summary } = usePullState(pr.url)
  const setSummary = useCodeReviewStore((s) => s.setSummary)
  const removeDrafts = useCodeReviewStore((s) => s.removeDrafts)
  const { busy, error, run, close } = useDialogWrite({ write, onClose })
  // GitHub takes neither on one's own pull request, nor on one that is closed.
  const onlyComment = pr.viewer.isAuthor || pr.state !== 'OPEN'
  const [verdict, setVerdict] = useState<ReviewEvent>('APPROVE')
  const event = onlyComment ? 'COMMENT' : verdict
  const text = summary.trim()
  const complete = event === 'APPROVE' || !!text || (event === 'COMMENT' && comments.length > 0)
  const label = intl.formatMessage({ id: 'codeReview.submit.summary', defaultMessage: 'Summary' })
  const submit = () =>
    run(
      {
        action: 'review',
        url: pr.url,
        head,
        event,
        body: text,
        comments: comments.map(({ path, line, startLine, side, body }) => ({
          path,
          line,
          side,
          body,
          ...(startLine && { startLine }),
        })),
      },
      () => {
        removeDrafts(
          pr.url,
          comments.map((c) => c.id),
        )
        setSummary(pr.url, '')
        toast.success(intl.formatMessage({ id: 'codeReview.submit.done', defaultMessage: 'Review submitted' }))
      },
    )
  return (
    <ResponsiveDialog open={open} closeButton className="" onClose={close}>
      <DialogHeader>
        <DialogTitle>
          <FormattedMessage id="codeReview.submit" defaultMessage="Submit review" />
        </DialogTitle>
        <DialogDescription>
          <FormattedMessage
            id="codeReview.submit.about"
            defaultMessage="Posted to {name} as you, {count, plural, =0 {without comments on the code} one {with # comment on the code} other {with # comments on the code}}."
            values={{ name: `${pr.repo}#${pr.number}`, count: comments.length }}
          />
        </DialogDescription>
      </DialogHeader>
      {!onlyComment && (
        <SegmentedControl<ReviewEvent>
          className="w-full"
          value={event}
          onValueChange={setVerdict}
          disabled={busy}
          aria-label={intl.formatMessage({ id: 'codeReview.submit.verdict', defaultMessage: 'Verdict' })}
          options={[
            {
              value: 'APPROVE',
              label: intl.formatMessage({ id: 'codeReview.verdict.approve', defaultMessage: 'Approve' }),
            },
            {
              value: 'REQUEST_CHANGES',
              label: intl.formatMessage({ id: 'codeReview.verdict.requestChanges', defaultMessage: 'Request changes' }),
            },
            {
              value: 'COMMENT',
              label: intl.formatMessage({ id: 'codeReview.verdict.comment', defaultMessage: 'Comment' }),
            },
          ]}
        />
      )}
      <Textarea
        rows={5}
        className="min-h-28 text-sm"
        value={summary}
        disabled={busy}
        aria-label={label}
        onChange={(e) => setSummary(pr.url, e.target.value)}
        placeholder={
          event === 'REQUEST_CHANGES'
            ? intl.formatMessage({ id: 'codeReview.submit.needed', defaultMessage: 'What needs to change' })
            : intl.formatMessage({ id: 'codeReview.submit.optional', defaultMessage: 'Summary (optional)' })
        }
      />
      {left > 0 && (
        <p className="text-xs text-status-warn">
          <FormattedMessage
            id="codeReview.submit.left"
            defaultMessage="{count, plural, one {# comment is on a line that left the diff and won’t be sent.} other {# comments are on lines that left the diff and won’t be sent.}}"
            values={{ count: left }}
          />
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-xs text-status-error">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" size="sm" className="h-8" disabled={busy} onClick={close}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button variant="secondary" size="sm" className="h-8 gap-1.5" disabled={busy || !complete} onClick={submit}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="codeReview.submit" defaultMessage="Submit review" />
        </Button>
      </DialogFooter>
    </ResponsiveDialog>
  )
}

export function MergeDialog({ open, pr, head, write, onClose }: DialogProps) {
  const intl = useIntl()
  const [method, setMethod] = useState<MergeMethod>(pr.mergeMethods[0] ?? 'merge')
  const { busy, error, run, close } = useDialogWrite({ write, onClose })
  return (
    <ResponsiveDialog open={open} closeButton className="" onClose={close}>
      <DialogHeader>
        <DialogTitle>
          <FormattedMessage id="codeReview.merge.title" defaultMessage="Merge pull request" />
        </DialogTitle>
        <DialogDescription className="break-words">
          <FormattedMessage
            id="codeReview.merge.about"
            defaultMessage="{name} at {commit} goes into {base}."
            values={{ name: `${pr.repo}#${pr.number}`, commit: head.slice(0, 7), base: pr.baseRefName }}
          />
        </DialogDescription>
      </DialogHeader>
      {pr.mergeMethods.length > 1 && (
        <SegmentedControl
          className="w-full"
          value={method}
          onValueChange={setMethod}
          disabled={busy}
          aria-label={intl.formatMessage({ id: 'codeReview.merge.method', defaultMessage: 'Merge method' })}
          options={pr.mergeMethods.map((value) => ({ value, label: intl.formatMessage(mergeMethodMessages[value]) }))}
        />
      )}
      {error && (
        <p role="alert" className="break-words text-xs text-status-error">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" size="sm" className="h-8" disabled={busy} onClick={close}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="h-8 gap-1.5"
          disabled={busy}
          onClick={() =>
            run({ action: 'merge', url: pr.url, head, method }, () =>
              toast.success(
                intl.formatMessage(
                  { id: 'codeReview.merge.done', defaultMessage: 'Merged #{number}' },
                  { number: pr.number },
                ),
              ),
            )
          }
        >
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="codeReview.merge" defaultMessage="Merge" />
        </Button>
      </DialogFooter>
    </ResponsiveDialog>
  )
}

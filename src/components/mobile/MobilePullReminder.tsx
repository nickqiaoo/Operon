import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { ChevronRight, GitPullRequest } from 'lucide-react'
import type { AuthorTurn } from '@shared/code-review'
import { FIRST } from '@/components/code-review/PullListPane'
import { repoName } from '@/components/code-review/parts'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { usePullList } from '@/lib/code-review-queries'
import { useReviewMachine } from './use-review-machine'

type Turn = 'review' | AuthorTurn

const TURNS: readonly Turn[] = ['review', 'conflicts', 'changes-requested', 'checks-failed', 'ready']
/** Of the only one there is. */
const labels = defineMessages({
  review: { id: 'codeReview.turn.review', defaultMessage: 'Review requested' },
  conflicts: { id: 'codeReview.turn.conflicts', defaultMessage: 'Has conflicts' },
  'changes-requested': { id: 'codeReview.state.changesRequested', defaultMessage: 'Changes requested' },
  'checks-failed': { id: 'codeReview.turn.checksFailed', defaultMessage: 'Checks failed' },
  ready: { id: 'codeReview.turn.ready', defaultMessage: 'Ready to merge' },
})
const counts = defineMessages({
  review: { id: 'codeReview.turn.review.count', defaultMessage: '{count, number} to review' },
  conflicts: { id: 'codeReview.turn.conflicts.count', defaultMessage: '{count, number} with conflicts' },
  'changes-requested': { id: 'codeReview.turn.changesRequested.count', defaultMessage: '{count, number} to change' },
  'checks-failed': { id: 'codeReview.turn.checksFailed.count', defaultMessage: '{count, number} with failed checks' },
  ready: { id: 'codeReview.turn.ready.count', defaultMessage: '{count, number} ready to merge' },
})

/**
 * On Focus, while pull requests wait for the user: others' for a review, their own for the
 * next step. One row for all of them, and not counted on the tab: those are work to get to,
 * while what Needs you is holding an agent up.
 */
export function MobilePullReminder({ active, onOpen }: { active: boolean; onOpen: (url?: string) => void }) {
  const { found } = useReviewMachine(active)
  return (
    found && (
      <ChatApiProvider nodeId={found.nodeId}>
        <Reminder active={active} onOpen={onOpen} />
      </ChatApiProvider>
    )
  )
}

function Reminder({ active, onOpen }: { active: boolean; onOpen: (url?: string) => void }) {
  const intl = useIntl()
  const review = usePullList('review', FIRST, active)
  const authored = usePullList('authored', FIRST, active)
  // Both first, so that the row does not change under a finger. One that failed is left out.
  if (review.isPending || authored.isPending) return null
  const own = authored.data?.items.filter((item) => item.authorTurn) ?? []
  const count = (turn: Turn) =>
    turn === 'review' ? (review.data?.total ?? 0) : own.filter((item) => item.authorTurn === turn).length
  const total = count('review') + own.length
  if (!total) return null
  const only = total === 1 ? (own[0] ?? review.data?.items[0]) : undefined
  return (
    <button
      type="button"
      onClick={() => onOpen(only?.url)}
      className="mt-3 flex min-h-mobile-row w-full items-center gap-3 rounded-xl bg-field px-3 py-2 text-left active:bg-field-hover"
    >
      <GitPullRequest className="size-5 shrink-0 text-status-ok" strokeWidth={1.75} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">
          {only ? (
            only.title
          ) : (
            <FormattedMessage
              id="codeReview.turn"
              defaultMessage="{count, plural, one {# pull request needs you} other {# pull requests need you}}"
              values={{ count: total }}
            />
          )}
        </span>
        <span className="block truncate text-[13px] text-muted-foreground">
          {only
            ? `${repoName(only.repo)} #${only.number} · ${intl.formatMessage(labels[only.authorTurn ?? 'review'])}`
            : TURNS.filter(count)
                .map((turn) => intl.formatMessage(counts[turn], { count: count(turn) }))
                .join(' · ')}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

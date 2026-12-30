import { useContext } from 'react'
import { ChevronRight, Files, GitMerge, GitPullRequest, MessagesSquare, SquarePen } from 'lucide-react'
import { FormattedMessage, defineMessages, useIntl, type IntlShape } from 'react-intl'
import type { WorkItem } from '@shared/coordinators'
import type { ThreadPull } from '@shared/project-delivery'
import { ProjectThreads } from './project-thread-context'

const pullMessages = defineMessages({
  unavailable: { id: 'project.pull.statusUnavailable', defaultMessage: 'Status unavailable' },
  view: { id: 'project.pull.view', defaultMessage: 'View PR' },
  merged: { id: 'project.pull.merged', defaultMessage: 'Merged' },
  closed: { id: 'project.pull.closed', defaultMessage: 'Closed' },
  open: { id: 'project.pull.open', defaultMessage: 'Open' },
  draft: { id: 'project.pull.draft', defaultMessage: 'Draft' },
  approved: { id: 'project.pull.approved', defaultMessage: 'Approved' },
  changesRequested: { id: 'project.pull.changesRequested', defaultMessage: 'Changes requested' },
  checksFailed: { id: 'project.pull.checksFailed', defaultMessage: 'Checks failed' },
  checksPending: { id: 'project.pull.checksPending', defaultMessage: 'Checks pending' },
  checksPassed: { id: 'project.pull.checksPassed', defaultMessage: 'Checks passed' },
  autoMerge: { id: 'project.pull.autoMerge', defaultMessage: 'Auto-merge' },
  refreshFailed: { id: 'project.pull.refreshFailed', defaultMessage: 'Refresh failed' },
})

export function pullLabel(intl: IntlShape, pull: ThreadPull) {
  const m = (key: keyof typeof pullMessages) => intl.formatMessage(pullMessages[key])
  const p = pull.snapshot
  if (!p) return m(pull.unavailable ? 'unavailable' : 'view')
  if (p.state !== 'OPEN') return m(p.state === 'MERGED' ? 'merged' : 'closed')
  const checks = p.checks.failed.length
    ? m('checksFailed')
    : p.checks.pending
      ? m('checksPending')
      : p.checks.passed
        ? m('checksPassed')
        : ''
  const review = p.isDraft
    ? m('draft')
    : p.reviewDecision === 'APPROVED'
      ? m('approved')
      : p.reviewDecision === 'CHANGES_REQUESTED'
        ? m('changesRequested')
        : m('open')
  return [review, checks, p.autoMerge && m('autoMerge'), pull.unavailable && m('refreshFailed')]
    .filter(Boolean)
    .join(' · ')
}

export function pullName(url: string) {
  return url.replace('https://github.com/', '').replace('/pull/', '#')
}

export function DeliveryLinks({ item, compact = false }: { item: WorkItem; compact?: boolean }) {
  const intl = useIntl()
  const project = useContext(ProjectThreads)
  const { linkId, pulls, changes } = item
  if (!project?.openDelivery || !linkId || (!pulls?.length && !changes)) return null
  return (
    <div className={compact ? 'ml-8 flex flex-wrap gap-1 pb-2' : 'flex flex-wrap gap-1.5'}>
      {pulls?.map((pull) => {
        const p = pull.snapshot
        const Icon = p?.state === 'MERGED' ? GitMerge : GitPullRequest
        return (
          <button
            type="button"
            key={pull.url}
            onClick={() => project.openDelivery?.(linkId, pull.url)}
            title={[pullName(pull.url), p?.title, p && new Date(p.fetchedAt).toLocaleString()]
              .filter(Boolean)
              .join(' · ')}
            className="flex max-w-full items-center gap-1.5 rounded-md bg-muted/70 px-2 py-1 text-left text-xs hover:bg-muted"
          >
            <Icon
              className={
                p?.state === 'MERGED' ? 'size-3.5 shrink-0 text-violet-500' : 'size-3.5 shrink-0 text-status-ok'
              }
            />
            <span className="truncate">{compact ? '#' + pull.url.split('/').pop() : pullName(pull.url)}</span>
            <span className="truncate text-muted-foreground">{pullLabel(intl, pull)}</span>
          </button>
        )
      })}
      {changes && (
        <button
          type="button"
          onClick={() => project.openDelivery?.(linkId)}
          className="flex items-center gap-1.5 rounded-md bg-muted/70 px-2 py-1 text-xs hover:bg-muted"
        >
          <Files className="size-3.5" />
          <FormattedMessage
            id="project.viewDiffFiles"
            defaultMessage="View diff · {count, plural, one {# file} other {# files}}"
            values={{ count: changes.count }}
          />
          <span className="text-status-ok">+{changes.additions}</span>
          <span className="text-status-error">−{changes.deletions}</span>
        </button>
      )}
    </div>
  )
}

export function ReportDeliveries({ links }: { links: unknown }) {
  const project = useContext(ProjectThreads)
  if (!project?.openDelivery || !Array.isArray(links)) return null
  return project.items.map(({ linkId, changes, pulls, chat, title }) => {
    if (!linkId || !links.includes(linkId) || (!pulls?.length && !changes)) return null
    return (
      <div
        key={linkId}
        className="not-prose mt-3 w-full max-w-xl divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-popover/90 text-sm shadow-input dark:bg-popover/75"
      >
        {changes && (
          <button
            type="button"
            onClick={() => project.openDelivery?.(linkId)}
            className="flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-row-hover"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
              <SquarePen className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                <FormattedMessage
                  id="editor.turnDiff.edited"
                  defaultMessage="{count, plural, one {Edited # file} other {Edited # files}}"
                  values={{ count: changes.count }}
                />
              </span>
              <span className="flex gap-1.5 text-xs tabular-nums">
                <span className="text-diff-add">+{changes.additions}</span>
                <span className="text-diff-remove">−{changes.deletions}</span>
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs font-medium">
              <FormattedMessage id="project.viewDiff" defaultMessage="View diff" />
              <ChevronRight className="size-3.5" />
            </span>
          </button>
        )}
        {pulls?.map((pull) => (
          <button
            key={pull.url}
            type="button"
            onClick={() => project.openDelivery?.(linkId, pull.url)}
            className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left hover:bg-row-hover"
          >
            <GitPullRequest className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={pullName(pull.url)}>
              {pull.snapshot?.title || pullName(pull.url)}
            </span>
            <span className="text-xs text-muted-foreground">#{pull.url.split('/').pop()}</span>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ))}
        <button
          type="button"
          title={title}
          className="flex w-full items-center gap-2 px-3.5 py-2 text-xs text-muted-foreground hover:bg-row-hover hover:text-foreground"
          onClick={() => project.open(chat.chatId, chat.nodeId)}
        >
          <MessagesSquare className="size-3.5" />
          <FormattedMessage id="project.viewThread" defaultMessage="View thread" />
          <ChevronRight className="ml-auto size-3.5" />
        </button>
      </div>
    )
  })
}

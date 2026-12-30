import { useBackHandler, usePageBack } from '@/hooks/useAndroidBackButton'
import { cn } from '@/lib/utils'
import { Loading } from '@/components/ui/load-state'
import { useEffect, useState } from 'react'
import { FormattedMessage, defineMessages, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PullWatchSettings } from './PullWatchSettings'
import {
  ArrowLeft,
  ChevronDown,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  RefreshCw,
  X,
} from 'lucide-react'
import type { LogicalProject, WorkItem } from '@shared/coordinators'
import { canMergePull, defaultPullPolicy, type PullPolicy, type ThreadPull } from '@shared/project-delivery'
import type { ProjectMachine } from '@/lib/coordinator-machines'
import { apiOn } from '@/lib/chat-api-context'
import { coordinatorKeys } from '@/lib/coordinator-queries'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { openExternalUrl } from '@/lib/open-external'
import { openPull } from '@/lib/open-pull'
import { openSnapshotReview } from '@/lib/open-turn-review'
import { usePhonePanels } from '@/components/coordinator/PhonePanels'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { pullName, pullLabel } from './DeliveryLinks'
import { SnapshotReview } from './DeliveryDiff'
import { SearchInput } from '@/components/ui/search-input'
import { NativeSelect } from '@/components/ui/native-select'
import { EmptyState } from '@/components/ui/empty-state'
import { useResettableState } from '@/hooks/useResettableState'

const stateMessages = defineMessages({
  OPEN: { id: 'project.pull.open', defaultMessage: 'Open' },
  MERGED: { id: 'project.pull.merged', defaultMessage: 'Merged' },
  CLOSED: { id: 'project.pull.closed', defaultMessage: 'Closed' },
  UNKNOWN: { id: 'project.pull.unchecked', defaultMessage: 'Unchecked' },
})

const tabMessages = defineMessages({
  overview: { id: 'project.pull.tab.overview', defaultMessage: 'Overview' },
  checks: { id: 'project.pull.tab.checks', defaultMessage: 'Checks' },
  comments: { id: 'project.pull.tab.comments', defaultMessage: 'Comments' },
  monitoring: { id: 'project.pull.tab.monitoring', defaultMessage: 'Monitoring' },
})

export type DeliveryTarget = { linkId: string; url?: string }
type Row = { item: WorkItem; pull: ThreadPull }

function collectPulls(items: readonly WorkItem[]) {
  const rows = new Map<string, Row>()
  for (const item of items)
    for (const pull of item.pulls ?? []) {
      if (!item.linkId) continue
      const prev = rows.get(pull.url)
      if (!prev || (prev.pull.snapshot?.fetchedAt ?? 0) < (pull.snapshot?.fetchedAt ?? 0))
        rows.set(pull.url, { item, pull })
    }
  return [...rows.values()]
}

function pullQuery(node: string | undefined, id: number, linkId: string, url: string) {
  return {
    queryKey: ['thread-pull', node, id, linkId, url],
    queryFn: async () => {
      const result = await apiOn(node).threadPull(id, linkId, { url, action: 'view' })
      if (!result.details) throw new Error('Pull request unavailable')
      return result.details
    },
    staleTime: 45_000,
    retry: false,
    refetchOnWindowFocus: false,
  }
}

function Delta({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="inline-flex shrink-0 gap-1.5 text-xs font-medium tabular-nums">
      <span className="text-diff-add">+{additions}</span>
      <span className="text-diff-remove">−{deletions}</span>
    </span>
  )
}

export function PullRequests({
  project,
  items,
  machines,
  remoteHost,
  target,
  onSelect,
  onOpen,
}: {
  project: LogicalProject
  items: readonly WorkItem[]
  machines: ProjectMachine[]
  remoteHost?: string
  target?: DeliveryTarget
  onSelect: (target?: DeliveryTarget) => void
  onOpen: (chatId: number, nodeId: string) => void
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const [search, setSearch] = useState('')
  const rows = collectPulls(items)
  const phone = usePhonePanels()
  const previewList = usePageBack(!!phone && !!target, () => onSelect())
  const item = target && items.find((i) => i.linkId === target.linkId)
  const machine = machines.find((m) => m.nodeId === item?.chat.nodeId)
  // Read-only fallback for archived or unavailable conversations, and phone diffs.
  const detail = target && (
    <section className="flex min-h-0 flex-1 flex-col pt-[var(--sheet-top,0px)] text-sm" hidden={previewList}>
      <div className="flex items-center gap-2 border-b border-border/40 p-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label={intl.formatMessage({ id: 'project.pull.back', defaultMessage: 'Back to pull requests' })}
          className="size-7 phone:size-11 phone:[&_svg]:size-5"
          onClick={() => onSelect()}
        >
          <ArrowLeft />
        </Button>
        <span className="flex-1 truncate font-medium">
          {target.url
            ? pullName(target.url)
            : intl.formatMessage({ id: 'project.pull.threadChanges', defaultMessage: 'Thread changes' })}
        </span>
        {item && (
          <Button size="sm" variant="ghost" onClick={() => onOpen(item.chat.chatId, item.chat.nodeId)}>
            <FormattedMessage id="project.viewThread" defaultMessage="View thread" />
          </Button>
        )}
      </div>
      {item && machine?.online ? (
        target.url ? (
          <PullStatus
            key={target.linkId + target.url}
            item={item}
            url={target.url}
            node={machine.remoteId}
            defaults={project.pullPolicy}
            parent={project.coordinatorRef.chatId}
            host={remoteHost}
            archived={project.archived}
            expanded
          />
        ) : (
          item.changes && (
            <SnapshotReview
              source={{
                nodeId: machine.remoteId,
                chatId: item.chat.chatId,
                linkId: target.linkId,
                messageUid: item.changes.messageUid,
              }}
            />
          )
        )
      ) : (
        <p className="p-4 text-muted-foreground">
          <FormattedMessage id="project.pull.threadUnavailable" defaultMessage="Thread unavailable on this machine." />
        </p>
      )}
    </section>
  )
  const filtered = rows.filter(({ pull, item }) =>
    [pullName(pull.url), pull.snapshot?.title, item.title, pull.snapshot?.headRefName]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const searchLabel = intl.formatMessage({ id: 'project.pull.search', defaultMessage: 'Search pull requests' })
  const time = ({ pull, item }: Row) => Date.parse(pull.snapshot?.updatedAt ?? '') || item.observedAt
  return (
    <>
      {detail}
      {/* Stays mounted: Back and a swipe find it where it was scrolled to. */}
      <section
        className="min-h-0 flex-1 overflow-auto p-2 pt-[calc(0.5rem+var(--sheet-top,0px))] pb-[calc(0.5rem+var(--sheet-bottom,0px))]"
        data-testid="project-pulls"
        hidden={!!target && !previewList}
      >
        {rows.length > 0 && (
          <SearchInput
            className="mb-2"
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        {!filtered.length && (
          <EmptyState
            icon={GitPullRequest}
            title={
              rows.length
                ? intl.formatMessage({ id: 'project.pull.noMatches', defaultMessage: 'No matching pull requests.' })
                : intl.formatMessage({
                    id: 'project.pull.empty',
                    defaultMessage: 'Pull requests shared in thread results will appear here.',
                  })
            }
          />
        )}
        {(['OPEN', 'MERGED', 'CLOSED', 'UNKNOWN'] as const).map((state) => {
          const group = filtered
            .filter(({ pull }) => (pull.snapshot?.state ?? 'UNKNOWN') === state)
            .sort((a, b) => time(b) - time(a))
          if (!group.length) return null
          const Icon = state === 'MERGED' ? GitMerge : state === 'CLOSED' ? GitPullRequestClosed : GitPullRequest
          return (
            <details key={state} open className="group/section mb-2">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-xs font-medium">
                <ChevronDown className="size-3.5 -rotate-90 text-muted-foreground group-open/section:rotate-0" />
                {intl.formatMessage(stateMessages[state])}
                <span className="text-muted-foreground">{group.length}</span>
              </summary>
              {group.map((row) => {
                const { item, pull } = row
                const pr = pull.snapshot
                const name = pullName(pull.url)
                return (
                  <button
                    key={pull.url}
                    type="button"
                    onClick={() => onSelect({ linkId: item.linkId!, url: pull.url })}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left text-xs hover:bg-row-hover"
                    title={pullLabel(intl, pull)}
                  >
                    <Icon
                      className={
                        state === 'MERGED'
                          ? 'size-4 shrink-0 text-violet-500'
                          : state === 'OPEN' && !pr?.isDraft
                            ? 'size-4 shrink-0 text-status-ok'
                            : 'size-4 shrink-0 text-muted-foreground'
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium">{pr?.title || item.title}</span>
                        {pr && <Delta {...pr} />}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
                        <span className="truncate">{name.replace('#', ' #')}</span>
                        {!!pr?.commentCount && (
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="size-3" />
                            {pr.commentCount}
                          </span>
                        )}
                      </span>
                      {state === 'OPEN' && (
                        <span
                          className={
                            pr?.checks.failed.length || pull.unavailable ? 'text-status-warn' : 'text-muted-foreground'
                          }
                        >
                          {pullLabel(intl, pull)}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{relativeTime(time(row), { compact: true })}</span>
                  </button>
                )
              })}
            </details>
          )
        })}
      </section>
    </>
  )
}

interface PullProps {
  defaults?: PullPolicy
  item: WorkItem
  node?: string
  parent: number
  host?: string
  url?: string
}

export function PullBar(props: PullProps) {
  const intl = useIntl()
  const [dismissed, setDismissed] = useState(false)
  const [choice, setChoice] = useState(props.url)
  const pulls = props.item.pulls ?? []
  const pull = pulls.find((p) => p.url === choice) ?? pulls.find((p) => p.snapshot?.state === 'OPEN') ?? pulls[0]
  if (!pull || dismissed) return null
  return (
    <div className="mb-2 rounded-xl bg-muted/60 px-2 py-1.5 text-xs" data-testid="thread-pr-bar">
      {pulls.length > 1 && (
        <NativeSelect
          aria-label={intl.formatMessage({ id: 'project.pull.choose', defaultMessage: 'Pull request' })}
          className="mb-1.5 h-8 w-full text-xs"
          value={pull.url}
          onChange={(e) => setChoice(e.target.value)}
        >
          {pulls.map((p) => (
            <option key={p.url} value={p.url}>
              {pullName(p.url)}
            </option>
          ))}
        </NativeSelect>
      )}
      <PullStatus {...props} key={pull.url} url={pull.url} onDismiss={() => setDismissed(true)} />
    </div>
  )
}

function PullStatus({
  defaults,
  item,
  node,
  parent,
  host,
  url,
  archived,
  expanded,
  onDismiss,
}: PullProps & {
  url: string
  archived?: boolean
  expanded?: boolean
  onDismiss?: () => void
}) {
  const intl = useIntl()
  const phone = usePhonePanels()
  const client = useQueryClient()
  const linkId = item.linkId!
  const id = item.chat.chatId
  const [confirm, setConfirm, resetConfirm] = useResettableState(false)
  const [method, setMethod] = useState<'merge' | 'squash' | 'rebase'>('merge')
  const query = pullQuery(node, id, linkId, url)
  const view = useQuery(query)
  const pr = view.data
  const pull = item.pulls?.find((p) => p.url === url)
  const saved = pull?.snapshot
  const snapshot = saved && saved.fetchedAt > (pr?.fetchedAt ?? 0) ? saved : pr
  const policy = pull?.policy ?? defaults ?? defaultPullPolicy
  const canWatch = !archived && (!snapshot || snapshot.state === 'OPEN')
  const watch = useMutation({
    mutationFn: (policy: PullPolicy | null) => apiOn(node).threadPull(id, linkId, { url, action: 'watch', policy }),
    onSuccess: () => client.invalidateQueries({ queryKey: coordinatorKeys.work(parent, host) }),
  })
  const refreshWork = () => void client.invalidateQueries({ queryKey: coordinatorKeys.work(parent, host) })
  const merge = useMutation({
    retry: false,
    mutationFn: () =>
      apiOn(node).threadPull(id, linkId, {
        action: 'merge',
        url,
        head: pr!.headRefOid,
        base: pr!.baseRefOid,
        baseRefName: pr!.baseRefName,
        method,
      }),
    onSuccess: (result) => client.setQueryData(query.queryKey, result.details),
    onSettled: () => {
      setConfirm(false)
      refreshWork()
    },
  })
  // New commits, or another base: what was about to be merged is no longer what was asked about.
  const mergeKey = `${pr?.headRefOid}:${pr?.baseRefOid}:${pr?.baseRefName}`
  const [askedFor, setAskedFor] = useState(mergeKey)
  if (askedFor !== mergeKey) {
    setAskedFor(mergeKey)
    resetConfirm(false)
  }
  const [open, setOpen] = useState(false)
  // Background reads update the lightweight delivery. Refresh full details only while visible.
  const latest = saved?.fetchedAt ?? 0
  const { refetch } = view
  useEffect(() => {
    if ((open || expanded) && latest > (pr?.fetchedAt ?? 0)) void refetch()
  }, [open, expanded, latest, pr?.fetchedAt, refetch])
  const [mobileDiff, setMobileDiff] = useState(false)
  const [previewPull, setPreviewPull] = useState(false)
  // In the popover it is no page of its own.
  useBackHandler(mobileDiff, () => setMobileDiff(false), { preview: expanded ? { show: setPreviewPull } : undefined })
  const source = snapshot && {
    chatId: id,
    linkId,
    nodeId: node,
    url,
    head: snapshot.headRefOid,
    base: snapshot.baseRefOid,
  }
  const review = () => {
    if (!source) return
    if (phone) {
      setOpen(true)
      setMobileDiff(true)
    } else {
      setOpen(false)
      openSnapshotReview(
        source,
        intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' }) + ' #' + url.split('/').pop(),
      )
    }
  }
  const reviewLabel = intl.formatMessage({ id: 'project.pull.reviewChanges', defaultMessage: 'Review changes' })
  const checkLabel = intl.formatMessage({ id: 'project.pull.check', defaultMessage: 'Check latest status' })
  const canMerge = pr && !archived && snapshot === pr && canMergePull(pr)
  const mergeBar = pr && canMerge && !view.isError ? pr : undefined
  const footer = !!mergeBar || merge.isError
  const reviewButton = snapshot && (
    <button
      type="button"
      className="shrink-0 rounded-md bg-background px-2 py-1 shadow-xs hover:bg-row-hover"
      aria-label={reviewLabel}
      title={reviewLabel}
      onClick={review}
    >
      <Delta {...snapshot} />
    </button>
  )
  const diff = mobileDiff && source && (
    <div className="flex min-h-0 flex-1 flex-col" hidden={previewPull}>
      <Button variant="ghost" size="sm" className="self-start phone:h-11" onClick={() => setMobileDiff(false)}>
        <ArrowLeft className="size-3.5" />
        <FormattedMessage id="project.pull.backToPull" defaultMessage="Back to pull request" />
      </Button>
      <div className="h-72 min-h-0">
        <SnapshotReview source={source} />
      </div>
    </div>
  )
  const details = (
    <>
      {diff}
      {(!diff || previewPull) && (
        <div className="flex min-h-0 flex-auto flex-col text-sm">
          <div className="shrink-0 space-y-1 px-3 pt-3">
            <div className="flex items-start gap-1">
              <button
                type="button"
                title={intl.formatMessage({ id: 'codeReview.openIn', defaultMessage: 'Open in Code Review' })}
                className="line-clamp-2 min-w-0 flex-1 break-words py-1 text-left font-semibold hover:underline"
                onClick={() => openPull(url)}
              >
                {snapshot?.title || pullName(url)}
              </button>
              {expanded && reviewButton}
              <Button
                variant="ghost"
                size="icon"
                className="size-7 shrink-0 text-muted-foreground"
                aria-label={checkLabel}
                title={
                  snapshot
                    ? intl.formatMessage(
                        { id: 'project.pull.checkedAt', defaultMessage: 'Checked {time}' },
                        { time: new Date(snapshot.fetchedAt).toLocaleString() },
                      )
                    : checkLabel
                }
                disabled={view.isFetching || merge.isPending}
                onClick={() => {
                  setConfirm(false)
                  merge.reset()
                  void view.refetch().then(refreshWork)
                }}
              >
                <RefreshCw className={view.isFetching ? 'size-3.5 animate-spin' : 'size-3.5'} />
              </Button>
            </div>
            {snapshot && (
              <>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="truncate" title={snapshot.headRefName}>
                    {snapshot.headRefName}
                  </span>
                  <span>→</span>
                  <span className="truncate" title={snapshot.baseRefName}>
                    {snapshot.baseRefName}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {pullLabel(intl, { url, snapshot })} ·{' '}
                  <FormattedMessage
                    id="project.pull.files"
                    defaultMessage="{count, plural, one {# file} other {# files}}"
                    values={{ count: snapshot.changedFiles }}
                  />
                </p>
              </>
            )}
          </div>
          {view.isLoading && (
            <div className="shrink-0 px-3 pt-3">
              <Loading />
            </div>
          )}
          {view.isError && (
            <p role="alert" className="shrink-0 px-3 pt-3 text-xs text-status-warn">
              <FormattedMessage
                id="project.pull.checkFailed"
                defaultMessage="Could not check GitHub. Check GitHub CLI access on the thread’s machine."
              />
            </p>
          )}
          <Tabs defaultValue="overview" key={String(canWatch)} className="min-h-0 flex-auto gap-0">
            <div className="shrink-0 px-3 pt-3">
              <TabsList
                aria-label={intl.formatMessage({ id: 'project.pull.details', defaultMessage: 'Pull request details' })}
                className="w-full"
              >
                {(['overview', 'checks', 'comments', ...(canWatch ? (['monitoring'] as const) : [])] as const).map(
                  (name) => (
                    <TabsTrigger key={name} value={name} className="px-1">
                      {intl.formatMessage(tabMessages[name])}
                    </TabsTrigger>
                  ),
                )}
              </TabsList>
            </div>
            {/* Every panel stays mounted in one grid cell, so the body is as tall as the tallest tab
          and switching tabs never resizes the popover. Inactive panels are only made invisible. */}
            <div
              className={cn(
                'scroll-fade-y min-h-0 flex-auto overflow-y-auto overscroll-contain p-3',
                !footer && 'pb-[calc(0.75rem+var(--sheet-bottom,0px))]',
              )}
            >
              <div className="grid [&>*]:[grid-area:1/1] [&>[data-state=inactive]]:invisible">
                {canWatch && (
                  <TabsContent forceMount value="monitoring" className="text-xs">
                    <PullWatchSettings value={policy} disabled={watch.isPending} onChange={watch.mutate} />
                    <div className="flex items-center justify-between gap-2 border-t border-border/40 pt-2 text-muted-foreground">
                      {pull?.policy
                        ? intl.formatMessage({ id: 'project.pull.policyCustom', defaultMessage: 'Custom' })
                        : intl.formatMessage({ id: 'project.pull.policyDefault', defaultMessage: 'Project default' })}
                      {pull?.policy && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-xs"
                          disabled={watch.isPending}
                          onClick={() => watch.mutate(null)}
                        >
                          <FormattedMessage id="project.pull.useDefaults" defaultMessage="Use project defaults" />
                        </Button>
                      )}
                    </div>
                    {watch.isError && (
                      <p role="alert" className="mt-1 text-status-error">
                        <FormattedMessage
                          id="project.pull.watchFailed"
                          defaultMessage="Could not save watch settings."
                        />
                      </p>
                    )}
                    {policy.watch && pull?.notice && (
                      <p role="status" className="mt-1 text-muted-foreground">
                        {pull.notice}
                      </p>
                    )}
                  </TabsContent>
                )}
                {pr && (
                  <>
                    <TabsContent forceMount value="checks" className="space-y-2">
                      {!pr.runs.length && (
                        <p className="text-muted-foreground">
                          <FormattedMessage id="project.pull.noChecks" defaultMessage="No checks reported." />
                        </p>
                      )}
                      {pr.runs.map((run, i) => (
                        <button
                          type="button"
                          key={i}
                          className="flex w-full items-start justify-between gap-3 text-left text-xs"
                          disabled={!run.url?.startsWith('https://')}
                          onClick={() => run.url && openExternalUrl(run.url)}
                        >
                          <span className="break-all">{run.name}</span>
                          <span className="text-muted-foreground">{run.status}</span>
                        </button>
                      ))}
                    </TabsContent>
                    <TabsContent forceMount value="comments" className="space-y-3 text-xs">
                      {pr.inlineUnavailable && (
                        <p className="text-status-warn">
                          <FormattedMessage
                            id="project.pull.inlineUnavailable"
                            defaultMessage="Inline comments unavailable."
                          />
                        </p>
                      )}
                      {!pr.comments?.length && !pr.inlineUnavailable && (
                        <EmptyState
                          className="h-full"
                          icon={MessageSquare}
                          title={<FormattedMessage id="project.pull.noComments" defaultMessage="No comments yet." />}
                        />
                      )}
                      {pr.comments?.map((c, i) => (
                        <div key={c.url ?? i} className="space-y-1 break-words">
                          <button
                            className="text-left font-medium"
                            disabled={!c.url?.startsWith('https://github.com/')}
                            onClick={() => c.url && openExternalUrl(c.url)}
                          >
                            {c.author}{' '}
                            {c.path && (
                              <span className="text-muted-foreground">
                                {c.path}
                                {c.line && ' L' + c.line}
                              </span>
                            )}
                          </button>
                          <p className="whitespace-pre-wrap">{c.body}</p>
                        </div>
                      ))}
                    </TabsContent>
                    <TabsContent forceMount value="overview" className="space-y-2">
                      <div className="whitespace-pre-wrap break-words text-[13px] leading-5">
                        {pr.body ||
                          intl.formatMessage({ id: 'project.pull.noDescription', defaultMessage: 'No description.' })}
                      </div>
                      <h3 className="font-medium">
                        <FormattedMessage id="project.pull.reviews" defaultMessage="Reviews" />
                      </h3>
                      {!pr.reviews.length && (
                        <p className="text-xs text-muted-foreground">
                          <FormattedMessage id="project.pull.noReviews" defaultMessage="No reviews yet." />
                        </p>
                      )}
                      {pr.reviews.map((r, i) => (
                        <div key={i} className="whitespace-pre-wrap break-words text-[13px]">
                          <p className="text-xs text-muted-foreground">
                            {r.author} · {r.state}
                          </p>
                          {r.body}
                        </div>
                      ))}
                    </TabsContent>
                  </>
                )}
              </div>
            </div>
          </Tabs>
          {footer && (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/40 px-3 pt-2.5 pb-[calc(0.625rem+var(--sheet-bottom,0px))] text-xs">
              {merge.isError && (
                <p role="alert" className="w-full text-status-warn">
                  <FormattedMessage
                    id="project.pull.mergeFailed"
                    defaultMessage="Merge not confirmed. Check the latest status before trying again."
                  />
                </p>
              )}
              {mergeBar &&
                (confirm ? (
                  <>
                    <p className="w-full break-words">
                      <FormattedMessage
                        id="project.pull.mergeConfirm"
                        defaultMessage="Merge {name} at {commit} into {base}?"
                        values={{
                          name: pullName(url),
                          commit: mergeBar.headRefOid.slice(0, 8),
                          base: mergeBar.baseRefName,
                        }}
                      />
                    </p>
                    <NativeSelect
                      aria-label={intl.formatMessage({
                        id: 'project.pull.mergeMethod',
                        defaultMessage: 'Merge method',
                      })}
                      disabled={merge.isPending}
                      className="mr-auto h-8 text-xs"
                      value={method}
                      onChange={(e) => setMethod(e.target.value as typeof method)}
                    >
                      <option value="merge">
                        {intl.formatMessage({ id: 'project.pull.method.merge', defaultMessage: 'Merge commit' })}
                      </option>
                      <option value="squash">
                        {intl.formatMessage({ id: 'project.pull.method.squash', defaultMessage: 'Squash' })}
                      </option>
                      <option value="rebase">
                        {intl.formatMessage({ id: 'project.pull.method.rebase', defaultMessage: 'Rebase' })}
                      </option>
                    </NativeSelect>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8"
                      disabled={merge.isPending}
                      onClick={() => setConfirm(false)}
                    >
                      <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-8"
                      disabled={merge.isPending}
                      onClick={() => merge.mutate()}
                    >
                      <FormattedMessage id="project.pull.confirmMerge" defaultMessage="Confirm merge" />
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8"
                    disabled={view.isFetching || merge.isError}
                    onClick={() => setConfirm(true)}
                  >
                    <FormattedMessage id="project.pull.merge" defaultMessage="Merge PR" />
                  </Button>
                ))}
            </div>
          )}
        </div>
      )}
    </>
  )
  if (expanded) return details
  const checks = snapshot?.checks
  const ciLabel = intl.formatMessage({ id: 'project.pull.ciAndReviews', defaultMessage: 'CI and reviews' })
  const color =
    view.isError || pull?.unavailable
      ? 'bg-muted-foreground'
      : checks?.failed.length
        ? 'bg-status-error'
        : checks?.pending
          ? 'bg-status-warn'
          : checks?.passed
            ? 'bg-status-ok'
            : 'bg-muted-foreground/50'
  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        className="inline-flex shrink-0 items-center gap-1 font-medium"
        title={pullName(url)}
        onClick={() => openPull(url)}
      >
        {snapshot?.state === 'MERGED' ? (
          <GitMerge className="size-4 text-violet-500" />
        ) : snapshot?.state === 'CLOSED' ? (
          <GitPullRequestClosed className="size-4" />
        ) : (
          <GitPullRequest className="size-4 text-status-ok" />
        )}
        #{url.split('/').pop()}
      </button>
      <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={snapshot?.headRefName}>
        {snapshot?.headRefName ?? '…'}
      </span>
      {reviewButton}
      <Popover
        open={open}
        onOpenChange={(value) => {
          setOpen(value)
          setConfirm(false)
          setMobileDiff(false)
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ciLabel}
            title={ciLabel}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-background px-2 py-1 shadow-xs transition-colors hover:bg-row-hover data-[state=open]:bg-row-hover"
          >
            <span className={'size-2 rounded-full ' + color} />
            CI
            {!!snapshot?.commentCount && (
              <>
                <MessageSquare className="size-3" />
                {snapshot.commentCount}
              </>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          className="flex max-h-[min(440px,65dvh,var(--radix-popover-content-available-height))] w-[min(400px,92vw)] flex-col p-0"
        >
          {details}
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={intl.formatMessage({ id: 'project.pull.hide', defaultMessage: 'Hide pull request' })}
        onClick={onDismiss}
        className="shrink-0 p-1 text-muted-foreground hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

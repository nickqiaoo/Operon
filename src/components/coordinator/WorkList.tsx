import { DeliveryLinks } from '@/components/logical-project/DeliveryLinks'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  BellDot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CirclePause,
  CircleSlash,
  CircleStop,
  ClockCheck,
  Loader2,
  MessagesSquare,
  MoreHorizontal,
  PanelsTopLeft,
  RotateCw,
  Search,
  WifiOff,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useQuery } from '@tanstack/react-query'
import { machineBotsQuery, useShowMachine, type ProjectMachine } from '@/lib/coordinator-machines'
import { useModelDisplayName } from '@/lib/provider-queries'
import {
  availableWorkActions,
  dismissWorkAction,
  performWorkAction,
  retryWorkAction,
  usePendingWorkAction,
  workActionMessage,
  workItemKey,
  type WorkActionOutcome,
  type WorkActionRequest,
} from '@/lib/coordinator-actions'
import {
  coordinatorErrorMessage,
  groupWork,
  workGroupLabel,
  itemGroup,
  workStateLabel,
  WORK_GROUP_ORDER,
  type WorkGroup,
} from '@/lib/coordinator-queries'
import type { ProjectTaskSummary, WorkItem } from '@shared/coordinators'
import { StatusIcon } from '@/components/task/task-meta'
import { STATUS_MESSAGES } from '@/components/task/task-i18n'
import { fileCitationsToText } from '@/lib/file-citation'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/ui/empty-state'

const STATE_TEXT: Record<WorkGroup, string> = {
  review: 'text-status-info',
  landing: 'text-status-ok',
  needs: 'text-status-warn',
  working: 'text-status-info',
  failed: 'text-status-error',
  completed: 'text-muted-foreground',
}

const statusIcons = {
  working: Loader2,
  paused: CirclePause,
  needs_input: BellDot,
  failed: CircleAlert,
  interrupted: CircleAlert,
  idle: Circle,
  cancelled: CircleSlash,
  completed: CheckCircle2,
}

type Intl = ReturnType<typeof useIntl>

function announce(intl: Intl, action: WorkActionRequest['action'], outcome: WorkActionOutcome): void {
  const message = workActionMessage(intl, action, outcome)
  if (!message) return
  if (message.tone === 'success') toast.success(message.text)
  else if (message.tone === 'error') toast.error(message.text)
  else toast.message(message.text)
}

/**
 * A Coordinator's work in the order PROJECTS-UI 3.4 sets: Needs you, Working,
 * Failed, then Completed. Only shorten completed history when there are tasks below. Above it, why the
 * list may be incomplete: a machine that can't be reached, a read that failed.
 */
export function WorkGroups({
  coordinatorChatId,
  items,
  onOpen,
  previewCompleted,
  emptyHint,
  unavailableNodes,
  error,
  machines,
  remoteHost,
}: {
  remoteHost?: string
  machines?: readonly ProjectMachine[]
  /** The Coordinator whose work this is: actions go through it. */
  coordinatorChatId: number
  items: readonly WorkItem[]
  onOpen: (item: WorkItem) => void
  previewCompleted?: boolean
  emptyHint?: string
  /** Machines whose work couldn't be read this time. */
  unavailableNodes?: readonly string[]
  /** The last read failed (the list, if any, is the one before it). */
  error?: unknown
}) {
  const intl = useIntl()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [history, setHistory] = useState<'open' | 'closed' | null>(null)
  const filter = query.trim().toLowerCase()
  const filtered = filter ? items.filter((item) => workTitle(intl, item).toLowerCase().includes(filter)) : items
  const groups = groupWork(filtered)
  const allCompleted = !filter && history == null && groups.completed.length === items.length
  const completedOpen = !!filter || allCompleted || history === 'open'
  const closeSearch = () => {
    setQuery('')
    setSearching(false)
  }
  const searchLabel = intl.formatMessage({ id: 'coordinator.search', defaultMessage: 'Search threads' })
  const offline = (item: WorkItem) => error != null || !!unavailableNodes?.includes(item.chat.nodeId)
  const source = (item: WorkItem) =>
    machines &&
    (machines.find((m) => m.nodeId === item.chat.nodeId) ?? {
      nodeId: item.chat.nodeId,
      remoteId: item.chat.nodeId,
      label: item.chat.nodeId,
      online: false,
    })
  const notices = (
    <>
      {error != null && (
        <div className="flex items-start gap-2 px-4 pb-2 text-xs text-destructive" data-testid="work-load-error">
          <WifiOff className="mt-px size-3.5 shrink-0" />
          <span>
            {items.length > 0
              ? intl.formatMessage({
                  id: 'work.refreshFailed',
                  defaultMessage: "Couldn't refresh. Showing the last known state.",
                })
              : coordinatorErrorMessage(intl, error)}
          </span>
        </div>
      )}
      {unavailableNodes && unavailableNodes.length > 0 && (
        <div className="flex items-start gap-2 px-4 pb-2 text-xs text-status-warn" data-testid="work-unavailable-nodes">
          <WifiOff className="mt-px size-3.5 shrink-0" />
          <span>
            {intl.formatMessage(
              {
                id: 'work.unavailableNodes',
                defaultMessage:
                  "{count, plural, one {A machine} other {# machines}} can't be reached. Their work may be missing.",
              },
              { count: unavailableNodes.length },
            )}
          </span>
        </div>
      )}
    </>
  )

  if (items.length === 0) {
    return (
      <>
        {notices}
        {emptyHint && error == null && !unavailableNodes?.length && (
          <EmptyState
            icon={MessagesSquare}
            title={<FormattedMessage id="coordinator.noThreads" defaultMessage="No threads yet" />}
            description={emptyHint}
          />
        )}
      </>
    )
  }
  return (
    <div className="space-y-2">
      <div className="mx-4 flex h-8 items-center gap-2">
        {searching ? (
          <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-muted/60 px-2 text-muted-foreground">
            <Search className="size-3.5" />
            <input
              autoFocus
              value={query}
              aria-label={searchLabel}
              placeholder={searchLabel}
              data-testid="work-search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  closeSearch()
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none"
            />
            <button
              type="button"
              onClick={closeSearch}
              aria-label={intl.formatMessage({ id: 'common.close', defaultMessage: 'Close' })}
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <>
            <h2 className="text-sm font-semibold">
              <FormattedMessage id="coordinator.threads" defaultMessage="Threads" />
            </h2>
            <span className="text-xs tabular-nums text-muted-foreground">{items.length}</span>
            {items.length > 3 && (
              <button
                type="button"
                className="ml-auto grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-row-hover hover:text-foreground"
                title={searchLabel}
                aria-label={searchLabel}
                data-testid="work-search-open"
                onClick={() => setSearching(true)}
              >
                <Search className="size-3.5" />
              </button>
            )}
          </>
        )}
      </div>
      {!filtered.length && (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">
          <FormattedMessage id="sidebar.noMatches" defaultMessage="No matches." />
        </p>
      )}
      {(error != null || (unavailableNodes?.length ?? 0) > 0) && <div>{notices}</div>}
      {WORK_GROUP_ORDER.map((group) => {
        const list = groups[group]
        if (list.length === 0) return null
        const folded = group === 'completed' && !completedOpen
        const visible = group === 'completed' && previewCompleted && allCompleted ? list.slice(0, 4) : list
        return (
          <section key={group} data-testid={`work-group-${group}`} aria-label={workGroupLabel(intl, group)}>
            {group === 'completed' && !filter ? (
              <button
                type="button"
                aria-expanded={completedOpen}
                onClick={() => setHistory(completedOpen ? 'closed' : 'open')}
                className="flex h-7 w-full items-center gap-1.5 px-4 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-ring"
              >
                <ChevronRight className={cn('size-3.5 transition-transform', completedOpen && 'rotate-90')} />
                {workGroupLabel(intl, group)}
                <span className="tabular-nums">{list.length}</span>
                <span className="ml-1 h-px flex-1 bg-border/45" />
              </button>
            ) : (
              <div className={cn('flex h-7 items-center gap-1.5 px-4 text-xs font-medium', STATE_TEXT[group])}>
                {workGroupLabel(intl, group)}
                <span className="tabular-nums">{list.length}</span>
                <span className="ml-1 h-px flex-1 bg-border/45" />
              </div>
            )}
            {!folded && (
              <div className="px-2">
                {visible.map((item) => (
                  <WorkRow
                    key={workItemKey(coordinatorChatId, item, remoteHost)}
                    coordinatorChatId={coordinatorChatId}
                    item={item}
                    machine={source(item)}
                    remoteHost={remoteHost}
                    offline={offline(item)}
                    onOpen={onOpen}
                  />
                ))}
                {visible.length < list.length && (
                  <button
                    type="button"
                    data-testid="work-show-all"
                    className="ml-7 mt-1 flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-row-hover hover:text-foreground"
                    onClick={() => setHistory('open')}
                  >
                    <FormattedMessage
                      id="coordinator.showAll"
                      defaultMessage="Show all {count}"
                      values={{ count: list.length }}
                    />
                    <ChevronDown className="size-3.5" />
                  </button>
                )}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

export function workTitle(intl: Intl, item: WorkItem) {
  return (
    fileCitationsToText(item.title) ||
    intl.formatMessage({ id: 'coordinator.untitledThread', defaultMessage: 'Untitled thread' })
  )
}

function RowAction({
  label,
  onClick,
  disabled,
  testId,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  testId: string
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          data-testid={testId}
          disabled={disabled}
          onClick={onClick}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

/** Open the thread to reply. Only an active turn can be stopped from the list. */
export function WorkRow({
  coordinatorChatId,
  item,
  onOpen,
  activity,
  machine,
  offline,
  remoteHost,
  task,
  onOpenTask,
}: {
  remoteHost?: string
  /** The Board card this thread works on: the row is the card's, with its number and status. */
  task?: ProjectTaskSummary
  onOpenTask?: () => void
  machine?: ProjectMachine
  offline?: boolean
  activity?: boolean
  coordinatorChatId: number
  item: WorkItem
  onOpen: (item: WorkItem) => void
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const { data: bots = [] } = useQuery({
    ...machineBotsQuery(machine ?? { nodeId: item.chat.nodeId, label: '', online: true }),
    enabled: item.botId != null && !offline,
  })
  const pending = usePendingWorkAction(coordinatorChatId, item, remoteHost)
  const bot = item.botId != null ? bots.find((b) => b.id === item.botId) : undefined
  const groupOf = itemGroup(item)
  const title = task?.title ?? workTitle(intl, item)
  const modelName = useModelDisplayName(item.providerId, item.model, machine?.remoteId)
  const who = bot?.name ?? modelName
  const showMachine = useShowMachine(machine)
  const stateLabel = workStateLabel(intl, item.state, activity)
  const Status = activity && item.state === 'idle' ? ClockCheck : statusIcons[item.state]
  const repo = useProjectStore((s) =>
    item.workspaceId
      ? projectsOn(s, machine?.remoteId).find((p) => p.workspaces.some((w) => w.id === item.workspaceId))?.name
      : undefined,
  )
  const canStop = availableWorkActions(item).stop
  const failed = groupOf === 'failed'
  const sending = pending?.status === 'sending'
  const unconfirmed = pending?.status === 'unconfirmed'
  const pendingAction = pending?.input.action
  const showActions = sending || (!offline && !unconfirmed && (canStop || !!onOpenTask))
  const source =
    item.worker === 'private' || item.dispatchedByBot
      ? intl.formatMessage({ id: 'bots.activityBackgroundTask', defaultMessage: 'Background task' })
      : item.worker === 'scheduled'
        ? intl.formatMessage({ id: 'bots.scheduled', defaultMessage: 'Scheduled' })
        : item.worker === 'webhook'
          ? 'Webhook'
          : (item.sourceLabel ?? repo ?? intl.formatMessage({ id: 'bots.assigned', defaultMessage: 'Assigned work' }))
  const metadata = activity
    ? source
    : [
        task
          ? intl.formatMessage(STATUS_MESSAGES[task.status])
          : ['idle', 'cancelled', 'paused', 'interrupted'].includes(item.state) && stateLabel,
        showMachine && machine?.label,
        who,
        repo,
      ]
        .filter(Boolean)
        .join(' · ')

  const stop = async () => {
    announce(intl, 'stop', await performWorkAction(coordinatorChatId, item, { action: 'stop' }, remoteHost))
  }
  const retry = async () => {
    if (!pendingAction) return
    announce(intl, pendingAction, await retryWorkAction(coordinatorChatId, item, remoteHost))
  }

  return (
    <div
      className="group/work-row rounded-lg transition-colors hover:bg-row-hover focus-within:bg-row-hover"
      data-testid={`work-item-${item.chat.chatId}`}
      data-node-id={item.chat.nodeId}
    >
      <div className="relative flex min-w-0 items-start">
        <button
          type="button"
          data-testid={`work-row-${item.chat.chatId}`}
          disabled={offline}
          onClick={() => onOpen(item)}
          title={title}
          className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          {task ? (
            <StatusIcon status={task.status} className="mx-px mt-[3px]" />
          ) : (
            <span
              role="img"
              aria-label={stateLabel}
              title={stateLabel}
              className={cn(
                'mt-0.5 grid size-4 shrink-0 place-items-center',
                STATE_TEXT[groupOf],
                item.state === 'completed' && 'text-status-ok/80',
                item.state === 'paused' && 'text-muted-foreground',
              )}
            >
              <Status
                className={cn('size-4', item.state === 'working' && 'motion-safe:animate-spin')}
                strokeWidth={1.8}
              />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                'line-clamp-2 break-words text-[13px] font-medium leading-5 text-foreground/95',
                item.state === 'working' && 'shimmer',
                sending && 'pr-7',
                showActions && !sending && 'group-hover/work-row:pr-7 group-focus-within/work-row:pr-7',
              )}
            >
              {task && <span className="mr-1.5 font-normal tabular-nums text-muted-foreground">#{task.number}</span>}
              {title}
            </span>
            <span className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {!activity &&
                (bot ? (
                  <BotAvatar bot={bot} className="size-[18px]" />
                ) : (
                  item.providerId && <ProviderIcon id={item.providerId} size={12} />
                ))}
              <span className="min-w-0 truncate" title={metadata}>
                {metadata}
              </span>
              {activity && <span className="shrink-0">· {stateLabel}</span>}
              {offline && (
                <span className="shrink-0 text-status-warn">
                  <FormattedMessage id="settings.remote.machines.offline" defaultMessage="Offline" />
                </span>
              )}
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                {relativeTime(item.observedAt, { compact: true })}
              </span>
            </span>
            {item.progress ? (
              <span className="block truncate text-xs text-muted-foreground">{item.progress}</span>
            ) : (
              item.summary &&
              item.summary !== item.title && (
                <span className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">
                  {item.summary}
                </span>
              )
            )}
            {failed && item.error && (
              <span
                className="mt-0.5 line-clamp-2 text-xs text-status-error"
                data-testid={`work-error-${item.chat.chatId}`}
              >
                {item.error}
              </span>
            )}
          </span>
        </button>
        {showActions && (
          <div
            className={cn(
              'absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md bg-background shadow-card',
              !sending &&
                'pointer-events-none group-hover/work-row:pointer-events-auto group-focus-within/work-row:pointer-events-auto [@media(hover:none)]:hidden',
              !sending &&
                'opacity-0 transition-opacity group-hover/work-row:opacity-100 group-focus-within/work-row:opacity-100',
            )}
          >
            {sending ? (
              <span
                className="flex size-6 items-center justify-center"
                data-testid={`work-sending-${item.chat.chatId}`}
                aria-label={intl.formatMessage({ id: 'work.action.sending', defaultMessage: 'Sending…' })}
              >
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
              </span>
            ) : (
              <>
                {onOpenTask && (
                  <RowAction
                    label={intl.formatMessage({ id: 'work.action.openTask', defaultMessage: 'Open task' })}
                    testId={`work-task-${item.chat.chatId}`}
                    onClick={onOpenTask}
                  >
                    <PanelsTopLeft className="size-3.5" />
                  </RowAction>
                )}
                {canStop && (
                  <RowAction
                    label={intl.formatMessage({ id: 'work.action.stop', defaultMessage: 'Stop' })}
                    testId={`work-stop-${item.chat.chatId}`}
                    onClick={() => void stop()}
                  >
                    <CircleStop className="size-3.5" />
                  </RowAction>
                )}
              </>
            )}
          </div>
        )}
        {/* Touch has no hover to reveal the buttons above: the same actions, behind one visible button. */}
        {showActions && !sending && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid={`work-more-${item.chat.chatId}`}
                aria-label={intl.formatMessage(
                  { id: 'projects.more', defaultMessage: 'More for {name}' },
                  { name: title },
                )}
                className="hidden size-10 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-row-hover [@media(hover:none)]:grid"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {onOpenTask && (
                <DropdownMenuItem onSelect={onOpenTask}>
                  <PanelsTopLeft className="size-4" />
                  {intl.formatMessage({ id: 'work.action.openTask', defaultMessage: 'Open task' })}
                </DropdownMenuItem>
              )}
              {canStop && (
                <DropdownMenuItem onSelect={() => void stop()}>
                  <CircleStop className="size-4" />
                  {intl.formatMessage({ id: 'work.action.stop', defaultMessage: 'Stop' })}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!activity && <DeliveryLinks item={item} compact />}
      {unconfirmed && pendingAction && (
        <div
          className="flex min-w-0 items-center gap-1 pb-1.5 pl-8 pr-1.5 text-xs"
          data-testid={`work-unconfirmed-${item.chat.chatId}`}
        >
          <span className="min-w-0 flex-1 truncate text-status-warn">
            {pendingAction === 'stop'
              ? intl.formatMessage({ id: 'work.action.stopUnconfirmed', defaultMessage: 'Stop not confirmed' })
              : intl.formatMessage({ id: 'work.action.sendUnconfirmed', defaultMessage: 'Follow-up not confirmed' })}
          </span>
          <RowAction
            label={intl.formatMessage({ id: 'work.action.retry', defaultMessage: "Retry (won't send twice)" })}
            disabled={offline}
            testId={`work-retry-${item.chat.chatId}`}
            onClick={() => void retry()}
          >
            <RotateCw className="size-3.5" />
          </RowAction>
          <RowAction
            label={intl.formatMessage({ id: 'work.action.dismiss', defaultMessage: 'Dismiss (it may still arrive)' })}
            testId={`work-dismiss-${item.chat.chatId}`}
            onClick={() => dismissWorkAction(coordinatorChatId, item, remoteHost)}
          >
            <X className="size-3.5" />
          </RowAction>
        </div>
      )}
    </div>
  )
}

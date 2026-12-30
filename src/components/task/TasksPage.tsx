import { usePageBack } from '@/hooks/useAndroidBackButton'
import { useFloatingHeaderOffset } from '@/components/mobile/MobileHeader'
import { PageVisibleContext, usePageVisible } from '@/lib/page-visibility'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Plus, List as ListIcon, LayoutGrid, Loader2, Archive } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { codingAgentName } from '@/components/assistant/CodingAgentCard'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useStore } from 'zustand'
import { toast } from 'sonner'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { boardKey, type BoardSource, type BoardTask } from '@/lib/machine-task-queries'
import { LOCAL_NODE } from '@/lib/chat-ref'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { TaskStoreContext, useTaskStore } from '@/stores/task-store'
import { useChannelStore } from '@/stores/channel-store'
import { TaskListView } from './TaskListView'
import { TaskBoardView } from './TaskBoardView'
import { TaskDetailPlaceholder, TaskDetailView } from './TaskDetailView'
import { NewTaskDialog } from './NewTaskDialog'
import { DispatchTaskDialog } from './DispatchTaskDialog'
import { StatusIcon, PriorityIcon, AssigneeAvatar, TaskScopeContext, type TaskGroup } from './task-meta'
import { useNavigationStore } from '@/stores/navigation-store'
import { useProjectStore } from '@/stores/project-store'
import { TASK_STATUSES, TASK_PRIORITIES, isValidTaskTransition } from '@/types/task'
import { STATUS_MESSAGES, priorityMessage } from './task-i18n'
import { toastTaskError } from './task-error-toast'
import type { TaskListItem, TaskStatus, TaskPriority } from '@/types/task'
import type { SpecChatRef } from '@shared/spec'

const NO_BOARDS: BoardSource[] = []
const WORKER = 'agent:'

/** Who has the card: a Bot, the agent of the conversation it was dispatched to, or nobody. */
function assigneeKey(task: BoardTask): string {
  if (task.assignedAgentId != null) return boardKey(task.source.nodeId, task.assignedAgentId)
  return task.conversation ? WORKER + task.conversation.providerId : 'unassigned'
}
interface TasksPageProps {
  onDetailChange?: (open: boolean) => void
  pendingScope?: boolean
  linkedTaskIds?: ReadonlySet<number>
  boards?: BoardSource[]
  machine?: string
  localLabel?: string
  /** Show one project's tasks, or null for every project's. The tasks themselves
   *  are loaded (and kept live) by the page around this one, for every project. */
  projectFilter: number | null
  onOpenWorkspace?: (workspaceId: number, nodeId?: string) => void
  /** Opens a conversation a task links to (a spec's agents and tickets). */
  onOpenChat?: (chat: SpecChatRef) => void
  /** A task captured from a channel message links back to it. */
  onOpenChannel?: (channelId: number, messageId: number | null, nodeId?: string) => void
  /** Deep-link target (e.g. from an inbox notification): open this task's detail
   *  once, after the initial load. Cleared via {@link onInitialTaskConsumed}. */
  initialTaskNode?: string
  initialTaskId?: number | null
  onInitialTaskConsumed?: () => void
  /** What it opens on. The board by default; the phone opens on the list, a column at a time being too narrow a view. */
  initialView?: ViewMode
  /** The toolbar's New task button. The phone puts its own above the toolbar, which scrolls sideways. */
  showNewTask?: boolean
  /**
   * Grouping and filters from outside, with no toolbar of its own and always the
   * list: the phone keeps them in the native header's menu instead.
   */
  controls?: TaskViewControls
  /** With `controls`: clear a header floating over the list. */
  listTopOffset?: string
  /** With `controls`: clear a tab bar floating over the list. */
  listBottomOffset?: string
}

export type GroupBy = 'status' | 'priority' | 'assignee'
type ViewMode = 'list' | 'board'

/** The toolbar's state; `'all'` means that filter is off. */
export interface TaskViewControls {
  groupBy: GroupBy
  status: string
  priority: string
  assignee: string
  showArchived: boolean
}

/** This machine's board. By another name inside the page, where a hook may only be called. */
const LOCAL_STORE = useTaskStore

export function TasksPage({
  onDetailChange,
  pendingScope,
  linkedTaskIds,
  boards = NO_BOARDS,
  machine = LOCAL_NODE,
  localLabel = '',
  projectFilter,
  onOpenWorkspace,
  onOpenChat,
  onOpenChannel,
  initialTaskNode,
  initialTaskId,
  onInitialTaskConsumed,
  initialView = 'board',
  showNewTask = true,
  controls,
  listTopOffset,
  listBottomOffset,
}: TasksPageProps) {
  const intl = useIntl()
  const localTasks = useTaskStore((s) => s.tasks)
  const localLoading = useTaskStore((s) => s.loading)
  const localFailed = useTaskStore((s) => s.loadFailed)
  const localSynced = useTaskStore((s) => s.syncedAt)
  const localDetailId = useTaskStore((s) => s.detailPending?.id ?? s.detail?.id)
  const agents = useChannelStore((s) => s.agents)
  const sessions = useChannelStore((s) => s.sessions)
  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.projectsLoaded)
  const remoteProjects = useProjectStore((s) => s.remoteProjects)
  const mixed = projectFilter == null
  const local = useMemo<BoardSource>(
    () => ({
      label: boards.length || localFailed ? localLabel : '',
      store: LOCAL_STORE,
      agents,
      online: !localFailed,
      syncedAt: localSynced,
      loading: localLoading,
    }),
    [boards.length, localLabel, agents, localLoading, localFailed, localSynced],
  )
  const sources = useMemo(
    () => [local, ...boards].filter((b) => machine === 'all' || (b.nodeId ?? LOCAL_NODE) === machine),
    [machine, local, boards],
  )
  const tasks = useMemo(
    () =>
      sources.flatMap((source) => {
        const remote = source.nodeId ? remoteProjects[source.nodeId] : undefined
        const rows = source.nodeId ? source.store.getState().tasks : localTasks
        const loaded = source.nodeId ? remote?.loaded && !remote.error : projectsLoaded
        const live = new Set((source.nodeId ? (remote?.projects ?? []) : projects).map((p) => p.id))
        return rows
          .filter((t) =>
            linkedTaskIds
              ? linkedTaskIds.has(t.id) || (t.parentTaskId != null && linkedTaskIds.has(t.parentTaskId))
              : mixed
                ? !loaded || live.has(t.projectId)
                : t.projectId === projectFilter,
          )
          .map((task) => ({ ...task, source }))
      }),
    [linkedTaskIds, localTasks, sources, mixed, projectFilter, projects, projectsLoaded, remoteProjects],
  )
  const loading = pendingScope || sources.some((s) => s.loading)
  const [detailNode, setDetailNode] = useState<string>()
  const active = localDetailId == null ? (boards.find((b) => b.nodeId === detailNode) ?? local) : local
  const detail = useStore(active.store, (s) => s.detail)
  const detailPending = useStore(active.store, (s) => s.detailPending)
  const pendingTask = useStore(active.store, (s) => s.tasks.find((t) => t.id === s.detailPending?.id))
  const detailOpen = detail != null || detailPending != null
  const closeDetail = useStore(active.store, (s) => s.closeDetail)
  const previewList = usePageBack(!!onDetailChange && detailOpen, closeDetail)
  const pageVisible = usePageVisible()
  const headerOffset = useFloatingHeaderOffset()
  useEffect(() => {
    onDetailChange?.(detailOpen && !previewList)
  }, [detailOpen, previewList, onDetailChange])
  const open = (source: BoardSource, taskId: number) => {
    if (!source.online) {
      toast.error(
        intl.formatMessage(
          { id: 'board.unavailable', defaultMessage: '{name} is unavailable' },
          { name: source.label },
        ),
      )
      return
    }
    if (source.store !== active.store) closeDetail()
    setDetailNode(source.nodeId)
    void source.store.getState().openDetail(taskId)
  }
  const openRow = (task: BoardTask) => open(task.source, task.id)
  const assignees = useMemo(() => {
    const known = new Map<string, { key: string; name: string; provider: string; id: number; nodeId?: string }>()
    function add(source: BoardSource, agent: { id: number; name: string; provider: string }) {
      const key = boardKey(source.nodeId, agent.id)
      const name = sources.length > 1 ? agent.name + ' · ' + source.label : agent.name
      known.set(key, { key, nodeId: source.nodeId, id: agent.id, name, provider: agent.provider })
    }
    for (const source of sources) for (const agent of source.agents) add(source, agent)
    for (const task of tasks) if (task.assignedAgent) add(task.source, task.assignedAgent)
    return [...known.values()]
  }, [sources, tasks])
  // Cards dispatched to an agent's conversation have no Bot: they are grouped by that agent.
  const workers = useMemo(() => {
    const ids = new Set(
      tasks.flatMap((t) => (t.assignedAgentId == null && t.conversation ? [t.conversation.providerId] : [])),
    )
    return [...ids].map((providerId) => ({ key: WORKER + providerId, providerId, label: codingAgentName(providerId) }))
  }, [tasks])
  // The board first (on a desktop): where everything stands at a glance is what the page is opened for.
  // The sidebar's Board entry, clicked while a task is open: back to the list, filters as they are.
  const listRequested = useNavigationStore((s) => s.boardListRequest)
  useEffect(() => {
    if (!listRequested) return
    closeDetail()
    useNavigationStore.getState().clearBoardListRequest()
  }, [listRequested, closeDetail])
  const [ownView, setView] = useState<ViewMode>(initialView)
  const [ownGroupBy, setGroupBy] = useState<GroupBy>('status')
  const [createOn, setCreateOn] = useState<string>()
  /** The card whose dispatch form is open: dropped on In Progress, on an agent, or just created. */
  const [dispatching, setDispatching] = useState<{ source: BoardSource; task: TaskListItem; providerId?: string }>()
  const destination = sources.find((source) => (source.nodeId ?? LOCAL_NODE) === createOn)
  if (createOn && !destination) setCreateOn(undefined)
  const [ownStatus, setFStatus] = useState<string>('all')
  const [ownAssignee, setFAssignee] = useState<string>('all')
  const [ownPriority, setFPriority] = useState<string>('all')
  const [ownShowArchived, setShowArchived] = useState(false)
  // Controlled (the phone): the header's menu holds these, and it is always the list.
  const view: ViewMode = controls ? 'list' : ownView
  const groupBy = controls?.groupBy ?? ownGroupBy
  const fStatus = controls?.status ?? ownStatus
  const fAssignee =
    controls?.assignee ??
    (ownAssignee === 'unassigned' ||
    assignees.some((a) => a.key === ownAssignee) ||
    workers.some((w) => w.key === ownAssignee)
      ? ownAssignee
      : 'all')
  const fPriority = controls?.priority ?? ownPriority
  const showArchived = controls?.showArchived ?? ownShowArchived

  // Channel and inbox links are owned by this machine, even when the
  // board was last showing the same task number on a different host.
  const linkedBoard = initialTaskNode ? boards.find((b) => b.nodeId === initialTaskNode) : undefined
  const linkReady =
    initialTaskId != null &&
    (!initialTaskNode || (!!linkedBoard?.online && (!linkedTaskIds || linkedTaskIds.has(initialTaskId))))
  if (linkReady && linkedBoard) {
    if (detailNode !== linkedBoard.nodeId) setDetailNode(linkedBoard.nodeId)
  } else if (detailNode && (localDetailId != null || !boards.some((b) => b.nodeId === detailNode))) {
    setDetailNode(undefined)
  }
  useEffect(() => {
    if (initialTaskId == null || !linkReady) return
    if (linkedBoard) {
      useTaskStore.getState().closeDetail()
      void linkedBoard.store.getState().openDetail(initialTaskId)
    } else {
      void useTaskStore.getState().openDetail(initialTaskId)
    }
    onInitialTaskConsumed?.()
  }, [initialTaskId, onInitialTaskConsumed, linkReady, linkedBoard])

  const archivedCount = useMemo(() => tasks.filter((t) => t.archivedAt != null).length, [tasks])

  const filtered = useMemo(() => {
    return tasks.filter((t) => {
      // Archived tasks are hidden unless the "Show archived" toggle is on.
      if (!showArchived && t.archivedAt != null) return false
      if (fStatus !== 'all' && t.status !== fStatus) return false
      if (fAssignee !== 'all') {
        if (assigneeKey(t) !== fAssignee) return false
      }
      if (fPriority !== 'all' && t.priority !== Number(fPriority)) return false
      return true
    })
  }, [tasks, fStatus, fAssignee, fPriority, showArchived])

  // Grouping axis for List sections / Board columns.
  const groups: TaskGroup[] = useMemo(() => {
    if (groupBy === 'priority') {
      // Urgent first (priority DESC), matching the type's documented sort order.
      return [...TASK_PRIORITIES].reverse().map((p) => ({
        key: String(p),
        label: intl.formatMessage(priorityMessage(p)),
        accent: <PriorityIcon priority={p} />,
      }))
    }
    if (groupBy === 'assignee') {
      return [
        {
          key: 'unassigned',
          label: 'Unassigned',
          accent: <AssigneeAvatar agentId={null} agents={agents} sessions={sessions} />,
        },
        ...assignees.map((a) => ({
          key: a.key,
          label: a.name,
          accent: <ProviderIcon id={a.provider} size={16} />,
        })),
        ...workers.map((w) => ({ ...w, accent: <ProviderIcon id={w.providerId} size={16} /> })),
      ]
    }
    return TASK_STATUSES.map((s) => ({
      key: s,
      label: intl.formatMessage(STATUS_MESSAGES[s]),
      accent: <StatusIcon status={s} />,
    }))
  }, [groupBy, assignees, workers, agents, sessions, intl])

  const groupKeyOf = useMemo(
    () => (t: BoardTask) => {
      switch (groupBy) {
        case 'priority':
          return String(t.priority)
        case 'assignee':
          return assigneeKey(t)
        default:
          return t.status
      }
    },
    [groupBy],
  )

  const onDrop = (t: BoardTask, key: string) => {
    if (!t.source.online) return
    const taskId = t.id
    const { update } = t.source.store.getState()
    if (groupBy === 'priority') {
      const priority = Number(key) as TaskPriority
      if (t.priority === priority) return
      void update(taskId, { priority }).catch((error) => toastTaskError(error, 'Task update failed'))
      return
    }
    if (groupBy === 'assignee') {
      const worker = workers.find((w) => w.key === key)
      if (worker) {
        if (t.specStage == null) setDispatching({ source: t.source, task: t, providerId: worker.providerId })
        return
      }
      const target = assignees.find((a) => a.key === key)
      if (key !== 'unassigned' && (!target || target.nodeId !== t.source.nodeId)) {
        toast.error(
          intl.formatMessage({
            id: 'board.sameMachine',
            defaultMessage: 'Choose a bot on the same machine as the task.',
          }),
        )
        return
      }
      const assignedAgentId = target?.id ?? null
      if (t.assignedAgentId === assignedAgentId) return
      void update(taskId, { assignedAgentId }).catch((error) => toastTaskError(error, 'Task update failed'))
      return
    }
    // status grouping
    const status = key as TaskStatus
    if (t.status === status || !isValidTaskTransition(t.status, status)) return
    if (status === 'in_progress' && t.status === 'todo' && t.specStage == null) {
      // The card moves once it is dispatched. Cancelling leaves it where it was.
      setDispatching({ source: t.source, task: t })
    } else {
      void update(taskId, { status }).catch((error) => toastTaskError(error, 'Task update failed'))
    }
  }

  const dispatchDialog = dispatching && (
    <ChatApiProvider nodeId={dispatching.source.nodeId}>
      <TaskStoreContext.Provider value={dispatching.source.store}>
        <DispatchTaskDialog
          key={boardKey(dispatching.source.nodeId, dispatching.task.id)}
          task={dispatching.task}
          agents={dispatching.source.agents}
          providerId={dispatching.providerId}
          onClose={() => setDispatching(undefined)}
        />
      </TaskStoreContext.Provider>
    </ChatApiProvider>
  )

  let detailPage: ReactNode
  if (detailPending || detail) {
    const remote = !!active.nodeId
    const pending = detailPending && detailPending.id !== detail?.id
    detailPage = (
      <ChatApiProvider nodeId={active.nodeId}>
        <TaskStoreContext.Provider value={active.store}>
          <TaskScopeContext.Provider value={{ mixed: remote || mixed, nodeId: active.nodeId, machine: active.label }}>
            <PageVisibleContext value={pageVisible && !previewList}>
              <div hidden={previewList} className="flex h-full min-h-0 flex-col">
                {!active.online && (
                  <div style={{ paddingTop: headerOffset }}>
                    <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
                      <FormattedMessage
                        id="board.unavailable"
                        defaultMessage="{name} is unavailable"
                        values={{ name: active.label }}
                      />
                      {!headerOffset && (
                        <Button size="sm" variant="ghost" onClick={closeDetail}>
                          <FormattedMessage id="board.back" defaultMessage="Back to board" />
                        </Button>
                      )}
                    </div>
                  </div>
                )}
                <div className="min-h-0 flex-1" inert={!active.online}>
                  {pending ? (
                    <TaskDetailPlaceholder
                      offline={!active.online}
                      task={pendingTask}
                      error={detailPending.error}
                      onClose={closeDetail}
                    />
                  ) : (
                    detail && (
                      <TaskDetailView
                        key={boardKey(active.nodeId, detail.id)}
                        offline={!active.online}
                        detail={detail}
                        agents={active.agents}
                        sessions={remote ? [] : sessions}
                        onClose={closeDetail}
                        onOpenWorkspace={onOpenWorkspace && ((id) => onOpenWorkspace(id, active.nodeId))}
                        onOpenChat={onOpenChat}
                        onOpenChannel={onOpenChannel && ((id, message) => onOpenChannel(id, message, active.nodeId))}
                      />
                    )
                  )}
                </div>
              </div>
            </PageVisibleContext>
          </TaskScopeContext.Provider>
        </TaskStoreContext.Provider>
      </ChatApiProvider>
    )
    if (!previewList)
      return (
        <>
          {detailPage}
          {dispatchDialog}
        </>
      )
  }

  return (
    <>
      {detailPage}
      {dispatchDialog}
      <TaskScopeContext.Provider value={{ mixed }}>
        <div className="flex flex-col h-full bg-background">
          {/* Toolbar — scrolls horizontally on phones so controls keep their size
          instead of getting crushed into vertical text. Not there when controlled. */}
          {!controls && (
            <div className="h-12 flex items-center shrink-0 bg-background">
              <div className="h-full min-w-0 flex-1 flex items-center gap-2 pl-[var(--rail-page-gutter,1rem)] overflow-x-auto scrollbar-none [&>*]:shrink-0">
                <SegmentedControl
                  aria-label={intl.formatMessage({ id: 'task.toolbar.view', defaultMessage: 'View' })}
                  value={view}
                  onValueChange={setView}
                  options={[
                    {
                      value: 'list',
                      icon: ListIcon,
                      label: intl.formatMessage({ id: 'task.toolbar.list', defaultMessage: 'List' }),
                    },
                    {
                      value: 'board',
                      icon: LayoutGrid,
                      label: intl.formatMessage({ id: 'task.toolbar.board', defaultMessage: 'Board' }),
                    },
                  ]}
                />

                <GroupBySelect value={groupBy} onChange={setGroupBy} />

                <div className="flex-1" />

                <FilterSelect
                  value={fStatus}
                  onChange={setFStatus}
                  allLabel={intl.formatMessage({ id: 'task.toolbar.allStatus', defaultMessage: 'All status' })}
                  options={TASK_STATUSES.map((s) => ({ value: s, label: intl.formatMessage(STATUS_MESSAGES[s]) }))}
                />
                <FilterSelect
                  value={fPriority}
                  onChange={setFPriority}
                  allLabel={intl.formatMessage({ id: 'task.toolbar.allPriority', defaultMessage: 'All priority' })}
                  options={TASK_PRIORITIES.map((p) => ({
                    value: String(p),
                    label: intl.formatMessage(priorityMessage(p)),
                  }))}
                />
                <FilterSelect
                  value={fAssignee}
                  onChange={setFAssignee}
                  allLabel={intl.formatMessage({ id: 'task.toolbar.allAssignees', defaultMessage: 'All assignees' })}
                  options={[
                    { value: 'unassigned', label: 'Unassigned' },
                    ...assignees.map((a) => ({ value: a.key, label: a.name })),
                    ...workers.map((w) => ({ value: w.key, label: w.label })),
                  ]}
                />

                {archivedCount > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={cn(
                      'h-8 gap-1.5 text-xs',
                      showArchived ? 'bg-muted/50 text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                    onClick={() => setShowArchived((v) => !v)}
                    title={
                      showArchived
                        ? intl.formatMessage({ id: 'task.archived.hide', defaultMessage: 'Hide archived tasks' })
                        : intl.formatMessage({ id: 'task.archived.show', defaultMessage: 'Show archived tasks' })
                    }
                  >
                    <Archive className="w-3.5 h-3.5" />
                    {showArchived
                      ? intl.formatMessage({ id: 'task.toolbar.hideArchived', defaultMessage: 'Hide archived' })
                      : intl.formatMessage(
                          { id: 'task.toolbar.showArchived', defaultMessage: 'Archived · {count}' },
                          { count: archivedCount },
                        )}
                  </Button>
                )}

                {loading && filtered.length > 0 && (
                  <Loader2
                    role="status"
                    aria-label={intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
                    className="size-3.5 animate-spin text-muted-foreground"
                  />
                )}
              </div>
              {/* Outside the part that scrolls: in a narrow window the filters give way, not the page's main action. */}
              {showNewTask && (
                <div className="flex h-full shrink-0 items-center gap-1 pl-2 pr-4">
                  {sources.length > 1 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="secondary" className="h-8 gap-1.5">
                          <Plus className="size-3.5" />
                          <FormattedMessage id="task.toolbar.newTask" defaultMessage="New task" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>
                          <FormattedMessage id="board.createOn" defaultMessage="Create on" />
                        </DropdownMenuLabel>
                        {sources.map((source) => (
                          <DropdownMenuItem
                            key={source.nodeId ?? LOCAL_NODE}
                            disabled={!source.online}
                            onSelect={() => setCreateOn(source.nodeId ?? LOCAL_NODE)}
                          >
                            {source.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8 gap-1.5"
                      disabled={pendingScope || !sources[0]?.online}
                      onClick={() => setCreateOn(sources[0]?.nodeId ?? LOCAL_NODE)}
                    >
                      <Plus className="size-3.5" />
                      <FormattedMessage id="task.toolbar.newTask" defaultMessage="New task" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {sources
            .filter((s) => (s.nodeId ? machine !== 'all' && !s.online : !s.online))
            .map((s) => (
              <div key={s.nodeId ?? LOCAL_NODE} role="status" className="px-4 py-1 text-xs text-muted-foreground">
                {s.syncedAt ? (
                  <FormattedMessage
                    id="board.stale"
                    defaultMessage="{name} unavailable · Showing tasks from {time}"
                    values={{ name: s.label, time: intl.formatTime(s.syncedAt) }}
                  />
                ) : (
                  <FormattedMessage
                    id="board.unavailable"
                    defaultMessage="{name} is unavailable"
                    values={{ name: s.label }}
                  />
                )}
              </div>
            ))}
          {/* Body */}
          <div className="flex-1 min-h-0">
            {loading && !filtered.length ? (
              <div
                role="status"
                className="flex items-center justify-center h-full gap-2 text-muted-foreground text-sm"
                style={{ paddingTop: listTopOffset }}
              >
                <Loader2 className="w-4 h-4 animate-spin" />{' '}
                <FormattedMessage id="common.loading" defaultMessage="Loading…" />
              </div>
            ) : view === 'list' ? (
              <TaskListView
                tasks={filtered}
                groups={groups}
                groupKeyOf={groupKeyOf}
                onOpen={openRow}
                topOffset={listTopOffset}
                bottomOffset={listBottomOffset}
              />
            ) : (
              <TaskBoardView
                tasks={filtered}
                groups={groups}
                groupKeyOf={groupKeyOf}
                onOpen={openRow}
                onDrop={onDrop}
              />
            )}
          </div>

          {destination && (
            <ChatApiProvider nodeId={destination.nodeId}>
              <TaskStoreContext.Provider value={destination.store}>
                <NewTaskDialog
                  machine={destination.label}
                  online={destination.online}
                  agents={destination.agents}
                  defaultProjectId={projectFilter}
                  onClose={() => setCreateOn(undefined)}
                  onCreated={(task, andDispatch, providerId) => {
                    setCreateOn(undefined)
                    open(destination, task.id)
                    if (andDispatch) setDispatching({ source: destination, task, providerId })
                  }}
                />
              </TaskStoreContext.Provider>
            </ChatApiProvider>
          )}
        </div>
      </TaskScopeContext.Provider>
    </>
  )
}

function GroupBySelect({ value, onChange }: { value: GroupBy; onChange: (v: GroupBy) => void }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as GroupBy)}>
      <SelectTrigger size="sm" variant="ghost" className="gap-1.5 px-2.5 text-xs">
        <span className="text-muted-foreground">
          <FormattedMessage id="task.groupBy.label" defaultMessage="Group:" />
        </span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start" sideOffset={6}>
        <SelectItem value="status">
          <FormattedMessage id="task.groupBy.status" defaultMessage="Status" />
        </SelectItem>
        <SelectItem value="priority">
          <FormattedMessage id="task.groupBy.priority" defaultMessage="Priority" />
        </SelectItem>
        <SelectItem value="assignee">
          <FormattedMessage id="task.groupBy.assignee" defaultMessage="Assignee" />
        </SelectItem>
      </SelectContent>
    </Select>
  )
}

function FilterSelect({
  value,
  onChange,
  allLabel,
  options,
}: {
  value: string
  onChange: (v: string) => void
  allLabel: string
  options: { value: string; label: string }[]
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" variant="ghost" className="gap-1.5 px-2.5 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start" sideOffset={6}>
        <SelectItem value="all">{allLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

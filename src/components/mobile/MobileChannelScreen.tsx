import { CreateOnMachine } from '@/components/coordinator/MachineTarget'
import { useNavigationStore } from '@/stores/navigation-store'
import { useMachineBoards, boardKey } from '@/lib/machine-task-queries'
import { LOCAL_NODE } from '@/lib/chat-ref'
import { useLogicalProject } from '@/lib/coordinator-queries'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Bot, Folder, ListFilter, Plus, Settings2 } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { ChannelScope } from '@/components/channel/ChannelScope'
import { useScopedChannelStore } from '@/stores/channel-store'
import { ChannelChat } from '@/components/channel/ChannelChat'
import { ProjectAgentDialog } from '@/components/channel/AgentMenu'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import type { Agent } from '@/types/channel'
import { Loading } from '@/components/ui/load-state'
import { MobileChannelList } from './MobileChannelList'
import { TasksPage, type GroupBy, type TaskViewControls } from '@/components/task/TasksPage'
import { STATUS_MESSAGES, priorityMessage } from '@/components/task/task-i18n'
import { TASK_PRIORITIES, TASK_STATUSES } from '@/types/task'
import { MobileNewTaskPage } from './MobileNewTaskPage'
import { useTaskStore } from '@/stores/task-store'
import { MobileSheet } from './MobileSheet'
import { hasNativeTabBar, NativeShell } from '@/lib/native'
import { PageVisibleContext, usePageVisible } from '@/lib/page-visibility'
import { useBackHandler, usePageBack } from '@/hooks/useAndroidBackButton'
import {
  MobileHeader,
  MobileHeaderContext,
  MobilePageBar,
  useFloatingHeaderOffset,
  useMobileContentBottom,
  useMobileContentOffset,
  useMobileTopInset,
  type MobileMenuNode,
} from './MobileHeader'
import type { SpecChatRef } from '@shared/spec'
import { Input } from '@/components/ui/input'
import { useMutation } from '@tanstack/react-query'
import { useResettableState } from '@/hooks/useResettableState'

const DEFAULT_CONTROLS: TaskViewControls = {
  groupBy: 'status',
  status: 'all',
  priority: 'all',
  assignee: 'all',
  showArchived: false,
}

type BoardProps = {
  channel?: ChannelTarget
  onBoardBack: () => void
  onChannelTask: (id: number) => void
  /** Opens a conversation a task links to (a spec's agents and tickets). */
  onOpenChat?: (chat: SpecChatRef) => void
  /** Soft keyboard is up — the channel/thread composers lift above it. */
  keyboardOpen?: boolean
  /** A conversation is open: the shell hides its bars, as for a chat. */
  onImmersiveChange?: (immersive: boolean) => void
  /** One project's tasks and channels, or null for every project's. */
  projectFilter: number | null
  onProjectFilterChange: (projectId: number | null) => void
  /** Inbox deep-link: open this task's detail on the board. */
  openTaskId?: number | null
  openTaskNode?: string
  logicalProjectId?: string
  projectNode?: string
  onDeepLinkConsumed?: () => void
}

type ChannelTarget = { nodeId?: string; channelId?: number; messageId?: number | null }

export function MobileChannelScreen(props: BoardProps) {
  const { channel } = props
  const [channelProject, setChannelProject] = useState<number | null>(null)
  const [machine, setMachine] = useState('all')
  const [controls, setControls] = useState<TaskViewControls>(DEFAULT_CONTROLS)
  const machines = useMachineBoards(true)
  const nodeId = channel?.nodeId
  const selectChannel = (target: ChannelTarget) => {
    if (target.nodeId !== nodeId) setChannelProject(null)
    useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', ...target })
  }
  const leave = () => selectChannel({})
  const top = useMobileTopInset()
  const offline = !!nodeId && !machines.discovering && !machines.boards.some((b) => b.nodeId === nodeId && b.online)
  useBackHandler(offline, leave, { preview: 'blank' })
  if (nodeId && machines.discovering) return <Loading className="h-full" />
  if (offline) {
    return (
      <div className="space-y-4 px-5" style={{ paddingTop: top }}>
        <p>
          <FormattedMessage id="machine.offlineNotice" defaultMessage="This machine is offline." />
        </p>
        <button className="h-12 text-tint" onClick={leave}>
          {machines.currentLabel ? (
            <FormattedMessage
              id="machine.switchTo"
              defaultMessage="Switch to {name}"
              values={{ name: machines.currentLabel }}
            />
          ) : (
            <FormattedMessage id="machine.switchToThis" defaultMessage="Switch to this machine" />
          )}
        </button>
      </div>
    )
  }
  return (
    <ChannelScope key={nodeId ?? LOCAL_NODE} nodeId={nodeId} onExit={leave}>
      <BoardContent
        {...props}
        machines={machines}
        machine={machine}
        setMachine={setMachine}
        controls={controls}
        setControls={setControls}
        selectChannel={selectChannel}
        projectFilter={channel ? channelProject : props.projectFilter}
        onProjectFilterChange={channel ? setChannelProject : props.onProjectFilterChange}
      />
    </ChannelScope>
  )
}

function BoardContent({
  machines: { boards, currentLabel },
  onBoardBack,
  channel,
  selectChannel,
  onChannelTask,
  machine,
  setMachine,
  controls,
  setControls,
  keyboardOpen = false,
  projectFilter,
  onProjectFilterChange,
  openTaskId,
  openTaskNode,
  logicalProjectId,
  projectNode,
  onDeepLinkConsumed,
  onImmersiveChange,
  onOpenChat,
}: BoardProps & {
  machines: ReturnType<typeof useMachineBoards>
  selectChannel: (target: ChannelTarget) => void
  machine: string
  setMachine: (id: string) => void
  controls: TaskViewControls
  setControls: React.Dispatch<React.SetStateAction<TaskViewControls>>
}) {
  const pageVisible = usePageVisible()
  const intl = useIntl()
  const section = channel ? 'channels' : 'tasks'
  const projects = useProjectStore((s) => projectsOn(s, channel?.nodeId))
  const setActiveWorkspace = useProjectStore((s) => s.setActiveWorkspace)
  const loadTasks = useTaskStore((s) => s.load)
  const [taskDetailOpen, setTaskDetailOpen] = useState(false)
  const scoped = useLogicalProject(logicalProjectId ?? null, projectNode)
  const linkedTaskIds = logicalProjectId
    ? new Set(
        scoped.data?.links.flatMap(({ target }) =>
          target.kind === 'task' && target.nodeId === scoped.data?.coordinatorRef.nodeId ? [target.id] : [],
        ),
      )
    : undefined

  const activeChannelId = channel?.channelId
  const setActiveChannel = useScopedChannelStore((s) => s.setActiveChannel)
  const loadAgents = useScopedChannelStore((s) => s.loadAgents)
  const loadChannels = useScopedChannelStore((s) => s.loadChannels)
  const loadSessions = useScopedChannelStore((s) => s.loadSessions)
  const createChannel = useScopedChannelStore((s) => s.createChannel)

  // Task assignees open over the board.
  const [agentsOpen, setAgentsOpen, resetAgentsOpen] = useResettableState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  // A channel can optionally be linked to a repository.
  const [newProjectId, setNewProjectId] = useState<number | null>(null)
  // Deep-link target forwarded to TasksPage.
  const [pendingTask, setPendingTask, resetPendingTask] = useResettableState<{ id: number; nodeId?: string }>()
  const [channelFocus, setChannelFocus, resetChannelFocus] = useResettableState<{
    channelId: number
    messageId: number
  } | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const agents = useScopedChannelStore((s) => s.agents)
  const topInset = useMobileTopInset()
  const floatingOffset = useFloatingHeaderOffset()
  const contentOffset = useMobileContentOffset()
  const contentBottom = useMobileContentBottom()
  const searchInBar = !!useContext(MobileHeaderContext)?.nativeRootHeaders
  const [search, setSearch] = useState('')

  const showingTaskDetail = section === 'tasks' && taskDetailOpen
  // Android back / the iOS top bar's back pops one page at a time.
  const detailOpen = activeChannelId != null || agentsOpen || newTaskOpen
  const previewList = usePageBack(detailOpen, () => {
    if (newTaskOpen) setNewTaskOpen(false)
    else if (activeChannelId != null) {
      setActiveChannel(null)
      selectChannel({ nodeId: channel?.nodeId })
    } else setAgentsOpen(false)
  })

  const immersive = (detailOpen && !previewList) || showingTaskDetail
  useEffect(() => {
    onImmersiveChange?.(immersive)
  }, [immersive, onImmersiveChange])
  useEffect(() => () => onImmersiveChange?.(false), [onImmersiveChange])

  useEffect(() => {
    setActiveChannel(activeChannelId ?? null)
  }, [setActiveChannel, activeChannelId, channel?.messageId])
  // The message to jump to, taken once per navigation.
  const focusKey = `${activeChannelId}:${channel?.messageId}`
  const [followed, setFollowed] = useState<string | null>(null)
  if (followed !== focusKey) {
    setFollowed(focusKey)
    resetChannelFocus(
      activeChannelId != null && channel?.messageId != null
        ? { channelId: activeChannelId, messageId: channel.messageId }
        : null,
    )
  }

  useEffect(() => {
    if (!channel?.nodeId) void Promise.all([loadAgents(), loadChannels(null), loadSessions(null), loadTasks(null)])
  }, [loadAgents, loadChannels, loadSessions, loadTasks, channel?.nodeId])

  const openTask = (id: number) => {
    setActiveChannel(null)
    onChannelTask(id)
  }

  // Let TasksPage consume the target after the board mounts.
  const taskLink = openTaskId == null ? null : `${openTaskNode ?? ''}:${openTaskId}`
  const [takenLink, setTakenLink] = useState<string | null>(null)
  if (takenLink !== taskLink) {
    setTakenLink(taskLink)
    if (openTaskId != null) {
      resetAgentsOpen(false)
      resetPendingTask({ id: openTaskId, nodeId: openTaskNode })
    }
  }
  useEffect(() => {
    if (openTaskId == null) return
    setActiveChannel(null)
    onDeepLinkConsumed?.()
  }, [openTaskId, openTaskNode, onDeepLinkConsumed, setActiveChannel])

  const openWorkspace = (workspaceId: number, onNode?: string) => {
    const nodeId = onNode ?? channel?.nodeId
    const project = projectsOn(useProjectStore.getState(), nodeId).find((p) =>
      p.workspaces.some((w) => w.id === workspaceId),
    )
    if (project) setActiveWorkspace(workspaceId, project.id, nodeId)
  }

  let detail: ReactNode
  if (newTaskOpen) {
    const cancel = () => setNewTaskOpen(false)
    const initial = projectFilter != null ? LOCAL_NODE : machine === 'all' ? undefined : machine
    detail = (
      <CreateOnMachine initial={initial} onClose={cancel}>
        {(nodeId) => {
          const board = boards.find((b) => b.nodeId === nodeId)
          if (nodeId && !board?.online)
            return (
              <div className="grid h-full place-content-center gap-3 text-center">
                <FormattedMessage id="machine.unavailableNotice" defaultMessage="This machine is unavailable." />
                <button className="p-3 text-tint" onClick={cancel}>
                  <FormattedMessage id="common.back" defaultMessage="Back" />
                </button>
              </div>
            )
          return (
            <MobileNewTaskPage
              nodeId={nodeId}
              taskStore={board?.store}
              agents={board?.agents ?? agents}
              defaultProjectId={nodeId ? null : projectFilter}
              keyboardOpen={keyboardOpen}
              onCancel={cancel}
              onCreated={(id) => {
                setNewTaskOpen(false)
                setPendingTask({ id, nodeId })
              }}
            />
          )
        }}
      </CreateOnMachine>
    )
  } else if (activeChannelId != null) {
    detail = (
      <div className="h-full" style={{ paddingTop: floatingOffset ? undefined : topInset }}>
        <ChannelChat
          key={activeChannelId}
          channelId={activeChannelId}
          onBack={() => {
            setActiveChannel(null)
            selectChannel({ nodeId: channel?.nodeId })
          }}
          floatingHeaderOffset={floatingOffset}
          mobileKeyboardOpen={keyboardOpen}
          onOpenTask={openTask}
          focusMessageId={channelFocus?.channelId === activeChannelId ? channelFocus.messageId : null}
          onFocusConsumed={() => setChannelFocus(null)}
        />
      </div>
    )
  } else if (agentsOpen) {
    detail = (
      <AgentsPage projectId={projectFilter} onBack={() => setAgentsOpen(false)} onOpenWorkspace={openWorkspace} />
    )
  }

  const page = detail && (
    <div className="h-full" hidden={previewList}>
      <PageVisibleContext value={pageVisible && !previewList}>{detail}</PageVisibleContext>
    </div>
  )
  const { mutate: create } = useMutation({
    mutationFn: ({ projectId, name }: { projectId: number | null; name: string }) => createChannel(projectId, name),
    onSuccess: (created, { projectId }) => {
      if (projectFilter != null && projectId !== projectFilter) onProjectFilterChange(null)
      setNewName('')
      setSearch('')
      setCreating(false)
      selectChannel({ nodeId: channel?.nodeId, channelId: created.id })
    },
    onError: (error) => toast.error(error.message || 'Failed to create channel'),
  })
  if (detailOpen && !previewList) return page

  const createNew = (projectId: number | null, nameArg?: string) => {
    const name = (nameArg ?? newName).trim()
    if (name) create({ projectId, name })
  }

  // Packaged apps: the system alert with a text field is the native shape of
  // "name one thing" — when the project is already known. Across projects the
  // web sheet asks for both.
  const startCreating = async () => {
    const filtered = projects.find((p) => p.id === projectFilter) ?? null
    if (!filtered || !hasNativeTabBar()) {
      setNewProjectId(filtered?.id ?? null)
      setCreating(true)
      return
    }
    const answer = await NativeShell.promptText({
      title: intl.formatMessage(
        { id: 'mobile.channel.newChannelIn', defaultMessage: 'New channel in {project}' },
        { project: filtered.name },
      ),
      placeholder: intl.formatMessage({ id: 'mobile.channel.namePlaceholder', defaultMessage: 'channel-name' }),
      confirmLabel: intl.formatMessage({ id: 'common.create', defaultMessage: 'Create' }),
      cancelLabel: intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' }),
    }).catch(() => null)
    if (!answer) {
      setNewProjectId(filtered.id)
      setCreating(true)
    } else if (answer.value) createNew(filtered.id, answer.value)
  }

  const repositories = [
    { id: null, name: intl.formatMessage({ id: 'channel.noRepository', defaultMessage: 'No repository' }) },
    ...projects,
  ]
  const createSheet = (
    <MobileSheet
      open={creating}
      onClose={() => setCreating(false)}
      title={intl.formatMessage({ id: 'mobile.channel.newChannel', defaultMessage: 'New channel' })}
    >
      <div className="min-w-0 space-y-3 px-2 py-1">
        <div className="flex flex-wrap gap-1.5">
          {repositories.map((p) => (
            <button
              key={p.id ?? 'none'}
              type="button"
              onClick={() => setNewProjectId(p.id)}
              className={cn(
                'flex min-w-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] transition-colors',
                newProjectId === p.id
                  ? 'border-border/60 bg-row-selected text-foreground'
                  : 'border-border/50 text-muted-foreground hover:bg-row-hover',
              )}
            >
              <Folder className="size-3.5 shrink-0" />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') createNew(newProjectId)
          }}
          placeholder={intl.formatMessage({ id: 'mobile.channel.namePlaceholder', defaultMessage: 'channel-name' })}
          className="h-11 text-base md:text-base"
        />
        <button
          type="button"
          onClick={() => createNew(newProjectId)}
          disabled={!newName.trim()}
          className="w-full min-w-0 rounded-lg border border-border/50 bg-muted/30 px-4 py-2 text-base font-medium text-foreground/85 hover:bg-row-hover disabled:opacity-40"
        >
          <FormattedMessage id="common.create" defaultMessage="Create" />
        </button>
      </div>
    </MobileSheet>
  )

  const filtering =
    projectFilter != null ||
    (section === 'tasks' &&
      (controls.status !== 'all' ||
        controls.priority !== 'all' ||
        controls.assignee !== 'all' ||
        controls.showArchived))

  // Each list has its own project filter. Only tasks have grouping controls.
  const choice = (id: string, label: string, selected: boolean): MobileMenuNode => ({
    kind: 'item',
    id,
    label,
    selected,
  })
  // A submenu's row names its current choice.
  const submenu = (id: string, label: string, children: MobileMenuNode[]): MobileMenuNode => ({
    kind: 'group',
    id,
    label,
    detail: children.find((c) => c.kind === 'item' && c.selected)?.label,
    children,
  })
  const allProjects = intl.formatMessage({ id: 'board.allProjects', defaultMessage: 'All projects' })
  const menuNodes: MobileMenuNode[] = [
    {
      kind: 'group',
      id: 'project',
      label: intl.formatMessage({ id: 'task.new.project', defaultMessage: 'Repository' }),
      inline: true,
      children: [
        choice('project:all', allProjects, projectFilter == null),
        ...projects.map((p) => choice(`project:${p.id}`, p.name, p.id === projectFilter)),
      ],
    },
  ]
  if (section === 'channels' && boards.length)
    menuNodes.unshift({
      kind: 'group',
      id: 'channel-machine',
      label: 'Machine',
      inline: true,
      children: [
        choice('host:local', currentLabel ?? 'This machine', !channel?.nodeId),
        ...boards.filter((b) => b.online).map((b) => choice('host:' + b.nodeId, b.label, channel?.nodeId === b.nodeId)),
      ],
    })
  if (section === 'tasks') {
    if (!logicalProjectId && boards.length)
      menuNodes.unshift({
        kind: 'group',
        id: 'machines',
        label: 'Machine',
        inline: true,
        children: [
          choice('machine:all', 'All machines', machine === 'all'),
          choice('machine:local', currentLabel ?? 'This machine', machine === LOCAL_NODE),
          ...boards.map((board) => choice('machine:' + board.nodeId, board.label, machine === board.nodeId)),
        ],
      })
    const all = (id: string, fallback: string) => intl.formatMessage({ id, defaultMessage: fallback })
    menuNodes.push({
      kind: 'group',
      id: 'view',
      label: intl.formatMessage({ id: 'mobile.board.menu.view', defaultMessage: 'View' }),
      inline: true,
      children: [
        submenu(
          'groupBy',
          intl.formatMessage({ id: 'mobile.board.menu.groupBy', defaultMessage: 'Group by' }),
          (
            [
              ['status', 'Status'],
              ['priority', 'Priority'],
              ['assignee', 'Assignee'],
            ] as const
          ).map(([key, fallback]) =>
            choice(
              `groupBy:${key}`,
              intl.formatMessage({ id: `task.groupBy.${key}`, defaultMessage: fallback }),
              controls.groupBy === key,
            ),
          ),
        ),
        submenu('status', intl.formatMessage({ id: 'task.groupBy.status', defaultMessage: 'Status' }), [
          choice('status:all', all('task.toolbar.allStatus', 'All status'), controls.status === 'all'),
          ...TASK_STATUSES.map((st) =>
            choice(`status:${st}`, intl.formatMessage(STATUS_MESSAGES[st]), controls.status === st),
          ),
        ]),
        submenu('priority', intl.formatMessage({ id: 'task.groupBy.priority', defaultMessage: 'Priority' }), [
          choice('priority:all', all('task.toolbar.allPriority', 'All priority'), controls.priority === 'all'),
          ...[...TASK_PRIORITIES]
            .reverse()
            .map((p) =>
              choice(`priority:${p}`, intl.formatMessage(priorityMessage(p)), controls.priority === String(p)),
            ),
        ]),
        submenu('assignee', intl.formatMessage({ id: 'task.assignee', defaultMessage: 'Assignee' }), [
          choice('assignee:all', all('task.toolbar.allAssignees', 'All assignees'), controls.assignee === 'all'),
          choice(
            'assignee:unassigned',
            intl.formatMessage({ id: 'task.unassigned', defaultMessage: 'Unassigned' }),
            controls.assignee === 'unassigned',
          ),
          ...agents.map((a) => choice('assignee:' + a.id, a.name, controls.assignee === String(a.id))),
          ...boards.flatMap((b) =>
            b.agents.map((a) => {
              const key = boardKey(b.nodeId, a.id)
              return choice('assignee:' + key, a.name + ' · ' + b.label, controls.assignee === key)
            }),
          ),
        ]),
        choice(
          'archived',
          intl.formatMessage({ id: 'mobile.board.menu.showArchived', defaultMessage: 'Show archived' }),
          controls.showArchived,
        ),
      ],
    })
    // A command, not a choice: no `selected`, so nothing ticks it.
    menuNodes.push({
      kind: 'item',
      id: 'agents',
      label: intl.formatMessage({ id: 'channel.section.agents', defaultMessage: 'Bots' }),
    })
  }

  const selectMenu = (id: string) => {
    const [key, ...parts] = id.split(':')
    const value = parts.join(':')
    if (key === 'host') {
      selectChannel({ nodeId: value === LOCAL_NODE ? undefined : value })
    } else if (key === 'machine') {
      setMachine(id.slice('machine:'.length))
      onProjectFilterChange(null)
    } else if (key === 'project') {
      if (section === 'tasks') setMachine(value === 'all' ? 'all' : LOCAL_NODE)
      onProjectFilterChange(value === 'all' ? null : Number(value))
    } else if (key === 'groupBy') setControls((c) => ({ ...c, groupBy: value as GroupBy }))
    else if (key === 'status' || key === 'priority' || key === 'assignee') setControls((c) => ({ ...c, [key]: value }))
    else if (key === 'archived') setControls((c) => ({ ...c, showArchived: !c.showArchived }))
    else if (key === 'agents') setAgentsOpen(true)
  }

  return (
    <>
      {page}
      <div className="flex h-full flex-col">
        {!showingTaskDetail && (
          <MobileHeader
            title={
              channel && !searchInBar
                ? intl.formatMessage({ id: 'mobile.channel.channels', defaultMessage: 'Channels' })
                : undefined
            }
            search={
              channel && searchInBar
                ? {
                    placeholder: intl.formatMessage({ id: 'channel.search', defaultMessage: 'Search channels' }),
                    query: search,
                    onChange: setSearch,
                  }
                : undefined
            }
            navigation={
              channel
                ? undefined
                : {
                    title: logicalProjectId
                      ? (scoped.data?.name ?? 'Project tasks')
                      : intl.formatMessage({ id: 'sidebar.board', defaultMessage: 'Board' }),
                    subtitle: logicalProjectId
                      ? intl.formatMessage({ id: 'mobile.board.tasks', defaultMessage: 'Tasks' })
                      : undefined,
                    onBack: onBoardBack,
                    onTitlePress: logicalProjectId ? onBoardBack : undefined,
                  }
            }
            menu={{
              label: intl.formatMessage({ id: 'mobile.board.filter', defaultMessage: 'Filter' }),
              // Filled while anything narrows the list, so a short list explains itself.
              icon: <ListFilter className={cn('size-[18px]', filtering && 'text-foreground')} />,
              symbol: filtering ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle',
              nodes: logicalProjectId ? menuNodes.filter((n) => n.id !== 'project' && n.id !== 'agents') : menuNodes,
              onSelect: selectMenu,
            }}
            actions={
              logicalProjectId
                ? []
                : [
                    {
                      id: 'new',
                      label:
                        section === 'tasks'
                          ? intl.formatMessage({ id: 'task.toolbar.newTask', defaultMessage: 'New task' })
                          : intl.formatMessage({ id: 'mobile.channel.newChannel', defaultMessage: 'New channel' }),
                      icon: <Plus className="size-[18px]" />,
                      symbol: 'plus',
                      onClick: () => (section === 'tasks' ? setNewTaskOpen(true) : void startCreating()),
                    },
                  ]
            }
          />
        )}

        <div
          className="min-h-0 flex-1"
          style={showingTaskDetail && !floatingOffset ? { paddingTop: topInset } : undefined}
        >
          {section === 'tasks' ? (
            <TasksPage
              projectFilter={projectFilter}
              onOpenWorkspace={openWorkspace}
              onOpenChat={onOpenChat}
              onOpenChannel={(channelId, messageId, nodeId) => {
                selectChannel({ channelId, messageId, nodeId })
              }}
              initialTaskId={pendingTask?.id}
              initialTaskNode={pendingTask?.nodeId}
              onInitialTaskConsumed={() => setPendingTask(undefined)}
              onDetailChange={setTaskDetailOpen}
              boards={boards}
              linkedTaskIds={linkedTaskIds}
              pendingScope={!!logicalProjectId && scoped.isPending}
              machine={logicalProjectId ? (projectNode ?? LOCAL_NODE) : projectFilter != null ? LOCAL_NODE : machine}
              localLabel={currentLabel}
              initialView="list"
              showNewTask={false}
              controls={controls}
              listTopOffset={contentOffset}
              listBottomOffset={contentBottom}
            />
          ) : (
            <MobileChannelList
              search={search}
              onSearch={searchInBar ? undefined : setSearch}
              repositories={repositories}
              projectFilter={projectFilter}
              machine={
                boards.length ? (boards.find((b) => b.nodeId === channel?.nodeId)?.label ?? currentLabel) : undefined
              }
              onOpen={(channelId) => selectChannel({ channelId, nodeId: channel?.nodeId })}
            />
          )}
        </div>
        {createSheet}
      </div>
    </>
  )
}

/**
 * The agents tasks are assigned to, pushed over the tasks: one opens its sessions here (stop /
 * reset); the button in the bar creates and edits them.
 */
function AgentsPage({
  projectId,
  onBack,
  onOpenWorkspace,
}: {
  projectId: number | null
  onBack: () => void
  onOpenWorkspace: (workspaceId: number) => void
}) {
  const intl = useIntl()
  const agents = useScopedChannelStore((s) => s.agents)
  const offset = useFloatingHeaderOffset()
  const contentBottom = useMobileContentBottom()
  const [detail, setDetail] = useState<Agent | null>(null)

  return (
    <div className="flex h-full flex-col">
      <MobilePageBar
        navigation={{ title: intl.formatMessage({ id: 'channel.section.agents', defaultMessage: 'Bots' }), onBack }}
        actions={[
          {
            id: 'manage-bots',
            label: intl.formatMessage({ id: 'bots.manage', defaultMessage: 'Manage bots' }),
            symbol: 'slider.horizontal.3',
            icon: <Settings2 />,
            onClick: () => useNavigationStore.getState().showMain({ kind: 'bots' }),
          },
        ]}
      />

      <div className="min-h-0 flex-1">
        {agents.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
            <Bot className="size-6 text-muted-foreground/70" />
            <p className="text-base font-medium text-foreground/85">
              <FormattedMessage id="channel.noAgents" defaultMessage="No bots yet" />
            </p>
          </div>
        ) : (
          <div
            className="h-full overflow-y-auto p-2"
            style={{
              paddingTop: offset && `calc(${offset} + 0.5rem)`,
              paddingBottom: `calc(${contentBottom} + 0.5rem)`,
            }}
          >
            {agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => setDetail(agent)}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-secondary-hover"
              >
                <AgentAvatar provider={agent.provider} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base text-foreground/85">{agent.name}</span>
                  <span className="block truncate text-[13px] text-muted-foreground">
                    {agent.provider}
                    {agent.model ? ` · ${agent.model}` : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {detail && (
        <ProjectAgentDialog
          agent={detail}
          projectId={projectId}
          onClose={() => setDetail(null)}
          onOpenWorkspace={(id) => {
            setDetail(null)
            onOpenWorkspace(id)
          }}
        />
      )}
    </div>
  )
}

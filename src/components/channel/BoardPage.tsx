import { LoadFailed } from '@/components/ui/load-state'
import { TitlebarSlot, TitlebarTitle } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { MachineSelect, MachineUnavailable, useMachineTarget } from '@/components/coordinator/MachineTarget'
import { useNavigationStore } from '@/stores/navigation-store'
import { ChannelScope } from './ChannelScope'
import { useCallback, useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AgentStackIcon } from '@/components/icons/AgentStackIcon'
import { useLogicalProject } from '@/lib/coordinator-queries'
import { Plus, X } from 'lucide-react'
import { LOCAL_NODE, nodeIdOf } from '@/lib/chat-ref'
import { useMachineBoards } from '@/lib/machine-task-queries'
import { MachineFilter, distinctMachineLabel } from '@/components/coordinator/MachineFilter'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { PageVisibleContext, usePageVisible } from '@/lib/page-visibility'
import { useChannelStore } from '@/stores/channel-store'
import {
  BOARD_PROJECT_FILTER_KEY,
  channelProjectFilterKey,
  ProjectFilterSelect,
  useProjectFilter,
} from '@/components/project/ProjectFilterSelect'
import { useTaskStore } from '@/stores/task-store'
import { AgentMenu, ProjectAgentDialog } from './AgentMenu'
import { useLocalChannelList } from './ChannelList'
import { ChannelsView } from './ChannelsView'
import { TasksPage } from '@/components/task/TasksPage'
import type { Agent } from '@/types/channel'
import type { SpecChatRef } from '@shared/spec'

export type BoardPageView = 'board' | 'channels'

interface BoardPageProps {
  projectNode?: string
  logicalProjectId?: string
  view: BoardPageView
  /** A task opens its channel, a message its task: the other sidebar entry. */
  onViewChange: (view: BoardPageView) => void
  onOpenWorkspace?: (workspaceId: number, nodeId?: string) => void
  /** Opens a conversation a task links to (a spec's agents and tickets). */
  onOpenChat?: (chat: SpecChatRef) => void
  /** Deep-link target (inbox notification): open this task's detail.
   *  Cleared via {@link onInitialTaskConsumed}. */
  initialTaskId?: number | null
  onInitialTaskConsumed?: () => void
}

/**
 * Every project's tasks (the Board) or channels (Channels), beside the sidebar
 * that has an entry for each. One component serves both so the two views can keep
 * independent filters and link into
 * each other: a task captured from a message opens that message, a message
 * shows the tasks made from it.
 */
export function BoardPage({
  projectNode,
  logicalProjectId,
  view,
  onViewChange,
  onOpenWorkspace,
  onOpenChat,
  initialTaskId,
  onInitialTaskConsumed,
}: BoardPageProps) {
  useLocalChannelList(true)
  const loadAgents = useChannelStore((s) => s.loadAgents)
  const loadSessions = useChannelStore((s) => s.loadSessions)
  const setActiveChannel = useChannelStore((s) => s.setActiveChannel)
  const agentCount = useChannelStore((s) => s.agents.length)
  const loadTasks = useTaskStore((s) => s.load)
  const failed = useTaskStore((s) => s.loadFailed)
  const [filter, changeFilter] = useProjectFilter(BOARD_PROJECT_FILTER_KEY)
  const channel = useMachineTarget()
  const channelFilterKey = channelProjectFilterKey(channel.nodeId)
  const [channelFilter, changeChannelFilter] = useProjectFilter(channelFilterKey, channel.nodeId)
  const route = useNavigationStore((s) => (s.main.kind === 'board' && s.main.view === 'channels' ? s.main : null))
  const chooseChannelHost = channel.select
  useEffect(() => {
    if (route) chooseChannelHost(route.nodeId ?? LOCAL_NODE)
  }, [route, chooseChannelHost])
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [agentsOpen, setAgentsOpen] = useState(false)
  const [detailAgent, setDetailAgent] = useState<Agent | null>(null)
  const [newChannelOpen, setNewChannelOpen] = useState(false)
  // Board and Channels each mount on first visit and then stay, so flipping between them
  // keeps the open channel, the task detail and their scroll.
  const [mountedViews, setMountedViews] = useState<ReadonlySet<BoardPageView>>(() => new Set([view]))
  if (!mountedViews.has(view)) setMountedViews(new Set([...mountedViews, view]))
  const pageVisible = usePageVisible()
  const intl = useIntl()
  const { currentLabel, boards: peers, discovering } = useMachineBoards(mountedViews.has('board'))
  const localLabel = currentLabel ?? intl.formatMessage({ id: 'board.thisMachine', defaultMessage: 'This machine' })
  const hosts = [{ label: localLabel }, ...peers]
  const boards = peers.map((b) => ({ ...b, label: distinctMachineLabel(b.label, b.nodeId, hosts) }))
  const [selection, setSelection] = useState('all')
  const scoped = useLogicalProject(logicalProjectId ?? null, projectNode)
  const linkedTaskIds = logicalProjectId
    ? new Set(
        scoped.data?.links.flatMap(({ target }) =>
          target.kind === 'task' && target.nodeId === scoped.data?.coordinatorRef.nodeId ? [target.id] : [],
        ),
      )
    : undefined
  const machine = logicalProjectId
    ? (projectNode ?? LOCAL_NODE)
    : projectNode && initialTaskId
      ? projectNode
      : boards.length === 0
        ? LOCAL_NODE
        : selection === LOCAL_NODE || boards.some((b) => b.nodeId === selection)
          ? selection
          : 'all'
  const remoteId = boards.find((b) => b.nodeId === machine)?.nodeId
  const [remoteFilter, setRemoteFilter] = useProjectFilter(BOARD_PROJECT_FILTER_KEY + ':' + remoteId, remoteId)
  const localView = view === 'channels' ? !channel.nodeId : machine === LOCAL_NODE
  useEffect(() => {
    if (selection !== 'all' && selection !== LOCAL_NODE && !boards.some((b) => b.nodeId === selection))
      setSelection('all')
  }, [boards, selection])

  // Both views read everything, filtered on the client: switching project or view
  // is instant, and the channel view's task chips need the tasks too.
  useEffect(() => {
    void Promise.allSettled([loadAgents(), loadSessions(null), loadTasks(null)])
    return () => {
      setActiveChannel(null)
    }
  }, [loadAgents, loadSessions, loadTasks, setActiveChannel])

  useEffect(() => {
    if (!pageVisible || !failed) return
    const retry = setInterval(() => void loadTasks(null), 15_000)
    return () => clearInterval(retry)
  }, [pageVisible, failed, loadTasks])

  const openChannel = useCallback((channelId: number, messageId: number | null, nodeId?: string) => {
    useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', channelId, messageId, nodeId })
  }, [])
  const openTask = (taskId: number) => {
    useNavigationStore.getState().showMain({ kind: 'board', view: 'board', nodeId: channel.nodeId }, taskId)
  }
  const showDirectory = (nodeId?: string) => {
    setNewChannelOpen(false)
    useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', nodeId })
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-2 bg-background pr-3">
        {/* An open task or channel fills this with its own crumbs, and the list's title and filters step aside. */}
        <div ref={setSlot} className="peer flex min-w-0 flex-1 items-center gap-1.5 empty:hidden" />
        <TitlebarTitle className="mr-auto peer-[:not(:empty)]:hidden">
          {view === 'board' ? (
            <FormattedMessage id="sidebar.board" defaultMessage="Board" />
          ) : (
            <FormattedMessage id="sidebar.channels" defaultMessage="Channels" />
          )}
        </TitlebarTitle>
        {/* Stays with an open channel: it says which machine the channel is on. */}
        {view === 'channels' && <MachineSelect target={channel} onSelect={(value) => showDirectory(nodeIdOf(value))} />}
        <div className="flex min-w-0 items-center gap-2 peer-[:not(:empty)]:hidden">
          {view === 'channels' && (
            <>
              {channel.online && route?.channelId == null && (
                <ProjectFilterSelect nodeId={channel.nodeId} value={channelFilter} onChange={changeChannelFilter} />
              )}
              <Button
                disabled={!channel.online}
                size="sm"
                variant="ghost"
                className="no-drag h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setNewChannelOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                <FormattedMessage id="mobile.channel.newChannel" defaultMessage="New channel" />
              </Button>
            </>
          )}

          {logicalProjectId && (
            <Button
              size="sm"
              variant="ghost"
              className="no-drag h-7 max-w-52 gap-1 text-xs"
              onClick={() => onViewChange('board')}
              aria-label={intl.formatMessage({ id: 'board.clearProject', defaultMessage: 'Clear project filter' })}
            >
              <span className="truncate">
                {scoped.data?.name ?? intl.formatMessage({ id: 'sidebar.projects', defaultMessage: 'Projects' })}
              </span>
              <X className="size-3.5 shrink-0" />
            </Button>
          )}
          {!logicalProjectId && view === 'board' && boards.length > 0 && (
            <MachineFilter
              value={machine}
              onChange={setSelection}
              machines={[
                {
                  nodeId: LOCAL_NODE,
                  label: localLabel,
                  offline: failed,
                  status: failed
                    ? intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' })
                    : undefined,
                },
                ...boards.map((b) => ({
                  nodeId: b.nodeId!,
                  label: b.label,
                  offline: !b.online,
                  status: b.loading
                    ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })
                    : b.online
                      ? undefined
                      : intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' }),
                  syncedAt: b.syncedAt,
                })),
              ]}
            />
          )}
          {view === 'board' && !logicalProjectId && localView && (
            <ProjectFilterSelect value={filter} onChange={changeFilter} />
          )}
          {view === 'board' && !logicalProjectId && !localView && remoteId && (
            <ProjectFilterSelect nodeId={remoteId} value={remoteFilter} onChange={setRemoteFilter} />
          )}

          {view === 'board' && localView && (
            <Popover open={agentsOpen} onOpenChange={setAgentsOpen}>
              <PopoverTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="no-drag h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <AgentStackIcon className="h-3.5 w-3.5" />
                  <FormattedMessage id="channel.section.agents" defaultMessage="Bots" />
                  {agentCount > 0 && <span className="text-xs tabular-nums text-muted-foreground">{agentCount}</span>}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-0">
                <AgentMenu
                  onOpenAgent={(agent) => {
                    setAgentsOpen(false)
                    setDetailAgent(agent)
                  }}
                  onManageAgents={() => {
                    setAgentsOpen(false)
                    useNavigationStore.getState().showMain({ kind: 'bots' })
                  }}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
      </TitlebarRow>

      <div className="relative flex-1 min-h-0">
        {mountedViews.has('board') && (
          <div className={cn('h-full', view !== 'board' && 'hidden')}>
            <PageVisibleContext value={pageVisible && view === 'board'}>
              <TitlebarSlot value={view === 'board' ? slot : null}>
                {logicalProjectId && scoped.isLoadingError ? (
                  <LoadFailed retry={scoped.refetch} />
                ) : (
                  <TasksPage
                    linkedTaskIds={linkedTaskIds}
                    pendingScope={discovering || (!!logicalProjectId && scoped.isPending)}
                    showNewTask={!logicalProjectId}
                    boards={boards}
                    localLabel={localLabel}
                    machine={machine}
                    projectFilter={logicalProjectId || machine === 'all' ? null : remoteId ? remoteFilter : filter}
                    onOpenWorkspace={onOpenWorkspace}
                    onOpenChat={onOpenChat}
                    onOpenChannel={openChannel}
                    initialTaskNode={projectNode}
                    initialTaskId={initialTaskId}
                    onInitialTaskConsumed={onInitialTaskConsumed}
                  />
                )}
              </TitlebarSlot>
            </PageVisibleContext>
          </div>
        )}
        {mountedViews.has('channels') && (
          <div className={cn('h-full', view !== 'channels' && 'hidden')}>
            <PageVisibleContext value={pageVisible && view === 'channels'}>
              <TitlebarSlot value={view === 'channels' ? slot : null}>
                {route && route.nodeId !== channel.nodeId ? null : !channel.online ? (
                  <MachineUnavailable />
                ) : (
                  <ChannelScope nodeId={channel.nodeId}>
                    <ChannelsView
                      projectFilter={route?.channelId == null ? channelFilter : null}
                      onOpenTask={openTask}
                      newChannelOpen={newChannelOpen}
                      onNewChannelOpenChange={setNewChannelOpen}
                    />
                  </ChannelScope>
                )}
              </TitlebarSlot>
            </PageVisibleContext>
          </div>
        )}
      </div>

      {view === 'board' && detailAgent && (
        <ProjectAgentDialog
          agent={detailAgent}
          projectId={filter}
          onClose={() => setDetailAgent(null)}
          onOpenWorkspace={onOpenWorkspace}
        />
      )}
    </div>
  )
}

import {
  CalendarClock,
  GitPullRequest,
  Search,
  Settings,
  Package,
  LayoutDashboard,
  Shapes,
  SquarePen,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Fragment,
  useCallback,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { SidebarScroll, SidebarSplit } from './SidebarSplit'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { useProjectStore, Project, Workspace } from '@/stores/project-store'
import { useWorkspaceDiffStats } from '@/hooks/useWorkspaceDiffStats'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useEditorStore } from '@/stores/editor-store'
import { useStreamingStore } from '@/stores/streaming-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { trackEvent } from '@/lib/analytics'
import { UpdateReadyPill } from '@/components/update/UpdateReadyPill'
import { AccountUsageRail } from '@/components/app-shell/AccountUsageRail'
import { MachineActionsContext, MachineSwitcher } from '@/components/web/MachineSwitcher'
import { LEFT_SIDEBAR_DEFAULT_WIDTH } from '@/components/app-shell/constants'
import { SidebarDot } from '@/components/coordinator/SidebarDot'
import { SidebarChannelsGroup } from '@/components/channel/SidebarChannelsGroup'
import {
  FocusConversations,
  RecentConversations,
  useActiveAttentionCounts,
} from '@/components/active/ActiveConversations'
import { type OpenChat } from '@/lib/active-conversations'
import { type ChatHistoryListItem } from '@/lib/chat-queries'
import { ChatSearchDialog } from './ChatSearchDialog'
import { DeleteWorktreeDialog } from './DeleteWorktreeDialog'
import { NewProjectDialog } from '@/components/logical-project/NewProjectDialog'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { canOpenApps } from '@/lib/mcp-app-navigation'
import type { Notification } from '@/types/notification'
import { addRepositoryFromDisk, CAN_ADD_REPOSITORY } from '@/lib/add-repository'
import { startNewChat, startNewChatInWorkspace } from '@/lib/new-chat'
import { useAssistantActivity } from '@/components/code-review/parts'
import type { DelegationMachine } from '@shared/delegations'
import { chatTabId, workspaceBucketKey } from '@/lib/chat-ref'
import { ProjectItem, WorkspaceEntry } from './RepositoryTree'
import {
  MachineStrip,
  RemoteMachinesSync,
  RemoteMachineTree,
  useMachinePages,
  useOtherMachines,
  useThisMachine,
} from './RemoteMachineTrees'
import {
  PinnedBots,
  SidebarBotsGroup,
  SidebarGroupHeading,
  SidebarProjectsGroup,
  useGroupCollapsed,
} from '@/components/coordinator/SidebarGroups'
import { useResettableState } from '@/hooks/useResettableState'

/** Placeholder tree while the first `loadProjects` is in flight. */
function WorkspaceListSkeleton() {
  return (
    <div className="px-4" aria-hidden>
      {[3, 2].map((workspaceCount, projectIndex) => (
        <div key={projectIndex} className="pb-3" style={{ opacity: 1 - projectIndex * 0.35 }}>
          <div className="flex items-center gap-2 pb-1">
            <Skeleton className="size-4 shrink-0 rounded" />
            <Skeleton className="h-3.5 w-24" />
          </div>
          {Array.from({ length: workspaceCount }, (_, i) => (
            <div key={i} className="flex items-center gap-2 px-3 py-2">
              <Skeleton className="size-4 shrink-0 rounded" />
              <Skeleton className="h-3.5 flex-1" />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * Where the sidebar sends you is read from and written to the navigation store
 * directly; only opening a Spec goes through `App`, which also has to keep that
 * Spec's conversation mounted.
 */
interface ProjectSidebarProps {
  onOpenSpec?: (taskId: number, projectId: number) => void
  /** Deep-link from an Active row with no tab open to its source (the chat, the task on the Board). */
  onOpenNotification?: (notification: Notification) => void
  /** Open a conversation by id: its tab wherever it is, else a new one in its workspace. */
  onOpenChat?: OpenChat
  width?: number
  maxWidth?: string
}

const noop = () => {}

/**
 * Runs the +N/-N refresh. Its own component because the hook subscribes to how
 * many chats are streaming: called in ProjectSidebar, every turn start and end
 * re-rendered the whole sidebar (~12ms in dev).
 */
function WorkspaceDiffStatsSync() {
  useWorkspaceDiffStats()
  return null
}

interface SidebarNavItemProps extends ComponentProps<'button'> {
  icon: LucideIcon | ComponentType<{ className?: string }>
  label: string
  active?: boolean
  /** At the right end. */
  badge?: ReactNode
}

/** One of the app's destinations above the tree: icon and name, like the tree's rows. */
function SidebarNavItem({ icon: Icon, label, active, badge, className, ...props }: SidebarNavItemProps) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-10',
        active
          ? 'bg-row-selected font-medium text-foreground'
          : 'text-foreground/85 hover:bg-row-hover hover:text-foreground',
        className,
      )}
      {...props}
    >
      <Icon className="size-4 shrink-0 text-foreground/70" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
    </button>
  )
}

/** Its own component: the AI conversations' state changes often, the sidebar around it does not. */
function CodeReviewNavItem({ active, onClick }: { active: boolean; onClick: () => void }) {
  const intl = useIntl()
  const doing = [...useAssistantActivity().values()]
  const waiting = doing.includes('waiting')
  return (
    <SidebarNavItem
      icon={GitPullRequest}
      label={intl.formatMessage({ id: 'codeReview.title', defaultMessage: 'Code Review' })}
      active={active}
      onClick={onClick}
      data-testid="sidebar-code-review"
      badge={
        (waiting || doing.includes('unread')) && (
          <SidebarDot
            className={waiting ? 'bg-accent-warm' : 'bg-tint'}
            label={
              waiting
                ? intl.formatMessage({ id: 'codeReview.activity.waiting', defaultMessage: 'The AI is waiting for you' })
                : intl.formatMessage({ id: 'codeReview.activity.unread', defaultMessage: 'New AI reply' })
            }
          />
        )
      }
    />
  )
}

const NO_MACHINE_PAGES: DelegationMachine[] = []

/** One machine's page in the sidebar: beside the others, scrolling on its own. */
function MachinePage({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div
      inert={!shown}
      aria-hidden={!shown}
      // They share the sidebar's scroll, so one that is away takes no height.
      className={cn('flex w-full shrink-0 flex-col', !shown && 'invisible max-h-0 overflow-hidden')}
    >
      {children}
    </div>
  )
}

/** What the sidebar shows: every project and repository, or what wants the user and then every chat by day. */
function FocusSwitch() {
  const intl = useIntl()
  const focus = useAppShellStore((s) => s.sidebarFocus)
  const setFocus = useAppShellStore((s) => s.setSidebarFocus)
  const { needs, done } = useActiveAttentionCounts()
  const label = intl.formatMessage({ id: 'sidebar.focus', defaultMessage: 'Focus' })
  // In Focus the rows themselves carry the dots.
  const dot = focus ? null : needs > 0 ? (
    <SidebarDot
      className="size-1.5 bg-accent-warm"
      label={intl.formatMessage({ id: 'focus.needs', defaultMessage: 'Needs you' })}
    />
  ) : done > 0 ? (
    <SidebarDot
      className="size-1.5 bg-tint"
      label={intl.formatMessage({ id: 'focus.unread', defaultMessage: 'Unread' })}
    />
  ) : null
  return (
    <SegmentedControl
      aria-label={intl.formatMessage({ id: 'sidebar.view', defaultMessage: 'Sidebar view' })}
      value={focus ? 'focus' : 'all'}
      onValueChange={(view) => setFocus(view === 'focus')}
      options={[
        {
          value: 'all',
          label: intl.formatMessage({ id: 'inbox.filter.all', defaultMessage: 'All' }),
          testId: 'sidebar-all-button',
        },
        {
          value: 'focus',
          label: (
            <>
              {label}
              {dot && <span className="-mx-1">{dot}</span>}
            </>
          ),
          testId: 'sidebar-focus-button',
        },
      ]}
    />
  )
}

const sidebarIconButtonClassName = 'h-6 w-6 rounded-md text-muted-foreground hover:text-foreground'

/**
 * The sidebar, one column like Codex's: the app's destinations on top, then
 * the projects (each workspace with its latest conversations), then Settings
 * and the account's usage at the foot. Pages that used to keep a list here
 * (Schedule, Plugins, Apps) carry their own now. Collapsed, the
 * whole column goes; the content keeps its width and is clipped meanwhile.
 */
export function ProjectSidebar({
  onOpenSpec,
  onOpenNotification,
  onOpenChat,
  width = LEFT_SIDEBAR_DEFAULT_WIDTH,
  maxWidth,
}: ProjectSidebarProps) {
  const intl = useIntl()
  const machine = useContext(MachineActionsContext)
  const repositoriesLabel = intl.formatMessage({ id: 'sidebar.repositories', defaultMessage: 'Repositories' })
  const repositoriesCollapsed = useGroupCollapsed('repositories')
  const focusLabel = intl.formatMessage({ id: 'sidebar.focus', defaultMessage: 'Focus' })
  const addRepositoryLabel = intl.formatMessage({ id: 'sidebar.addRepository', defaultMessage: 'Add repository' })
  const mainView = useNavigationStore((s) => s.main)
  const showMain = useNavigationStore((s) => s.showMain)
  const showWorkbench = useNavigationStore((s) => s.showWorkbench)
  const openPage = useNavigationStore((s) => s.openPage)
  const projectSourceChat = useCoordinatorUiStore((s) => s.projectSourceChat)
  const setProjectSourceChat = useCoordinatorUiStore((s) => s.setProjectSourceChat)
  const searchOpen = useAppShellStore((s) => s.chatSearchOpen)
  const setSearchOpen = useAppShellStore((s) => s.setChatSearchOpen)
  const searchLabel = intl.formatMessage({ id: 'chatSearch.title', defaultMessage: 'Search all chats' })
  const sidebarFocus = useAppShellStore((s) => s.sidebarFocus)
  const activeSpecId = mainView.kind === 'spec' ? mainView.taskId : null
  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.projectsLoaded)
  const activeWorkspaceId = useProjectStore((s) => s.activeWorkspaceId)
  // The current workspace's machine: this tree's ids mean nothing on another one.
  const activeNodeId = useProjectStore((s) => s.activeNodeId)
  const otherMachines = useOtherMachines()
  const thisMachine = useThisMachine()
  const machinePages = useMachinePages(otherMachines)
  const remoteProjects = useProjectStore((s) => s.remoteProjects)
  const localLabel =
    thisMachine.label ?? intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' })
  // Whose tree shows (null: this machine's). Looking at another machine's does
  // not make it current; the current workspace changing brings its machine's into view.
  const [pickedNodeId, setPickedNodeId, resetPickedNodeId] = useResettableState(activeNodeId)
  const activeKey = activeWorkspaceId == null ? null : workspaceBucketKey(activeWorkspaceId, activeNodeId)
  const [followedKey, setFollowedKey] = useState(activeKey)
  if (followedKey !== activeKey) {
    setFollowedKey(activeKey)
    resetPickedNodeId(activeNodeId)
  }
  const pages = sidebarFocus ? NO_MACHINE_PAGES : machinePages
  // 0 is this machine, also while the picked one has no page (went offline).
  const pageIndex = pages.findIndex((machine) => machine.nodeId === pickedNodeId) + 1
  const shownNodeId = pageIndex === 0 ? null : pickedNodeId
  const setActiveWorkspace = useProjectStore((s) => s.setActiveWorkspace)
  const setProjectPinned = useProjectStore((s) => s.setProjectPinned)
  const [projectErrors, setProjectErrors] = useState<Record<string, string | null>>({})
  const [deleteWorktreeTarget, setDeleteWorktreeTarget] = useState<{ project: Project; workspace: Workspace } | null>(
    null,
  )
  const handleDeleteWorktree = useCallback((project: Project, workspace: Workspace) => {
    setDeleteWorktreeTarget({ project, workspace })
  }, [])

  const clearUnseen = useStreamingStore((s) => s.clearUnseen)
  const root = useRef<HTMLDivElement>(null)

  // A row took the user somewhere else: focus leaves the sidebar rather than
  // sit on a row that is no longer what is on screen. Stable, so the memoized rows keep.
  const afterNavigate = useCallback(() => {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && root.current?.contains(focused)) focused.blur()
  }, [])

  const handleOpenSpec = useCallback(
    (taskId: number, projectId: number) => {
      onOpenSpec?.(taskId, projectId)
      afterNavigate()
    },
    [onOpenSpec, afterNavigate],
  )

  // Clear unseen when user switches to a workspace. Tabs are read at click time
  // rather than subscribed: they change on every send (chat id, title, draft),
  // and subscribing re-rendered the whole sidebar each time (~12ms in dev).
  const handleSelectWorkspace = useCallback(
    (workspaceId: number, projectId: number) => {
      const { currentWorkspaceId, tabs: currentTabs, workspaceStates } = useEditorStore.getState()
      const tabs = workspaceId === currentWorkspaceId ? currentTabs : (workspaceStates[String(workspaceId)]?.tabs ?? [])
      const chatTabIds = tabs.filter((t) => t.type === 'chat').map((t) => t.id)
      if (chatTabIds.length > 0) clearUnseen(chatTabIds)
      setActiveWorkspace(workspaceId, projectId)
      // Picking a workspace leaves the Assistant / Board view.
      showWorkbench()
      afterNavigate()
    },
    [clearUnseen, setActiveWorkspace, showWorkbench, afterNavigate],
  )

  // Another machine's workspace: that machine becomes the workbench's.
  const handleSelectRemoteWorkspace = useCallback(
    (nodeId: string, workspaceId: number, projectId: number) => {
      const { currentWorkspaceId, currentNodeId, tabs: currentTabs, workspaceStates } = useEditorStore.getState()
      const tabs =
        workspaceId === currentWorkspaceId && currentNodeId === nodeId
          ? currentTabs
          : (workspaceStates[workspaceBucketKey(workspaceId, nodeId)]?.tabs ?? [])
      const chatTabIds = tabs.filter((t) => t.type === 'chat').map((t) => t.id)
      if (chatTabIds.length > 0) clearUnseen(chatTabIds)
      setActiveWorkspace(workspaceId, projectId, nodeId)
      showWorkbench()
      afterNavigate()
    },
    [clearUnseen, setActiveWorkspace, showWorkbench, afterNavigate],
  )

  const handleNewChatInRemoteWorkspace = useCallback(
    (nodeId: string, workspaceId: number, projectId: number) => {
      void startNewChatInWorkspace(workspaceId, projectId, nodeId)
      afterNavigate()
    },
    [afterNavigate],
  )

  // Another machine's chat opens in its workspace there, like a local one does.
  const handleOpenRemoteChat = useCallback(
    (nodeId: string, chat: ChatHistoryListItem, workspaceId: number, projectId: number) => {
      const ref = { nodeId, chatId: chat.id }
      const editor = useEditorStore.getState()
      const existing = editor.findChatTab(ref)
      const targetWorkspace = existing?.workspaceId ?? workspaceId
      const projects = useProjectStore.getState()
      if (projects.activeWorkspaceId !== targetWorkspace || projects.activeNodeId !== nodeId) {
        setActiveWorkspace(targetWorkspace, targetWorkspace === workspaceId ? projectId : undefined, nodeId)
      }
      showWorkbench()
      const tabId = useEditorStore
        .getState()
        .openChatTab(
          existing?.tabId ?? chatTabId(ref),
          chat.title || 'Chat',
          undefined,
          chat.providerId,
          chat.tp === 'subagent' || undefined,
        )
      useEditorStore.getState().setTabChatId(tabId, chat.id)
      afterNavigate()
    },
    [setActiveWorkspace, showWorkbench, afterNavigate],
  )

  const handleNewChatInWorkspace = useCallback(
    (workspaceId: number, projectId: number) => {
      void startNewChatInWorkspace(workspaceId, projectId)
      afterNavigate()
    },
    [afterNavigate],
  )

  const handleOpenChat = useCallback(
    (chat: Pick<ChatHistoryListItem, 'id' | 'tp' | 'title'>, workspaceId?: number) => {
      // Coming back to a chat from the list shows its latest output.
      useNavigationStore.getState().requestChatLatest(chat.id)
      // An agent another machine's conversation started here is listed as a row of its own.
      onOpenChat?.({
        chatId: chat.id,
        workspaceId,
        title: chat.title,
        ...(chat.tp === 'subagent' ? { subAgent: true } : {}),
      })
      afterNavigate()
    },
    [onOpenChat, afterNavigate],
  )

  const handleTogglePin = useCallback(
    (project: Project) => {
      void setProjectPinned(project.id, project.pinnedAt == null).catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    [setProjectPinned],
  )

  const handleAddProject = async () => {
    const createdProject = await addRepositoryFromDisk()
    if (!createdProject) return
    const key = String(createdProject.id)
    setProjectErrors((prev) => ({ ...prev, [key]: null }))
  }

  const isWeb = __APP_TARGET__ === 'web'
  const bottomInset = 'pb-[max(0.5rem,var(--ios-shell-safe-bottom,0px))]'

  return (
    <div
      ref={root}
      data-testid="sidebar"
      className="sidebar-label-fade relative flex h-full min-h-0 select-none flex-col text-sidebar-foreground"
      style={{ width, maxWidth }}
    >
      {searchOpen && <ChatSearchDialog onClose={() => setSearchOpen(false)} onOpen={handleOpenChat} />}
      <DeleteWorktreeDialog target={deleteWorktreeTarget} onClose={() => setDeleteWorktreeTarget(null)} />
      {projectSourceChat && (
        <NewProjectDialog open fromChat={projectSourceChat} onClose={() => setProjectSourceChat()} />
      )}
      <WorkspaceDiffStatsSync />

      {/* Titlebar cell: the traffic lights and the sidebar toggle sit across it. */}
      <div className={cn('h-10 shrink-0', !isWeb && 'drag-region')} />

      {/* What the sidebar shows, with search beside it. */}
      {/* gap-3: Back / Forward above use the same spacing (HISTORY_BUTTON_GAP) and line up with these. */}
      <div className="flex h-10 shrink-0 items-center gap-3 pl-2 pr-3">
        <FocusSwitch />
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="icon"
          className={sidebarIconButtonClassName}
          data-testid="sidebar-search-button"
          onClick={() => setSearchOpen(true)}
          title={searchLabel}
          aria-label={searchLabel}
        >
          <Search className="h-4 w-4" />
        </Button>
      </div>

      {/* Fixed: the destinations used most, whatever the groups below hold. */}
      <nav
        aria-label={intl.formatMessage({ id: 'sidebar.workspaceNavigation', defaultMessage: 'Workspace navigation' })}
        className="shrink-0 space-y-px px-2 py-1"
      >
        <SidebarNavItem
          icon={SquarePen}
          label={intl.formatMessage({ id: 'sidebar.newChat', defaultMessage: 'New chat' })}
          data-testid="sidebar-new-chat"
          onClick={() => void startNewChat()}
        />
        <PinnedBots onNavigate={afterNavigate} />
        <SidebarNavItem
          icon={LayoutDashboard}
          label={intl.formatMessage({ id: 'sidebar.board', defaultMessage: 'Board' })}
          active={mainView.kind === 'board' && mainView.view === 'board'}
          onClick={() => {
            useNavigationStore.getState().showBoard()
            trackEvent('page_opened', { page: 'board' })
          }}
        />
        <SidebarNavItem
          icon={CalendarClock}
          label={intl.formatMessage({ id: 'sidebar.schedule', defaultMessage: 'Schedule' })}
          active={mainView.kind === 'schedule'}
          // From anywhere, and again from a schedule's detail, it lands on the list.
          onClick={() => useNavigationStore.getState().selectSchedule(null)}
        />
        <CodeReviewNavItem
          active={mainView.kind === 'code-review'}
          // Back to the pull request that was open there.
          onClick={() => {
            if (mainView.kind !== 'code-review')
              showMain({ kind: 'code-review', url: useNavigationStore.getState().pullUrl })
          }}
        />
        {!sidebarFocus && (
          <>
            <SidebarNavItem
              icon={Package}
              label={intl.formatMessage({ id: 'sidebar.plugins', defaultMessage: 'Plugins' })}
              active={mainView.kind === 'plugins'}
              onClick={() => {
                const nav = useNavigationStore.getState()
                // Already there: back to the section's landing page.
                if (mainView.kind === 'plugins') {
                  const { section } = nav.pluginsView
                  nav.selectPlugins(section === 'skills' ? { section, skill: null } : { section, pluginId: null })
                } else showMain({ kind: 'plugins' })
              }}
            />
            {canOpenApps() && (
              <SidebarNavItem
                icon={Shapes}
                label={intl.formatMessage({ id: 'sidebar.apps', defaultMessage: 'Apps' })}
                active={mainView.kind === 'apps'}
                onClick={() => showMain({ kind: 'apps' })}
              />
            )}
          </>
        )}
      </nav>
      <RemoteMachinesSync machines={otherMachines} />
      {sidebarFocus ? (
        <SidebarScroll>
          <section aria-label={focusLabel} data-testid="project-tree" className="pt-2">
            <div className="space-y-0.5 pb-3">
              <FocusConversations
                onOpenNotification={onOpenNotification ?? noop}
                onOpenChat={onOpenChat ?? noop}
                onNavigate={afterNavigate}
              />
            </div>
          </section>
        </SidebarScroll>
      ) : (
        <SidebarSplit
          folded={repositoriesCollapsed}
          groups={
            <div className="[&>section]:pt-1">
              <SidebarProjectsGroup onNavigate={afterNavigate} />
              <SidebarBotsGroup onNavigate={afterNavigate} />
              <SidebarChannelsGroup onNavigate={afterNavigate} />
            </div>
          }
        >
          <section aria-label={repositoriesLabel} data-testid="project-tree">
            <SidebarGroupHeading
              group="repositories"
              title={repositoriesLabel}
              {...(CAN_ADD_REPOSITORY && shownNodeId == null
                ? { addLabel: addRepositoryLabel, onAdd: () => void handleAddProject() }
                : {})}
            />
            {!repositoriesCollapsed && (
              <>
                {/* With other machines to show, each is a page beside this one's. */}
                {pages.length > 0 && (
                  <MachineStrip
                    machines={[
                      {
                        nodeId: null,
                        label: localLabel,
                        device: thisMachine.device,
                      },
                      ...pages,
                    ]}
                    selected={shownNodeId}
                    onSelect={setPickedNodeId}
                  />
                )}
                {/* clip, not hidden: nothing may scroll it sideways off its page. */}
                <div className="overflow-clip">
                  <div
                    data-testid="machine-pages"
                    className={cn(
                      'flex items-start motion-reduce:transition-none',
                      pages.length > 0 && 'transition-transform duration-200 ease-out',
                    )}
                    style={{ transform: pageIndex > 0 ? `translateX(-${pageIndex * 100}%)` : undefined }}
                  >
                    <MachinePage shown={pageIndex === 0}>
                      <div className="space-y-0.5 pb-3">
                        {projects.length === 0 && !projectsLoaded ? (
                          // First load with nothing cached. Without this the empty state
                          // shows while the fetch is still out — a lie on web, where it can
                          // take a second.
                          <WorkspaceListSkeleton />
                        ) : projects.length === 0 ? (
                          <p className="px-4 py-2 text-xs text-muted-foreground">
                            {intl.formatMessage({
                              id: 'sidebar.noRepositories',
                              defaultMessage: 'No repositories yet.',
                            })}
                          </p>
                        ) : (
                          projects.map((project, i) => (
                            <Fragment key={project.id}>
                              {/* A hairline where the pinned ones end. */}
                              {i > 0 && projects[i - 1].pinnedAt != null && project.pinnedAt == null && (
                                <div className="mx-3 my-1 border-t border-border/40" />
                              )}
                              <ProjectItem
                                project={project}
                                onSelectWorkspace={handleSelectWorkspace}
                                onNewChatInWorkspace={handleNewChatInWorkspace}
                                onOpenChat={handleOpenChat}
                                // Only one place is "current": while the Assistant is showing, no workspace is.
                                activeWorkspaceId={
                                  mainView.kind !== 'workbench' || activeNodeId != null ? null : activeWorkspaceId
                                }
                                onTogglePin={handleTogglePin}
                                onDeleteWorktree={handleDeleteWorktree}
                                error={projectErrors[String(project.id)] ?? null}
                                activeSpecId={activeSpecId}
                                onOpenSpec={handleOpenSpec}
                              />
                            </Fragment>
                          ))
                        )}
                        {/* Below the tree, this machine's conversations in play across repositories. */}
                        <RecentConversations
                          onOpenNotification={onOpenNotification ?? noop}
                          onOpenChat={onOpenChat ?? noop}
                          onNavigate={afterNavigate}
                        />
                      </div>
                    </MachinePage>
                    {pages.map((machine) => (
                      <MachinePage key={machine.nodeId} shown={machine.nodeId === shownNodeId}>
                        <div className="space-y-0.5 pb-3">
                          <RemoteMachineTree
                            machine={machine}
                            activeWorkspaceId={
                              mainView.kind !== 'workbench' || activeNodeId !== machine.nodeId
                                ? null
                                : activeWorkspaceId
                            }
                            renderWorkspace={(nodeId, workspace, projectId, isActive) => (
                              <WorkspaceEntry
                                key={workspace.id}
                                workspace={workspace}
                                projectId={projectId}
                                nodeId={nodeId}
                                isActive={isActive}
                                onSelectWorkspace={(workspaceId, id) =>
                                  handleSelectRemoteWorkspace(nodeId, workspaceId, id)
                                }
                                onNewChatInWorkspace={(workspaceId, id) =>
                                  handleNewChatInRemoteWorkspace(nodeId, workspaceId, id)
                                }
                                onOpenChat={(chat, workspaceId) =>
                                  handleOpenRemoteChat(nodeId, chat, workspaceId, projectId)
                                }
                              />
                            )}
                          />
                        </div>
                      </MachinePage>
                    ))}
                  </div>
                </div>
              </>
            )}
          </section>
        </SidebarSplit>
      )}

      {/* The foot: Settings, then the app-level status (a pending update, the account's quota). */}
      <footer
        aria-label={intl.formatMessage({ id: 'sidebar.accountUsage', defaultMessage: 'Account usage and settings' })}
        className={cn('flex shrink-0 items-center gap-1 border-t border-border/40 px-2 pt-2', bottomInset)}
      >
        <button
          type="button"
          data-testid="settings-button"
          onClick={() => openPage({ kind: 'settings' })}
          className="@container flex h-8 min-w-8 flex-1 items-center gap-2.5 rounded-lg px-2 text-left text-sm text-foreground/85 transition-colors outline-none hover:bg-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          <Settings className="size-4 shrink-0 text-foreground/70" strokeWidth={1.75} />
          <span className="sr-only @min-[78px]:not-sr-only">
            {intl.formatMessage({ id: 'sidebar.settings', defaultMessage: 'Settings' })}
          </span>
        </button>
        <UpdateReadyPill />
        <AccountUsageRail
          className="flex-row [&>*]:w-9"
          machines={[{ label: localLabel }, ...machinePages.filter((m) => remoteProjects[m.nodeId]?.error == null)]}
          selected={sidebarFocus ? activeNodeId : shownNodeId}
        />
        {machine && <MachineSwitcher machine={machine} />}
      </footer>
    </div>
  )
}

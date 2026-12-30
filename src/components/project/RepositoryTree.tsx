import { memo, useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import {
  ChevronRight,
  CloudOff,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Monitor,
  Pin,
  PinOff,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AgentIcon, useChatAttention } from '@/components/active/ActiveConversations'
import { DiffStatBadges } from '@/components/app-shell/content/review/DiffStats'
import { SpecIcon } from '@/components/icons/SpecIcon'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ContextMenu } from '@/components/ui/context-menu'
import { openChildChat, useChatChildren, useTaskChildChatIds } from '@/hooks/useChatChildren'
import { chatIdOfTab, type ActiveGroup } from '@/lib/active-conversations'
import { childCounts, type ChatChild, type ChildState } from '@/lib/chat-children'
import { useWorkspaceLatestChats, type ChatHistoryListItem } from '@/lib/chat-queries'
import {
  chatRefFromTabId,
  chatRefOf,
  chatRefOfTab,
  localChat,
  sameChat,
  sameNode,
  workspaceBucketKey,
} from '@/lib/chat-ref'
import { fileCitationsToText } from '@/lib/file-citation'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { useWorkspaceDiffStat, type WorkspaceDiffStat } from '@/lib/git-queries'
import { useRemoteMachine } from '@/lib/machine-reachability'
import { cn } from '@/lib/utils'
import { mainWorkspaceOf } from '@/lib/workspace-actions'
import { useEditorStore } from '@/stores/editor-store'
import { isOnNode, useExternalAgentsStore } from '@/stores/external-agents-store'
import { useNavigationStore } from '@/stores/navigation-store'
import {
  projectsOn,
  remoteFoldKey,
  useProjectStore,
  type Project,
  type Workspace,
  type WorkspaceTask,
} from '@/stores/project-store'
import { useStreamingStore } from '@/stores/streaming-store'
import { ChatMenu, RepositoryMenu, WorkspaceMenu } from './sidebar-menus'
import { revealSidebarRow } from './SidebarSplit'
import { projectSidebarEntries } from './workspace-groups'
import { useResettableState } from '@/hooks/useResettableState'

interface ProjectItemProps {
  project: Project
  onSelectWorkspace: (workspaceId: number, projectId: number) => void
  onNewChatInWorkspace: (workspaceId: number, projectId: number) => void
  onOpenChat: OpenTreeChat
  activeWorkspaceId?: number | null
  onTogglePin: (project: Project) => void
  onDeleteWorktree: (project: Project, workspace: Workspace) => void
  error?: string | null
  activeSpecId?: number | null
  onOpenSpec?: (taskId: number, projectId: number) => void
}

const trimSlash = (p: string) => p.replace(/[\\/]+$/, '')

const isMainCheckout = (workspace: Workspace, project: Project) =>
  trimSlash(workspace.worktreePath) === trimSlash(project.rootPath)

/** One repository of this machine: its row, then its workspaces, worktrees and Specs. */
export const ProjectItem = memo(function ProjectItem({
  project,
  onSelectWorkspace,
  onNewChatInWorkspace,
  onOpenChat,
  activeWorkspaceId,
  onTogglePin,
  onDeleteWorktree,
  error,
  activeSpecId,
  onOpenSpec,
}: ProjectItemProps) {
  const intl = useIntl()
  const pinned = project.pinnedAt != null
  const expanded = useProjectStore((s) => s.expandedProjectIds.includes(project.id))
  const collapsed = !expanded
  const ProjectIcon = collapsed ? Folder : FolderOpen
  const setProjectExpanded = useProjectStore((s) => s.setProjectExpanded)
  const containsActiveWorkspace =
    project.workspaces.some((workspace) => workspace.id === activeWorkspaceId) ||
    project.specs?.some((spec) => spec.id === activeSpecId) ||
    project.workspaces.some((workspace) => workspace.task?.id === activeSpecId)
  const pinLabel = pinned
    ? intl.formatMessage({ id: 'sidebar.menu.unpin', defaultMessage: 'Unpin' })
    : intl.formatMessage({ id: 'sidebar.menu.pinToTop', defaultMessage: 'Pin to top' })
  const hiddenSpecIds = useProjectStore((s) => s.hiddenSpecIds)
  const shownSpecIds = useProjectStore((s) => s.shownSpecIds)
  const entries = projectSidebarEntries(project, shownSpecIds, hiddenSpecIds)
  const main = mainWorkspaceOf(project)
  return (
    <Collapsible
      open={expanded}
      onOpenChange={(open) => setProjectExpanded(project.id, open)}
      // An 8px inset, not 16: chat titles need the width more than the margin does.
      className="px-2"
    >
      <ContextMenu
        menu={
          <RepositoryMenu
            project={project}
            onTogglePin={() => onTogglePin(project)}
            onNewChat={main && (() => onNewChatInWorkspace(main.id, project.id))}
          />
        }
      >
        <div
          className={cn(
            'group/project-header relative mb-0.5 flex items-center gap-1 rounded-lg text-sm font-medium text-foreground/80 transition-colors hover:bg-row-hover',
            collapsed && containsActiveWorkspace && 'bg-row-selected text-foreground hover:bg-row-selected',
          )}
        >
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1 pl-2 text-left [@media(pointer:coarse)]:py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label={
                collapsed
                  ? intl.formatMessage(
                      { id: 'sidebar.tree.expand', defaultMessage: 'Expand {name}' },
                      { name: project.name },
                    )
                  : intl.formatMessage(
                      { id: 'sidebar.tree.collapse', defaultMessage: 'Collapse {name}' },
                      { name: project.name },
                    )
              }
              title={project.name}
            >
              <ProjectIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  // Reserve room for the actions only while they are visible.
                  'pr-0 group-hover/project-header:pr-[36px] group-has-[:focus-visible]/project-header:pr-[36px] [@media(hover:none)]:pr-[36px]',
                )}
              >
                {project.name}
              </span>
            </button>
          </CollapsibleTrigger>
          {/* Reveal actions on hover or keyboard focus without covering the name. */}
          <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-4">
            <div
              className={cn(
                'absolute right-[9px] top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity',
                'group-hover/project-header:pointer-events-auto group-hover/project-header:opacity-100',
                'group-has-[:focus-visible]/project-header:pointer-events-auto group-has-[:focus-visible]/project-header:opacity-100',
                // Touch screens have no hover to reveal them, so they sit in flow.
                '[@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
              )}
            >
              <Button
                variant="ghost"
                size="icon"
                className="size-5 rounded-md bg-transparent text-muted-foreground hover:bg-accent-hover hover:text-foreground"
                onClick={() => onTogglePin(project)}
                title={pinLabel}
                aria-label={`${pinLabel} ${project.name}`}
              >
                {pinned ? (
                  <PinOff className="size-3.5" strokeWidth={1.5} />
                ) : (
                  <Pin className="size-3.5" strokeWidth={1.5} />
                )}
              </Button>
            </div>
          </div>
        </div>
      </ContextMenu>
      {error && <div className="mb-2 text-xs text-destructive">{error}</div>}
      <CollapsibleContent>
        {entries.workspaces.length > 0 && (
          <div className="pb-1">
            {[...entries.workspaces]
              .sort((a, b) => Number(isMainCheckout(b, project)) - Number(isMainCheckout(a, project)))
              .map((workspace) => (
                <WorkspaceEntry
                  key={workspace.id}
                  workspace={workspace}
                  projectId={project.id}
                  isActive={activeWorkspaceId === workspace.id}
                  onSelectWorkspace={onSelectWorkspace}
                  onNewChatInWorkspace={onNewChatInWorkspace}
                  onOpenChat={onOpenChat}
                  onDelete={isMainCheckout(workspace, project) ? undefined : () => onDeleteWorktree(project, workspace)}
                />
              ))}
          </div>
        )}
        {entries.dispatched.length > 0 && (
          <DispatchedWorkspacesGroup
            project={project}
            workspaces={entries.dispatched}
            activeWorkspaceId={activeWorkspaceId}
            onSelectWorkspace={onSelectWorkspace}
            onDeleteWorktree={onDeleteWorktree}
          />
        )}
        {entries.specs.length > 0 && (
          <div className="pb-1">
            {entries.specs.map((spec) => (
              <SpecRow
                key={spec.id}
                spec={spec}
                active={activeSpecId === spec.id}
                onSelect={() => onOpenSpec?.(spec.id, project.id)}
              />
            ))}
          </div>
        )}
        {entries.workspaces.length === 0 && entries.dispatched.length === 0 && entries.specs.length === 0 && (
          <div className="px-6 py-3 text-xs text-muted-foreground">
            <FormattedMessage id="sidebar.tree.noWorkspaces" defaultMessage="No workspaces yet." />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
})

/**
 * One workspace row plus its conversations. It subscribes to its own folded
 * flag (a boolean), so folding one workspace re-renders just this entry rather
 * than every project in the tree.
 */
export const WorkspaceEntry = memo(function WorkspaceEntry({
  workspace,
  projectId,
  nodeId,
  isActive,
  onSelectWorkspace,
  onNewChatInWorkspace,
  onOpenChat,
  onDelete,
}: {
  workspace: Workspace
  projectId: number
  /** The workspace's machine (undefined: this one). */
  nodeId?: string
  isActive: boolean
  onSelectWorkspace: ProjectItemProps['onSelectWorkspace']
  onNewChatInWorkspace: ProjectItemProps['onNewChatInWorkspace']
  onOpenChat: ProjectItemProps['onOpenChat']
  /** Offered for a worktree of this machine, not for the repository's own checkout. */
  onDelete?: () => void
}) {
  // Expansion is persisted by workspace id on this machine, and by
  // `<nodeId>:<workspaceId>` on another (ids are only unique per machine).
  const expanded = useProjectStore((s) =>
    nodeId
      ? s.expandedRemoteKeys.includes(remoteFoldKey('workspace', nodeId, workspace.id))
      : s.expandedWorkspaceIds.includes(workspace.id),
  )
  const setStoredExpanded = useProjectStore((s) => s.setWorkspaceExpanded)
  const setRemoteExpanded = useProjectStore((s) => s.setRemoteExpanded)
  const setWorkspaceExpanded = useCallback(
    (id: number, value: boolean) => {
      if (nodeId) setRemoteExpanded(remoteFoldKey('workspace', nodeId, id), value)
      else setStoredExpanded(id, value)
    },
    [nodeId, setStoredExpanded, setRemoteExpanded],
  )
  const { data: stats } = useWorkspaceDiffStat(nodeId, workspace.worktreePath)
  return (
    <>
      <WorkspaceRow
        workspaceId={workspace.id}
        nodeId={nodeId}
        label={workspace.name}
        title={workspace.worktreePath}
        onDelete={onDelete}
        isActive={isActive}
        expanded={expanded}
        stats={stats}
        onSelect={() => {
          // A click on the workspace you are in folds / unfolds its conversations;
          // on another one it goes there, unfolding it if it was folded.
          if (isActive) {
            setWorkspaceExpanded(workspace.id, !expanded)
            return
          }
          if (!expanded) setWorkspaceExpanded(workspace.id, true)
          onSelectWorkspace(workspace.id, projectId)
        }}
        onNewChat={() => {
          // A new chat lands in this list, so show it.
          if (!expanded) setWorkspaceExpanded(workspace.id, true)
          onNewChatInWorkspace(workspace.id, projectId)
        }}
      />
      {expanded && <WorkspaceChats workspaceId={workspace.id} nodeId={nodeId} onOpenChat={onOpenChat} />}
    </>
  )
})

/**
 * Worktrees created from conversations (`originChatId != null`): collapsed by
 * default so they never crowd user-managed workspaces, while staying easy to
 * inspect, enter, and clean up without digging into Settings.
 */
function DispatchedWorkspacesGroup({
  project,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onDeleteWorktree,
}: {
  project: Project
  workspaces: Workspace[]
  activeWorkspaceId?: number | null
  onSelectWorkspace: ProjectItemProps['onSelectWorkspace']
  onDeleteWorktree: ProjectItemProps['onDeleteWorktree']
}) {
  const containsActive = workspaces.some((w) => w.id === activeWorkspaceId)
  const [expanded, setExpanded, resetExpanded] = useResettableState(containsActive)
  const groupId = useId()

  const [containedActive, setContainedActive] = useState(containsActive)
  if (containedActive !== containsActive) {
    setContainedActive(containsActive)
    if (containsActive) resetExpanded(true)
  }

  return (
    <div className="pb-1">
      <button
        type="button"
        data-testid={`sidebar-dispatched-toggle-${project.id}`}
        aria-expanded={expanded}
        aria-controls={groupId}
        onClick={() => setExpanded((prev) => !prev)}
        className={cn(
          'flex w-full min-w-0 items-center gap-2 rounded-lg py-1 pl-5 pr-3 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2',
          !expanded && containsActive && 'bg-row-selected/70 text-foreground hover:bg-row-selected/70',
        )}
      >
        <GitBranch className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <FormattedMessage id="sidebar.agentWorktrees" defaultMessage="Agent worktrees" />
        </span>
      </button>
      {expanded && (
        <div id={groupId} role="group" data-testid={`sidebar-dispatched-list-${project.id}`} className="mt-0.5">
          {workspaces.map((workspace) => (
            <DispatchedWorkspaceRow
              key={workspace.id}
              workspace={workspace}
              isActive={activeWorkspaceId === workspace.id}
              onSelect={() => onSelectWorkspace(workspace.id, project.id)}
              onDelete={() => onDeleteWorktree(project, workspace)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function DispatchedWorkspaceRow({
  workspace,
  isActive,
  onSelect,
  onDelete,
}: {
  workspace: Workspace
  isActive: boolean
  onSelect: () => void
  onDelete: () => void
}) {
  const intl = useIntl()
  const { data: stats } = useWorkspaceDiffStat(undefined, workspace.missing ? undefined : workspace.worktreePath)
  const streaming = useWorkspaceStreaming(workspace.id)
  const label = fileCitationsToText(workspace.name)
  const title = `${workspace.branchName} · ${workspace.worktreePath}`
  return (
    <ContextMenu menu={<WorkspaceMenu path={workspace.worktreePath} onDelete={onDelete} />}>
      <div className="group/dispatched-row relative rounded-lg">
        <button
          type="button"
          data-testid={`sidebar-dispatched-workspace-${workspace.id}`}
          ref={isActive ? revealSidebarRow : undefined}
          aria-current={isActive ? 'page' : undefined}
          onClick={onSelect}
          title={title}
          className={cn(
            'flex h-7 w-full min-w-0 items-center gap-2 rounded-lg pl-8 pr-2.5 text-left transition-colors hover:bg-row-hover group-hover/dispatched-row:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-9',
            isActive && 'bg-row-selected hover:bg-row-selected group-hover/dispatched-row:bg-row-selected',
          )}
        >
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground/75" strokeWidth={1.5} aria-hidden />
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm',
                workspace.missing
                  ? 'text-muted-foreground'
                  : isActive
                    ? 'font-medium text-foreground'
                    : 'text-foreground/75',
                streaming && 'text-foreground/70 shimmer',
              )}
            >
              {label}
            </span>
            {workspace.missing ? (
              <span className="shrink-0 text-[10px] text-muted-foreground">
                <FormattedMessage id="sidebar.tree.missing" defaultMessage="Missing" />
              </span>
            ) : stats ? (
              <DiffStatBadges additions={stats.additions} deletions={stats.deletions} />
            ) : null}
            <span
              aria-hidden
              className="hidden w-5 shrink-0 group-hover/dispatched-row:block group-has-[:focus-visible]/dispatched-row:block [@media(hover:none)]:block"
            />
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          data-testid={`sidebar-dispatched-delete-${workspace.id}`}
          className={cn(
            'absolute right-2 top-1/2 size-5 -translate-y-1/2 rounded-md bg-transparent text-muted-foreground opacity-0 pointer-events-none transition-opacity hover:bg-destructive/10 hover:text-destructive',
            'group-hover/dispatched-row:pointer-events-auto group-hover/dispatched-row:opacity-100',
            'focus-visible:pointer-events-auto focus-visible:opacity-100',
            '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
          )}
          onClick={(event) => {
            event.stopPropagation()
            onDelete()
          }}
          title={intl.formatMessage({ id: 'workspace.deleteWorktree.action', defaultMessage: 'Delete worktree' })}
          aria-label={intl.formatMessage(
            { id: 'workspace.deleteWorktree.named', defaultMessage: 'Delete worktree {name}' },
            { name: label },
          )}
        >
          <Trash2 className="size-3.5" strokeWidth={1.5} />
        </Button>
      </div>
    </ContextMenu>
  )
}

function SpecRow({ spec, active, onSelect }: { spec: WorkspaceTask; active: boolean; onSelect: () => void }) {
  // A record of the retired Spec workflow: nothing waits on the user or moves any more.
  const intl = useIntl()
  const status =
    spec.specStage === 'done'
      ? intl.formatMessage({ id: 'sidebar.spec.done', defaultMessage: 'Done' })
      : spec.specStage === 'failed'
        ? intl.formatMessage({ id: 'sidebar.spec.failed', defaultMessage: 'Failed' })
        : intl.formatMessage({ id: 'sidebar.spec.stopped', defaultMessage: 'Stopped' })
  return (
    <button
      type="button"
      data-testid={`sidebar-spec-${spec.id}`}
      aria-current={active ? 'page' : undefined}
      onClick={onSelect}
      title={`Spec #${spec.number} · ${spec.title} · ${status}`}
      className={cn(
        'flex w-full min-w-0 items-center gap-2 rounded-lg py-1 pl-5 pr-3 text-left transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2',
        active && 'bg-row-selected hover:bg-row-selected',
      )}
    >
      <SpecIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-sm',
          active ? 'font-semibold text-foreground' : 'font-medium text-foreground/70',
        )}
      >
        {fileCitationsToText(spec.title)}
      </span>
      <span className="shrink-0 text-[10px] text-muted-foreground">{status}</span>
    </button>
  )
}

function useWorkspaceStreaming(workspaceId: number, nodeId?: string) {
  const tabs = useEditorStore((s) =>
    s.currentWorkspaceId === workspaceId && sameNode(s.currentNodeId, nodeId)
      ? s.tabs
      : s.workspaceStates[workspaceBucketKey(workspaceId, nodeId)]?.tabs,
  )
  return useStreamingStore(
    (s) => tabs?.some((tab) => tab.type === 'chat' && !tab.isSideChat && s.streamingTabIds.has(tab.id)) ?? false,
  )
}

function WorkspaceRow({
  workspaceId,
  nodeId,
  label,
  title,
  isActive,
  expanded,
  stats,
  onSelect,
  onNewChat,
  onDelete,
}: {
  workspaceId: number
  nodeId?: string
  label: string
  title: string
  isActive: boolean
  /** Whether its conversations are listed under it. */
  expanded: boolean
  stats?: WorkspaceDiffStat
  onSelect: () => void
  onNewChat: () => void
  onDelete?: () => void
}) {
  const intl = useIntl()
  const streaming = useWorkspaceStreaming(workspaceId, nodeId)
  // A saved chat on screen is highlighted in its own row below; filling this
  // one too stacked two selected rows into one block. Bold is enough here.
  const chatOnScreen = useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'chat' && chatIdOfTab(tab) != null
  })
  const filled = isActive && !chatOnScreen
  return (
    // The pen is a sibling of the row button (buttons can't nest), revealed on
    // hover / keyboard focus in the space beside the diff stats.
    <ContextMenu menu={<WorkspaceMenu path={title} nodeId={nodeId} onNewChat={onNewChat} onDelete={onDelete} />}>
      <div className="group/workspace-row relative rounded-lg">
        <button
          type="button"
          onClick={onSelect}
          ref={isActive ? revealSidebarRow : undefined}
          aria-current={isActive ? 'page' : undefined}
          aria-expanded={expanded}
          data-testid={nodeId ? `workspace-row-${nodeId}-${workspaceId}` : `workspace-row-${workspaceId}`}
          title={title}
          className={cn(
            'flex w-full min-w-0 items-center gap-2 rounded-lg py-1 pl-5 pr-3 text-left transition-colors hover:bg-row-hover group-hover/workspace-row:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2',
            filled && 'bg-row-selected hover:bg-row-selected group-hover/workspace-row:bg-row-selected',
          )}
        >
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm',
                isActive ? 'font-semibold text-foreground' : 'font-medium text-foreground/70',
                // Open, the conversation that runs says so in its own row below.
                streaming && !expanded && 'text-foreground/70 shimmer',
              )}
            >
              {fileCitationsToText(label)}
            </span>
            {stats && <DiffStatBadges additions={stats.additions} deletions={stats.deletions} />}
            {/* Room for the pen while it shows, so it never covers the name. */}
            <span
              aria-hidden
              className="hidden w-5 shrink-0 group-hover/workspace-row:block group-has-[:focus-visible]/workspace-row:block [@media(hover:none)]:block"
            />
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          data-testid={nodeId ? `workspace-new-chat-${nodeId}-${workspaceId}` : `workspace-new-chat-${workspaceId}`}
          className={cn(
            'absolute right-2 top-1/2 size-5 -translate-y-1/2 rounded-md bg-transparent text-muted-foreground opacity-0 pointer-events-none transition-opacity hover:bg-accent-hover hover:text-foreground',
            'group-hover/workspace-row:pointer-events-auto group-hover/workspace-row:opacity-100',
            'focus-visible:pointer-events-auto focus-visible:opacity-100',
            '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
          )}
          onClick={onNewChat}
          title={intl.formatMessage({ id: 'sidebar.tree.newChat', defaultMessage: 'New chat in this workspace' })}
          aria-label={intl.formatMessage(
            { id: 'sidebar.tree.newChatIn', defaultMessage: 'New chat in {name}' },
            { name: fileCitationsToText(label) },
          )}
        >
          <SquarePen className="size-3.5" strokeWidth={1.5} />
        </Button>
      </div>
    </ContextMenu>
  )
}

/** Open a conversation listed under a workspace in the tree. */
type OpenTreeChat = (chat: ChatHistoryListItem, workspaceId: number) => void

// One 12px step in from the workspace row (pl-5), as the workspace is from its project.
const treeRowClassName =
  'group/chat-row flex h-7 w-full min-w-0 items-center gap-2 rounded-lg pl-8 pr-2 text-left transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:h-9'

/** The chat on screen right now, as a boolean so only its row and the one it left re-render. */
function useIsCurrentChat(chatId: number, nodeId?: string) {
  const onWorkbench = useNavigationStore((s) => s.main.kind === 'workbench')
  const current = useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    if (tab?.type !== 'chat') return false
    if (!nodeId) return !tab.nodeId && chatIdOfTab(tab) === chatId
    return sameChat(chatRefOfTab(tab) ?? chatRefFromTabId(tab.id), chatRefOf(chatId, nodeId))
  })
  return onWorkbench && current
}

const ChatRow = memo(function ChatRow({
  chat,
  workspaceId,
  nodeId,
  onOpen,
}: {
  chat: ChatHistoryListItem
  workspaceId: number
  nodeId?: string
  onOpen: OpenTreeChat
}) {
  const relativeTime = useRelativeTime()
  const attention = useChatAttention(chat.id, nodeId)
  const current = useIsCurrentChat(chat.id, nodeId)
  // Agents and sub-tasks are this machine's (another machine's join in step 4).
  const hasChildren = useHasChatChildren(chat.id) && !nodeId
  const title = fileCitationsToText(chat.title) || 'New chat'
  const wantsYou = attention === 'needs' || attention === 'done'
  const row = (
    <ContextMenu
      menu={
        <ChatMenu
          chatId={chat.id}
          nodeId={nodeId}
          title={title}
          canStartProject={chat.tp === 'chat' && chat.botId == null}
          unread={attention === 'done'}
          onOpen={() => onOpen(chat, workspaceId)}
        />
      }
    >
      <button
        type="button"
        data-testid={nodeId ? `sidebar-chat-${nodeId}-${chat.id}` : `sidebar-chat-${chat.id}`}
        ref={current ? revealSidebarRow : undefined}
        aria-current={current ? 'page' : undefined}
        onClick={() => onOpen(chat, workspaceId)}
        title={title}
        className={cn(treeRowClassName, hasChildren && 'pr-7', current && 'bg-row-selected hover:bg-row-selected')}
      >
        <AgentIcon providerId={chat.providerId} group={attention} />
        {/* Running shimmers the title, not the row: a lead and its agents often
          run at once, and stacked full-row sweeps merged into one blue block.
          Dimmed even when current: on the dark theme's near-white text the sweep would not show. */}
        <span
          className={cn(
            'min-w-0 flex-1 sidebar-title-fade text-sm',
            current || wantsYou ? 'font-medium text-foreground' : 'text-foreground/70',
            attention === 'running' && 'text-foreground/70 shimmer',
          )}
        >
          {title}
        </span>
        {/* On hover only: the title needs the room more, and whose turn it is
          already shows as the dot on the icon. A lead's slot holds its agents toggle. */}
        {chat.updatedAt > 0 && !hasChildren && (
          <span className="hidden shrink-0 text-[11px] tabular-nums text-muted-foreground group-hover/chat-row:inline group-focus-visible/chat-row:inline [@media(hover:none)]:!hidden">
            {relativeTime(chat.updatedAt, { compact: true })}
          </span>
        )}
      </button>
    </ContextMenu>
  )
  if (!hasChildren) return row
  return (
    <ChatWithAgents chatId={chat.id} workspaceId={workspaceId} current={current}>
      {row}
    </ChatWithAgents>
  )
})

/**
 * Whether a conversation has dispatched any external agent, or (a board task's
 * session) handed out sub-tasks — as a boolean so rows re-render only when that flips.
 */
function useHasChatChildren(chatId: number) {
  const hasAgents = useExternalAgentsStore((s) => {
    for (const agent of s.agents.values()) {
      // The tree lists this machine's conversations.
      if (isOnNode(agent, undefined) && agent.parentChatId === chatId && !agent.assistantActivityId) return true
    }
    return false
  })
  const hasTasks = useProjectStore((s) =>
    s.projects.some((p) => p.taskChildren?.some((c) => c.parentChatId === chatId)),
  )
  return hasAgents || hasTasks
}

/** The conversation on screen in the workbench, if any. */
function useCurrentChatId() {
  const onWorkbench = useNavigationStore((s) => s.main.kind === 'workbench')
  const chatId = useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'chat' ? (chatIdOfTab(tab) ?? null) : null
  })
  return onWorkbench ? chatId : null
}

/**
 * A lead conversation with the external agents it dispatched nested under it.
 * Open on its own while any of them is in play (running, failed, waiting on you)
 * or one of them is on screen; folded once they are all finished. A click on the
 * toggle overrides that until the sidebar remounts.
 */
function ChatWithAgents({
  chatId,
  workspaceId,
  current,
  children: row,
}: {
  chatId: number
  workspaceId: number
  current: boolean
  children: ReactNode
}) {
  const intl = useIntl()
  // The tree is this machine's conversations.
  const agents = useChatChildren(localChat(chatId))
  const counts = childCounts(agents)
  const currentChatId = useCurrentChatId()
  const [override, setOverride] = useState<boolean | null>(null)
  const inPlay = counts.needsYou + counts.failed + counts.running > 0
  const agentOnScreen = currentChatId != null && agents.some((agent) => agent.childChatId === currentChatId)
  const expanded = override ?? (inPlay || current || agentOnScreen)
  const groupId = useId()
  return (
    <>
      <div className="relative">
        {row}
        <button
          type="button"
          data-testid={`sidebar-chat-agents-toggle-${chatId}`}
          aria-expanded={expanded}
          aria-controls={groupId}
          aria-label={
            expanded
              ? intl.formatMessage({ id: 'sidebar.agents.hide', defaultMessage: 'Hide agents' })
              : intl.formatMessage(
                  { id: 'sidebar.agents.show', defaultMessage: 'Show {count, plural, one {# agent} other {# agents}}' },
                  { count: counts.total },
                )
          }
          onClick={() => setOverride(!expanded)}
          className={cn(
            'absolute inset-y-0 right-0 flex w-7 items-center justify-end pr-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
            counts.needsYou > 0
              ? 'text-status-warn'
              : counts.failed > 0
                ? 'text-status-error'
                : 'text-foreground/75 hover:text-foreground',
          )}
        >
          <ChevronRight className={cn('size-4 transition-transform', expanded && 'rotate-90')} strokeWidth={2.25} />
        </button>
      </div>
      {expanded && (
        <div id={groupId} role="group" data-testid={`sidebar-chat-agents-${chatId}`}>
          {agents.map((agent) => (
            <AgentRow
              key={agent.key}
              agent={agent}
              parentWorkspaceId={workspaceId}
              current={agent.childChatId === currentChatId}
            />
          ))}
        </div>
      )}
    </>
  )
}

const AGENT_DOT: Partial<Record<ChildState, ActiveGroup>> = { 'needs-you': 'needs', running: 'running' }

/** One dispatched agent under its lead: where it works and what it changed when that is a workspace of its own. */
function AgentRow({
  agent,
  parentWorkspaceId,
  current,
}: {
  agent: ChatChild
  parentWorkspaceId: number
  current: boolean
}) {
  const intl = useIntl()
  const ownWorkspace =
    agent.workspaceId != null && (agent.nodeId != null || agent.workspaceId !== parentWorkspaceId)
      ? agent.workspaceId
      : undefined
  // A remote agent's workspace id is its machine's.
  const workspace = useProjectStore((s) => {
    if (ownWorkspace == null) return undefined
    for (const project of projectsOn(s, agent.nodeId)) {
      const found = project.workspaces.find((w) => w.id === ownWorkspace)
      if (found) return found
    }
    return undefined
  })
  const { data: stats } = useWorkspaceDiffStat(agent.nodeId, workspace?.worktreePath)
  const finished = agent.state === 'done' || agent.state === 'stopped'
  const title = fileCitationsToText(agent.title) || 'Agent'
  // Started on another machine: it lives there, and opens only while that machine is reachable.
  const machine = useRemoteMachine(agent.remote?.nodeId)
  const machineName = machine.label ?? agent.remote?.machine
  // Can't be opened until its machine answers again: clicking says so instead (openChildChat).
  const offline = machine.unreachable
  const where = [
    workspace?.name,
    agent.remote && (offline ? `on ${machineName}, which can't be reached right now` : `on ${machineName}`),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      data-testid={`sidebar-agent-${agent.childChatId}`}
      ref={current ? revealSidebarRow : undefined}
      aria-current={current ? 'page' : undefined}
      aria-disabled={offline || undefined}
      onClick={() => void openChildChat(agent)}
      title={where ? `${title} · ${where}` : title}
      className={cn(
        treeRowClassName,
        'relative pl-13',
        current && 'bg-row-selected hover:bg-row-selected',
        offline && 'cursor-default',
      )}
    >
      {/* Rows share a height. Start the first branch 2px below the lead's 16px icon, inside its highlight. */}
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-10 w-2 opacity-40">
        <span className="absolute inset-x-0 top-0 bottom-1/2 rounded-bl-md border-b border-l border-muted-foreground group-first/chat-row:top-[calc(10px-50%)]" />
        <span className="absolute inset-y-0 left-0 border-l border-muted-foreground group-last/chat-row:hidden" />
      </span>
      <span className={cn('contents', offline && '[&>*]:opacity-50')}>
        <AgentIcon providerId={agent.providerId} group={AGENT_DOT[agent.state] ?? null} />
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 sidebar-title-fade text-sm',
          offline
            ? 'text-muted-foreground'
            : current || agent.state === 'needs-you'
              ? 'font-medium text-foreground'
              : finished
                ? 'text-muted-foreground'
                : 'text-foreground/70',
          agent.state === 'running' && !offline && 'text-foreground/70 shimmer',
        )}
      >
        {title}
      </span>
      {agent.state === 'failed' && (
        <span className="shrink-0 text-[11px] text-status-error">
          {intl.formatMessage({ id: 'sidebar.agents.failed', defaultMessage: 'Failed' })}
        </span>
      )}
      {stats && <DiffStatBadges additions={stats.additions} deletions={stats.deletions} />}
      {agent.remote && (
        <span
          data-testid={`sidebar-agent-remote-${agent.childChatId}`}
          data-offline={offline || undefined}
          className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
        >
          {offline ? (
            <>
              <CloudOff className="size-3" strokeWidth={1.75} aria-hidden />
              {intl.formatMessage({ id: 'sidebar.agents.offline', defaultMessage: 'Offline' })}
            </>
          ) : (
            <Monitor
              className="size-3"
              strokeWidth={1.75}
              aria-label={intl.formatMessage(
                { id: 'sidebar.agents.runsOn', defaultMessage: 'Runs on {machine}' },
                { machine: machineName },
              )}
            />
          )}
        </span>
      )}
      {/* Its workspace (and machine) is in the tooltip: in a 240px panel a branch
          name beside the title cut both down to a few letters. */}
    </button>
  )
}

/** A workspace's latest conversations under its row, newest first. */
function WorkspaceChats({
  workspaceId,
  nodeId,
  onOpenChat,
}: {
  workspaceId: number
  nodeId?: string
  onOpenChat: OpenTreeChat
}) {
  const intl = useIntl()
  const {
    chats: latest,
    hasMore,
    expanded,
    isFetching,
    loadMore,
    showLess,
  } = useWorkspaceLatestChats(workspaceId, nodeId)
  // A sub-task working in this (shared) workspace shows under its parent's session instead.
  // Sub-tasks are this machine's Board's.
  const nested = useTaskChildChatIds()
  const chats = useMemo(
    () => (nodeId ? latest : latest.filter((chat) => !nested.has(chat.id))),
    [latest, nested, nodeId],
  )
  if (chats.length === 0) return null
  return (
    <div
      role="group"
      data-testid={nodeId ? `workspace-chats-${nodeId}-${workspaceId}` : `workspace-chats-${workspaceId}`}
    >
      {chats.map((chat) => (
        <ChatRow key={chat.id} chat={chat} workspaceId={workspaceId} nodeId={nodeId} onOpen={onOpenChat} />
      ))}
      {(hasMore || expanded) && (
        <button
          type="button"
          disabled={isFetching}
          onClick={hasMore ? loadMore : showLess}
          // Starts where the agent icons above do.
          className={cn(treeRowClassName, 'text-xs text-muted-foreground hover:text-foreground disabled:opacity-60')}
        >
          {hasMore
            ? intl.formatMessage({ id: 'sidebar.showMore', defaultMessage: 'Show more' })
            : intl.formatMessage({ id: 'sidebar.showLess', defaultMessage: 'Show less' })}
        </button>
      )}
    </div>
  )
}

import { TaskAssigneeAvatar } from './TaskExecutionIndicator'
import { AssigneeOptions, agentOfChoice } from './AssigneeOptions'
import { DispatchTaskDialog } from './DispatchTaskDialog'
import { ProjectMark } from '@/components/coordinator/Identity'
import { openTaskConversation } from '@/lib/task-conversation'
import { useModelDisplayName } from '@/lib/provider-queries'
import { useMemo, useState, useRef, useContext } from 'react'
import {
  ChevronRight,
  Ellipsis,
  ExternalLink,
  GitBranch,
  Check,
  Zap,
  Archive,
  ArchiveRestore,
  Send,
  Loader2,
  Settings2,
  Hash,
  Eye,
  EyeOff,
  Pencil,
} from 'lucide-react'
import { useChatNodeId } from '@/lib/chat-api-context'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import {
  MobileHeader,
  MobilePageHeader,
  useFloatingHeaderOffset,
  type MobileHeaderSpec,
} from '@/components/mobile/MobileHeader'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { Button } from '@/components/ui/button'
import { TitlebarCrumb, TitlebarCurrent, TitlebarDetail } from '@/components/app-shell/TitlebarCrumbs'
import { FIELD_SURFACE } from '@/components/ui/form-styles'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger } from '@/components/ui/select'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { GithubLinkProvider } from '@/components/ai-elements/github-link-chip'
import { useIntl, FormattedMessage } from 'react-intl'
import { useScopedTaskStore as useTaskStore, TaskStoreContext } from '@/stores/task-store'
import { useScrollActivity } from '@/hooks/useScrollActivity'
import { useProjectStore } from '@/stores/project-store'
import { useChannelStore } from '@/stores/channel-store'
import { hasNativeComposer } from '@/lib/native-composer'
import { NativeChatComposer } from '@/components/mobile/NativeChatComposer'
import { StatusIcon, PriorityIcon, TaskRef, TaskScopeContext, useProjectName } from './task-meta'
import { SpecPanel } from '@/components/spec/SpecPanel'
import { STATUS_MESSAGES, priorityMessage } from './task-i18n'
import { TASK_PRIORITIES, TASK_STATUSES, isValidTaskTransition } from '@/types/task'
import type { TaskDetail, TaskListItem, TaskPriority, TaskStatus, UpdateTaskInput } from '@/types/task'
import { PendingImageStrip, TaskImageStrip, useImageUploads } from './task-attachments'
import { TaskWorkspaceLabel, TaskWorkspaceSelect, useWorkspaceName } from './TaskWorkspaceSelect'
import type { Agent, AgentSession } from '@/types/channel'
import { useNavigationStore } from '@/stores/navigation-store'
import { cn } from '@/lib/utils'
import { submitKeyLabel } from '@/lib/shortcuts/accelerator'
import { toastTaskError } from './task-error-toast'
import type { SpecChatRef } from '@shared/spec'
import { SurfaceRow, SurfacesBlock, githubLinkInfo } from './TaskSurfaces'
import {
  ACTION_BUTTON,
  ExecutionStatusLine,
  FIELD,
  FIELD_BUTTON,
  FIELD_TRIGGER,
  LabelPicker,
  PropertyPill,
  PropertyRow,
  RelationRows,
} from './TaskProperties'
import { SubtasksSection } from './SubtasksSection'
import { ActivityItem } from './TaskActivity'

interface TaskDetailViewProps {
  detail: TaskDetail
  offline?: boolean
  agents: Agent[]
  sessions: AgentSession[]
  onClose: () => void
  onOpenWorkspace?: (workspaceId: number) => void
  /** Opens a conversation the task links to (a spec's agents and tickets). */
  onOpenChat?: (chat: SpecChatRef) => void
  /** Jump to the channel (and message) the task was captured from. */
  onOpenChannel?: (channelId: number, messageId: number | null) => void
}

function TaskNavigation({
  task,
  onBack,
  menu,
  actions,
}: {
  task?: TaskDetail | TaskListItem
  onBack: () => void
} & Pick<MobileHeaderSpec, 'menu' | 'actions'>) {
  const { nodeId, machine } = useContext(TaskScopeContext)
  const project = useProjectName(task?.projectId ?? -1, nodeId)
  const native = useFloatingHeaderOffset() != null
  const navigation = {
    title: task ? `${project || 'Task'} #${task.number}` : 'Tasks',
    subtitle: [machine, task?.archivedAt != null && 'Archived'].filter(Boolean).join(' · ') || undefined,
    onBack,
  }
  // The page around it already clears the status bar; the row stays put while the page scrolls.
  return native ? (
    <MobileHeader navigation={navigation} menu={menu} actions={actions} />
  ) : (
    <MobilePageHeader {...navigation} menu={menu} actions={actions} className="sticky top-0 z-10" />
  )
}

/** Grow a textarea to its content (a no-op beside field-sizing, the fallback without it). */
function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/** The assignee picker's last item: opens the agents instead of picking one. */
const MANAGE_AGENTS = '__manage_agents'

/**
 * The detail page while its task is on its way: the same back row and column,
 * with what the list already knows (key and title), so the page does not jump
 * when the rest arrives.
 */
export function TaskDetailPlaceholder({
  task,
  error,
  onClose,
  offline,
}: {
  task?: TaskListItem
  error: string | null
  onClose: () => void
  offline?: boolean
}) {
  const offset = useFloatingHeaderOffset()
  const mobile = useIsMobileShell()
  return (
    <div className="flex h-full flex-col">
      {mobile ? (
        <TaskNavigation task={task} onBack={onClose} />
      ) : (
        <TitlebarDetail>
          <TitlebarCrumb data-testid="task-back" onClick={onClose}>
            <FormattedMessage id="sidebar.board" defaultMessage="Board" />
          </TitlebarCrumb>
          {task && (
            <TitlebarCurrent>
              <TaskRef projectId={task.projectId} number={task.number} />
            </TitlebarCurrent>
          )}
        </TitlebarDetail>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6 md:py-5"
        style={offset && !offline ? { paddingTop: `calc(${offset} + 1rem)` } : undefined}
      >
        <div className="mx-auto w-full max-w-3xl space-y-6">
          {task && (
            <h1
              className={cn(
                'text-xl font-semibold leading-snug [overflow-wrap:anywhere]',
                task.titlePending && 'shimmer motion-reduce:shimmer-none',
              )}
            >
              {task.title}
            </h1>
          )}
          {error ? (
            <div className="flex items-center gap-2 text-xs text-destructive">
              <FormattedMessage
                id="task.detail.loadError"
                defaultMessage="Couldn't load this task: {error}"
                values={{ error }}
              />
            </div>
          ) : (
            <div role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              <FormattedMessage id="common.loading" defaultMessage="Loading…" />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function TaskDetailView({
  detail,
  offline,
  agents,
  onClose,
  onOpenWorkspace,
  onOpenChat,
  onOpenChannel,
}: TaskDetailViewProps) {
  const intl = useIntl()
  const mobile = useIsMobileShell()
  const headerOffset = useFloatingHeaderOffset()
  const [actionsOpen, setActionsOpen] = useState(false)
  const nodeId = useChatNodeId()
  const scopedStore = useContext(TaskStoreContext)
  const localChannel = useChannelStore((s) =>
    !nodeId && detail.sourceChannelId != null
      ? (s.channels.find((c) => c.id === detail.sourceChannelId) ?? null)
      : null,
  )
  const sourceChannel =
    nodeId && detail.sourceChannelId != null
      ? { id: detail.sourceChannelId, name: intl.formatMessage({ id: 'sidebar.channels', defaultMessage: 'Channels' }) }
      : localChannel
  const update = useTaskStore((s) => s.update)
  const comment = useTaskStore((s) => s.comment)
  const dispatch = useTaskStore((s) => s.dispatch)
  const allTasks = useTaskStore((s) => s.tasks)
  const openDetail = useTaskStore((s) => s.openDetail)
  const parentTask = detail.parentTaskId != null ? allTasks.find((t) => t.id === detail.parentTaskId) : undefined
  const openBlockers = useMemo(
    () =>
      (detail.blockedBy ?? [])
        .map((id) => allTasks.find((t) => t.id === id))
        .filter((t): t is TaskListItem => t != null && t.status !== 'done' && t.status !== 'cancelled'),
    [detail.blockedBy, allTasks],
  )
  const setArchived = useTaskStore((s) => s.setArchived)
  const specHidden = useProjectStore(
    (s) =>
      s.hiddenSpecIds.includes(detail.id) ||
      (!s.shownSpecIds.includes(detail.id) &&
        !s.projects.some((project) => project.workspaces.some((workspace) => workspace.task?.id === detail.id))),
  )
  const setSpecHidden = useProjectStore((s) => s.setSpecHidden)

  // The scrollbars show only while scrolling: the pointer rests inside these
  // columns, so a hover-revealed bar would never go away.
  const pageScrollRef = useRef<HTMLDivElement>(null)
  const contentScrollRef = useRef<HTMLDivElement>(null)
  const propertiesScrollRef = useRef<HTMLDivElement>(null)
  useScrollActivity(pageScrollRef)
  useScrollActivity(contentScrollRef)
  useScrollActivity(propertiesScrollRef)
  const [dispatching, setDispatching] = useState(false)
  /** Open when set; `providerId` is the agent picked in the assignee menu. */
  const [dispatchForm, setDispatchForm] = useState<{ providerId?: string }>()
  const conversation = detail.conversation
  const runnerModel = useModelDisplayName(conversation?.providerId, conversation?.model, nodeId)
  const openConversation = () => {
    void openTaskConversation(detail, { nodeId, openChat: onOpenChat }).catch((error) =>
      toastTaskError(error, 'Could not open the conversation'),
    )
  }
  const workspaceName = useWorkspaceName(detail.workspaceId)
  // The Workspace row opens the workspace itself; a spec and its tickets have no such row.
  const hasWorkspaceRow = detail.specStage == null && detail.ticketState == null
  const isArchived = detail.archivedAt != null
  // Its turn is still open while it waits for an answer.
  const sessionStatus =
    detail.executionStatus === 'active' && detail.status === 'needs_input' ? 'waiting' : detail.executionStatus
  const canDispatch =
    hasWorkspaceRow &&
    !isArchived &&
    detail.executionStatus !== 'active' &&
    detail.status !== 'done' &&
    detail.status !== 'cancelled'
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(detail.title)
  const titleAtEdit = useRef(detail.title)
  const [editingDesc, setEditingDesc] = useState(false)
  const [descDraft, setDescDraft] = useState(detail.description)
  const [commentDraft, setCommentDraft] = useState('')
  const [sending, setSending] = useState(false)
  const commentImages = useImageUploads()
  const nativeComposer = mobile && hasNativeComposer()
  const commentPlaceholder =
    detail.executionChatId != null
      ? intl.formatMessage({ id: 'task.detail.mobileCommentWake', defaultMessage: 'Comment and wake agent…' })
      : intl.formatMessage({ id: 'task.detail.mobileComment', defaultMessage: 'Leave a comment…' })
  // A description image is saved onto the task as soon as it is stored. The
  // store patches optimistically, so reading it back here sees the previous upload.
  const descImages = useImageUploads({
    onUploaded: (attachment) => {
      const current = scopedStore.getState().detail
      const base = current?.id === detail.id ? current.attachments : detail.attachments
      updateDetail({ attachments: [...base, attachment] })
    },
  })

  const updateDetail = (updates: UpdateTaskInput) => {
    void update(detail.id, updates).catch((error) => toastTaskError(error, 'Task update failed'))
  }

  const saveTitle = () => {
    setEditingTitle(false)
    const next = titleDraft.trim()
    // Against the title the edit started from: a generated title landing while the
    // field was open is not something to overwrite with an unchanged placeholder.
    if (next && next !== titleAtEdit.current && next !== detail.title) {
      updateDetail({ title: next })
    } else {
      setTitleDraft(detail.title)
    }
  }

  const startEditDesc = () => {
    setDescDraft(detail.description)
    setEditingDesc(true)
  }

  const cancelDesc = () => {
    setDescDraft(detail.description)
    setEditingDesc(false)
  }

  const saveDesc = () => {
    setEditingDesc(false)
    if (descDraft !== detail.description) {
      updateDetail({ description: descDraft })
    }
  }

  const sendComment = async () => {
    const body = commentDraft.trim()
    const attachments = commentImages.attachments
    if (sending || (!body && attachments.length === 0) || commentImages.uploading) return
    setSending(true)
    try {
      await comment(detail.id, body, attachments)
      setCommentDraft('')
      commentImages.clear()
    } catch (error) {
      toastTaskError(error, 'Comment failed')
    } finally {
      setSending(false)
    }
  }

  const githubLinks = useMemo(() => githubLinkInfo(detail.surfaces, intl), [detail.surfaces, intl])

  const statusOptions = TASK_STATUSES.filter((s) => isValidTaskTransition(detail.status, s))
  // A card on a Project is an agent's to do, never a Bot's.
  const assigneeLabel = detail.project
    ? intl.formatMessage({ id: 'task.detail.workerLabel', defaultMessage: 'Worker' })
    : intl.formatMessage({ id: 'task.detail.assigneeLabel', defaultMessage: 'Assignee' })
  const nobody = detail.project
    ? intl.formatMessage({ id: 'task.detail.notDispatched', defaultMessage: 'Not dispatched' })
    : intl.formatMessage({ id: 'task.unassigned', defaultMessage: 'Unassigned' })
  const assigneeName = detail.assignedAgentId
    ? (detail.assignedAgent?.name ??
      agents.find((agent) => agent.id === detail.assignedAgentId)?.name ??
      intl.formatMessage({ id: 'task.detail.unknownAgent', defaultMessage: 'Unknown' }))
    : nobody

  const actionsLabel = intl.formatMessage({ id: 'task.detail.actions', defaultMessage: 'Task actions' })
  const properties = (
    <div className={cn('space-y-5 p-4', mobile && 'space-y-2.5 pt-1 [&_button]:min-h-11')}>
      <PropertyRow label={intl.formatMessage({ id: 'task.detail.statusLabel', defaultMessage: 'Status' })}>
        <Select value={detail.status} onValueChange={(v) => updateDetail({ status: v as TaskStatus })}>
          <SelectTrigger size="sm" variant="ghost" className={FIELD_TRIGGER}>
            <span className="flex items-center gap-2">
              <StatusIcon status={detail.status} />
              <span className="text-sm">{intl.formatMessage(STATUS_MESSAGES[detail.status])}</span>
            </span>
          </SelectTrigger>
          <SelectContent position="popper" align="start" sideOffset={6}>
            {statusOptions.map((s) => (
              <SelectItem key={s} value={s}>
                <span className="flex items-center gap-2">
                  <StatusIcon status={s} />
                  {intl.formatMessage(STATUS_MESSAGES[s])}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PropertyRow>

      <PropertyRow label={intl.formatMessage({ id: 'task.detail.priorityLabel', defaultMessage: 'Priority' })}>
        <Select
          value={String(detail.priority)}
          onValueChange={(v) => updateDetail({ priority: Number(v) as TaskPriority })}
        >
          <SelectTrigger size="sm" variant="ghost" className={FIELD_TRIGGER}>
            <span className="flex items-center gap-2">
              <PriorityIcon priority={detail.priority} />
              <span className="text-sm">{intl.formatMessage(priorityMessage(detail.priority))}</span>
            </span>
          </SelectTrigger>
          <SelectContent position="popper" align="start" sideOffset={6}>
            {TASK_PRIORITIES.map((p) => (
              <SelectItem key={p} value={String(p)}>
                <span className="flex items-center gap-2">
                  <PriorityIcon priority={p} />
                  {intl.formatMessage(priorityMessage(p))}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PropertyRow>

      {detail.project && !nodeId && (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.projectLabel', defaultMessage: 'Project' })}>
          <button
            type="button"
            className={FIELD_BUTTON}
            title={detail.project.name}
            onClick={() =>
              useNavigationStore
                .getState()
                .showMain({ kind: 'project', logicalProjectId: detail.project!.logicalProjectId })
            }
          >
            <ProjectMark id={detail.project.logicalProjectId} className="size-4" />
            <span className="min-w-0 truncate">{detail.project.name}</span>
          </button>
        </PropertyRow>
      )}

      {/* A card dispatched to an agent shows the conversation doing it. Until then
          this picks who does: a Bot is assigned, an agent opens the dispatch form. */}
      {conversation ? (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.workerLabel', defaultMessage: 'Worker' })}>
          <button
            type="button"
            className={cn(FIELD_BUTTON, 'h-auto min-h-8 py-1')}
            onClick={openConversation}
            data-testid="task-worker"
            title={intl.formatMessage({ id: 'task.detail.openConversation', defaultMessage: 'Open conversation' })}
          >
            <TaskAssigneeAvatar task={detail} agents={agents} showRunning={false} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">
                {[detail.executionAgent?.name, runnerModel].filter(Boolean).join(' · ')}
              </span>
              {sessionStatus && <ExecutionStatusLine status={sessionStatus} />}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        </PropertyRow>
      ) : (
        <PropertyRow label={assigneeLabel}>
          <Select
            disabled={detail.specStage != null}
            value={detail.assignedAgentId ? String(detail.assignedAgentId) : 'unassigned'}
            onValueChange={(v) => {
              // The last item is a way to the agents, not one of them.
              if (v === MANAGE_AGENTS) return useNavigationStore.getState().showMain({ kind: 'bots' })
              const providerId = agentOfChoice(v)
              if (providerId) return setDispatchForm({ providerId })
              updateDetail({
                assignedAgentId: v === 'unassigned' ? null : Number(v),
              })
            }}
          >
            <SelectTrigger
              size="sm"
              variant="ghost"
              className={cn(FIELD_TRIGGER, 'max-w-full')}
              aria-label={assigneeLabel}
              data-testid="task-assignee"
            >
              <span className="flex min-w-0 items-center gap-2 overflow-hidden">
                {/* The status line under the picker already says it is working. */}
                <TaskAssigneeAvatar task={detail} agents={agents} showRunning={false} />
                <span className="min-w-0 truncate text-sm" title={assigneeName}>
                  {assigneeName}
                </span>
              </span>
            </SelectTrigger>
            <SelectContent position="popper" align="start" sideOffset={6}>
              <SelectItem value="unassigned">{nobody}</SelectItem>
              <AssigneeOptions
                withAgents={hasWorkspaceRow}
                agentsDisabled={!canDispatch || openBlockers.length > 0}
                bots={detail.project ? agents.filter((a) => a.id === detail.assignedAgentId) : agents}
              />
              {!nodeId && !detail.project && (
                <>
                  <SelectSeparator />
                  <SelectItem value={MANAGE_AGENTS} className="text-muted-foreground">
                    <Settings2 className="h-3.5 w-3.5" />
                    <FormattedMessage id="task.detail.manageAgents" defaultMessage="Manage bots…" />
                  </SelectItem>
                </>
              )}
            </SelectContent>
          </Select>
          {/* The agent's session in the task worktree (not a channel session of
            the same agent). Absent until dispatched. */}
          {detail.specStage == null && detail.assignedAgentId && sessionStatus && (
            <ExecutionStatusLine status={sessionStatus} className="px-2" />
          )}
        </PropertyRow>
      )}

      {/* Where it runs — a spec and its tickets always get worktrees of their own. */}
      {hasWorkspaceRow && (
        <PropertyRow label={intl.formatMessage({ id: 'task.workspace.label', defaultMessage: 'Workspace' })}>
          {/* Chosen before it runs: once dispatched it is a fact about the task, not a choice. */}
          {detail.executionChatId != null || isArchived ? (
            <TaskWorkspaceLabel
              mode={detail.workspaceMode}
              workspaceName={workspaceName}
              className={detail.workspaceId && onOpenWorkspace ? FIELD_BUTTON : FIELD}
              onOpen={detail.workspaceId && onOpenWorkspace ? () => onOpenWorkspace(detail.workspaceId!) : undefined}
            />
          ) : (
            <TaskWorkspaceSelect
              variant="ghost"
              className={FIELD_TRIGGER}
              value={detail.workspaceMode}
              onChange={(workspaceMode) => updateDetail({ workspaceMode })}
            />
          )}
        </PropertyRow>
      )}

      <RelationRows detail={detail} />

      <PropertyRow label={intl.formatMessage({ id: 'task.detail.labelsLabel', defaultMessage: 'Labels' })}>
        <LabelPicker detail={detail} />
      </PropertyRow>

      <PropertyRow label={intl.formatMessage({ id: 'task.surfaces.label', defaultMessage: 'Linear' })}>
        <SurfacesBlock detail={detail} />
      </PropertyRow>

      {detail.surfaces.some((s) => s.kind === 'github_pr') && (
        <PropertyRow label={intl.formatMessage({ id: 'task.surfaces.githubLabel', defaultMessage: 'GitHub' })}>
          <div className="space-y-0.5">
            {detail.surfaces
              .filter((s) => s.kind === 'github_pr')
              .map((s) => (
                <SurfaceRow key={s.id} surface={s} />
              ))}
          </div>
        </PropertyRow>
      )}

      {detail.branchName && (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.branchLabel', defaultMessage: 'Branch' })}>
          <div className={cn(FIELD, 'font-mono text-xs')} title={detail.branchName}>
            <GitBranch className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{detail.branchName}</span>
          </div>
        </PropertyRow>
      )}

      {/* Actions: the one that starts work leads as the filled button; the
          rest sit under it, left-aligned like the rows above. */}
      <div className="space-y-1 border-t border-border/40 pt-4">
        {/* Dispatch opens the form: who runs it is confirmed every time. It stays
          available while the card is open and nobody is working on it, whatever
          its status, so a card that reached in_progress without a run isn't stuck. */}
        {canDispatch && (
          <Button
            size="sm"
            variant={conversation ? 'ghost' : 'secondary'}
            className="h-8 w-full gap-1.5"
            disabled={openBlockers.length > 0}
            onClick={() => setDispatchForm({})}
            data-testid="task-dispatch"
          >
            <Zap className="h-3.5 w-3.5" />
            {detail.executionChatId != null
              ? intl.formatMessage({ id: 'task.detail.redispatch', defaultMessage: 'Re-dispatch' })
              : intl.formatMessage({ id: 'task.detail.dispatch', defaultMessage: 'Dispatch' })}
          </Button>
        )}

        {/* A spec's ticket is run by the agent the spec gave it. A spec parent is
          never dispatched itself: its tickets are the work. */}
        {detail.ticketState != null &&
          detail.assignedAgentId &&
          detail.specStage == null &&
          detail.executionStatus !== 'active' &&
          detail.executionStatus !== 'idle' && (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 w-full gap-1.5"
              disabled={dispatching || openBlockers.length > 0}
              onClick={async () => {
                if (detail.assignedAgentId == null) return
                setDispatching(true)
                try {
                  await dispatch(detail.id, { assignedAgentId: detail.assignedAgentId })
                } catch (error) {
                  toastTaskError(error, 'Dispatch failed')
                } finally {
                  setDispatching(false)
                }
              }}
            >
              {dispatching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              {dispatching
                ? intl.formatMessage({ id: 'task.detail.dispatching', defaultMessage: 'Dispatching…' })
                : detail.executionChatId != null
                  ? intl.formatMessage({ id: 'task.detail.redispatch', defaultMessage: 'Re-dispatch' })
                  : intl.formatMessage({ id: 'task.detail.dispatch', defaultMessage: 'Dispatch' })}
            </Button>
          )}

        {openBlockers.length > 0 && detail.executionStatus !== 'active' && detail.executionStatus !== 'idle' && (
          <p className="px-2 pb-1 text-xs text-muted-foreground">
            <FormattedMessage
              id="task.detail.waitingOnBlockers"
              defaultMessage="Starts once {tasks} {count, plural, one {is} other {are}} done."
              values={{ tasks: openBlockers.map((b) => `#${b.number}`).join(', '), count: openBlockers.length }}
            />
          </p>
        )}

        {!hasWorkspaceRow && detail.workspaceId && onOpenWorkspace && (
          <button type="button" className={ACTION_BUTTON} onClick={() => onOpenWorkspace(detail.workspaceId!)}>
            <ExternalLink className="h-3.5 w-3.5" />
            <FormattedMessage id="task.detail.openWorkspace" defaultMessage="Open workspace" />
          </button>
        )}

        {!nodeId && detail.specStage != null && !isArchived && (
          <button type="button" className={ACTION_BUTTON} onClick={() => setSpecHidden(detail.id, !specHidden)}>
            {specHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {specHidden
              ? intl.formatMessage({ id: 'task.detail.showInSidebar', defaultMessage: 'Show in sidebar' })
              : intl.formatMessage({ id: 'task.detail.hideFromSidebar', defaultMessage: 'Hide from sidebar' })}
          </button>
        )}

        {/* Archive — retire the task from the board (or restore it). */}
        <button
          type="button"
          className={ACTION_BUTTON}
          onClick={() => {
            void setArchived(detail.id, !isArchived).catch((error) =>
              toastTaskError(error, isArchived ? 'Unarchive failed' : 'Archive failed'),
            )
          }}
        >
          {isArchived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
          {isArchived ? (
            <FormattedMessage id="task.detail.unarchive" defaultMessage="Unarchive" />
          ) : (
            <FormattedMessage id="task.detail.archive" defaultMessage="Archive" />
          )}
        </button>
      </div>
    </div>
  )

  const top = offline ? undefined : headerOffset
  return (
    <GithubLinkProvider value={githubLinks}>
      {dispatchForm && (
        <DispatchTaskDialog
          task={detail}
          agents={agents}
          providerId={dispatchForm.providerId}
          onClose={() => setDispatchForm(undefined)}
        />
      )}
      <div
        ref={pageScrollRef}
        className={cn(
          'transcript-scrollbar flex h-full flex-col overflow-y-auto',
          !mobile && 'md:flex-row md:overflow-hidden',
        )}
        style={{ paddingTop: top, scrollPaddingTop: top }}
      >
        {/* Left: content */}
        <div className={mobile ? 'contents' : 'flex flex-col min-w-0 md:flex-1 md:min-h-0'}>
          {mobile ? (
            <TaskNavigation
              task={detail}
              onBack={onClose}
              actions={
                offline
                  ? []
                  : [
                      {
                        id: 'task-actions',
                        label: actionsLabel,
                        icon: <Ellipsis />,
                        symbol: 'ellipsis',
                        onClick: () => setActionsOpen(true),
                      },
                    ]
              }
              menu={
                !offline && (parentTask || (sourceChannel && onOpenChannel))
                  ? {
                      label: 'Related links',
                      icon: <ExternalLink />,
                      symbol: 'link',
                      nodes: [
                        ...(parentTask
                          ? [
                              {
                                kind: 'item' as const,
                                id: 'parent',
                                label: `#${parentTask.number} ${parentTask.title}`,
                              },
                            ]
                          : []),
                        ...(sourceChannel && onOpenChannel
                          ? [{ kind: 'item' as const, id: 'source', label: '#' + sourceChannel.name }]
                          : []),
                      ],
                      onSelect: (id) => {
                        if (id === 'parent' && parentTask) void openDetail(parentTask.id)
                        if (id === 'source' && sourceChannel) onOpenChannel?.(sourceChannel.id, detail.sourceMessageId)
                      },
                    }
                  : undefined
              }
            />
          ) : (
            <TitlebarDetail>
              <TitlebarCrumb data-testid="task-back" onClick={onClose}>
                <FormattedMessage id="sidebar.board" defaultMessage="Board" />
              </TitlebarCrumb>
              {parentTask && (
                <TitlebarCrumb
                  className="max-w-64 shrink"
                  title={parentTask.title}
                  onClick={() => void openDetail(parentTask.id)}
                >
                  <TaskRef projectId={parentTask.projectId} number={parentTask.number} /> {parentTask.title}
                </TitlebarCrumb>
              )}
              <TitlebarCurrent className="shrink-0">
                <TaskRef projectId={detail.projectId} number={detail.number} />
              </TitlebarCurrent>
              {sourceChannel && onOpenChannel && (
                <button
                  type="button"
                  onClick={() => onOpenChannel(sourceChannel.id, detail.sourceMessageId)}
                  className="no-drag ml-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
                  title={intl.formatMessage({
                    id: 'task.detail.openSourceChannel',
                    defaultMessage: 'Open the message this task came from',
                  })}
                >
                  <Hash className="h-3 w-3 shrink-0" />
                  <span className="truncate">{sourceChannel.name}</span>
                </button>
              )}
              {isArchived && (
                <span className="flex items-center gap-1 ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <Archive className="h-3 w-3" />
                  <FormattedMessage id="task.detail.archivedBadge" defaultMessage="Archived" />
                </span>
              )}
            </TitlebarDetail>
          )}

          <div
            ref={contentScrollRef}
            className={cn(
              'transcript-scrollbar min-w-0 px-3 py-4',
              !mobile && 'md:min-h-0 md:flex-1 md:overflow-y-auto md:px-6 md:py-5',
            )}
          >
            {/* Reading width, centered: the column keeps a text-friendly measure and splits leftover space evenly on wide windows. */}
            <div className="mx-auto w-full max-w-3xl space-y-6">
              {/* Title */}
              {editingTitle ? (
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={saveTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveTitle()
                    if (e.key === 'Escape') {
                      setTitleDraft(detail.title)
                      setEditingTitle(false)
                    }
                  }}
                  // The same box as the heading it replaces, so nothing moves.
                  className={cn(
                    FIELD_SURFACE,
                    '-mx-2 block w-[calc(100%+1rem)] px-2 text-xl font-semibold leading-snug',
                  )}
                />
              ) : (
                <h1
                  onClick={() => {
                    titleAtEdit.current = detail.title
                    setTitleDraft(detail.title)
                    setEditingTitle(true)
                  }}
                  className={cn(
                    '-mx-2 cursor-text rounded-lg border border-transparent px-2 text-xl font-semibold leading-snug transition-colors [overflow-wrap:anywhere] hover:bg-row-hover',
                    detail.titlePending && 'shimmer motion-reduce:shimmer-none',
                  )}
                >
                  {detail.title}
                </h1>
              )}

              {/* The desktop page has these in the column beside the text; a phone has no beside. */}
              {mobile && (
                <div className="-mt-3 flex flex-wrap gap-2">
                  <PropertyPill
                    label={intl.formatMessage({ id: 'task.detail.statusLabel', defaultMessage: 'Status' })}
                    value={intl.formatMessage(STATUS_MESSAGES[detail.status])}
                    icon={<StatusIcon status={detail.status} />}
                    disabled={offline}
                    onOpen={() => setActionsOpen(true)}
                  />
                  <PropertyPill
                    label={intl.formatMessage({ id: 'task.detail.priorityLabel', defaultMessage: 'Priority' })}
                    value={intl.formatMessage(priorityMessage(detail.priority))}
                    icon={<PriorityIcon priority={detail.priority} />}
                    disabled={offline}
                    onOpen={() => setActionsOpen(true)}
                  />
                  <PropertyPill
                    label={assigneeLabel}
                    value={conversation ? (detail.executionAgent?.name ?? assigneeName) : assigneeName}
                    icon={<TaskAssigneeAvatar task={detail} agents={agents} showRunning={false} />}
                    disabled={offline}
                    onOpen={() => setActionsOpen(true)}
                  />
                </div>
              )}

              {/* Description */}
              <div>
                <div className="mb-1.5 flex h-6 items-center justify-between gap-2 phone:mb-0 phone:h-11">
                  <div className="heading-section">
                    <FormattedMessage id="task.detail.description" defaultMessage="Description" />
                  </div>
                  {/* Editing is explicit: clicking the text only selects it, so a drag to
                  copy a line never turns the description into a textarea. */}
                  {!editingDesc && detail.description && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground phone:-mr-2 phone:h-11 phone:text-sm"
                      onClick={startEditDesc}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <FormattedMessage id="task.detail.editDescription" defaultMessage="Edit" />
                    </Button>
                  )}
                </div>
                {editingDesc ? (
                  <div>
                    <Textarea
                      autoFocus
                      value={descDraft}
                      onChange={(e) => setDescDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelDesc()
                        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          saveDesc()
                        }
                      }}
                      {...descImages.inputProps}
                      placeholder={intl.formatMessage({
                        id: 'task.new.descriptionPlaceholder',
                        defaultMessage: 'Add a description… (markdown supported, paste or drop images)',
                      })}
                      // Edits in place: the text stays where the read view had it, and the
                      // box grows with it instead of scrolling. The ref sizes it where
                      // field-sizing is missing (older WebKit).
                      ref={autoGrow}
                      onInput={(e) => autoGrow(e.currentTarget)}
                      className="-mx-2 max-h-none min-h-24 w-[calc(100%+1rem)] overflow-hidden px-2 py-1.5"
                    />
                    <div className="mt-2 flex items-center justify-end gap-2">
                      {!mobile && (
                        <span className="mr-auto text-xs text-muted-foreground">
                          <FormattedMessage
                            id="task.detail.descriptionSaveHint"
                            defaultMessage="{shortcut} to save · Esc to cancel"
                            values={{ shortcut: submitKeyLabel() }}
                          />
                        </span>
                      )}
                      <Button size="sm" variant="ghost" className="h-8 phone:h-11" onClick={cancelDesc}>
                        <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                      </Button>
                      <Button size="sm" variant="secondary" className="h-8 gap-1.5 phone:h-11" onClick={saveDesc}>
                        <Check className="h-3.5 w-3.5" />
                        <FormattedMessage id="common.save" defaultMessage="Save" />
                      </Button>
                    </div>
                  </div>
                ) : detail.description ? (
                  <div
                    onDrop={descImages.inputProps.onDrop}
                    onDragOver={descImages.inputProps.onDragOver}
                    // Bleeds sideways only, so the text lines up with the heading.
                    className="-mx-2 rounded-lg border border-transparent px-2 py-1.5 text-sm text-foreground"
                  >
                    <MarkdownRenderer content={detail.description} githubLinks />
                  </div>
                ) : (
                  // Nothing to select yet, so the empty placeholder still opens the editor.
                  <button
                    type="button"
                    onClick={startEditDesc}
                    onDrop={descImages.inputProps.onDrop}
                    onDragOver={descImages.inputProps.onDragOver}
                    className="block min-h-10 w-full cursor-text rounded-lg border border-dashed border-border/50 px-3 py-2.5 text-left text-sm transition-colors hover:border-border/60 hover:bg-row-hover"
                  >
                    <span className="text-muted-foreground/70">
                      <FormattedMessage id="task.detail.addDescription" defaultMessage="Add a description…" />
                    </span>
                  </button>
                )}
                {(detail.attachments.length > 0 || descImages.items.length > 0) && (
                  <div className={cn('flex flex-wrap items-start gap-2', 'mt-3')}>
                    <TaskImageStrip
                      attachments={detail.attachments}
                      onRemove={(index) =>
                        updateDetail({ attachments: detail.attachments.filter((_, i) => i !== index) })
                      }
                    />
                    <PendingImageStrip uploads={descImages} />
                  </div>
                )}
              </div>

              {/* Sub-tasks (epic path) */}
              <SubtasksSection detail={detail} agents={agents} />

              {/* OperonSpec: design, tickets, review and both gates */}
              {!nodeId && detail.specStage != null && (
                <SpecPanel
                  taskId={detail.id}
                  stage={detail.specStage}
                  onOpenWorkspace={onOpenWorkspace}
                  onOpenChat={onOpenChat}
                />
              )}

              {/* Activity — timeline, oldest first, composer pinned at the end */}
              <div>
                <div className="heading-section mb-3">
                  <FormattedMessage id="task.detail.activity" defaultMessage="Activity" />
                </div>
                <div className="relative">
                  {/* Vertical rail; markers sit on top of it with a bg-background ring so it reads as one continuous line. */}
                  <div
                    aria-hidden
                    className="absolute left-[11px] top-2 bottom-2 w-px bg-border/50 dark:bg-border/35"
                  />
                  <div className="space-y-1">
                    {detail.activity.map((a) => (
                      <ActivityItem key={a.id} activity={a} taskId={detail.id} agents={agents} />
                    ))}
                  </div>
                </div>
              </div>

              {!mobile && (
                <div className="rounded-xl bg-field">
                  <textarea
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendComment()
                    }}
                    {...commentImages.inputProps}
                    placeholder={
                      detail.executionChatId != null
                        ? intl.formatMessage(
                            {
                              id: 'task.detail.commentPlaceholderWake',
                              defaultMessage: 'Leave a comment — wakes the agent… ({shortcut} to send)',
                            },
                            { shortcut: submitKeyLabel() },
                          )
                        : intl.formatMessage(
                            {
                              id: 'task.detail.commentPlaceholder',
                              defaultMessage: 'Leave a comment… ({shortcut} to send)',
                            },
                            { shortcut: submitKeyLabel() },
                          )
                    }
                    aria-label={intl.formatMessage({ id: 'task.detail.comment', defaultMessage: 'Comment' })}
                    className="field-sizing-content block max-h-72 min-h-16 w-full resize-none bg-transparent px-3 py-2.5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/70"
                  />
                  <PendingImageStrip uploads={commentImages} className="px-3" />
                  <div className="flex justify-end p-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8"
                      disabled={
                        sending ||
                        commentImages.uploading ||
                        (!commentDraft.trim() && commentImages.attachments.length === 0)
                      }
                      onClick={() => void sendComment()}
                    >
                      <FormattedMessage id="task.detail.comment" defaultMessage="Comment" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {mobile && (
          <div
            className={cn(
              actionsOpen && 'invisible',
              'pointer-events-none sticky bottom-0 z-10 mt-auto shrink-0 px-3 pt-2 pb-[calc(0.5rem+max(var(--keyboard-height),env(safe-area-inset-bottom)))]',
            )}
          >
            {nativeComposer ? (
              <div className="pointer-events-auto">
                <PendingImageStrip uploads={commentImages} className="mb-2" />
                <NativeChatComposer
                  value={commentDraft}
                  onChange={setCommentDraft}
                  onSubmit={() => void sendComment()}
                  placeholder={commentPlaceholder}
                  onFiles={commentImages.addFiles}
                  hasContext={commentImages.attachments.length > 0}
                  submitting={sending || commentImages.uploading}
                  keepTextOnSend
                />
              </div>
            ) : (
              <form
                className="liquid-glass pointer-events-auto rounded-xl px-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void sendComment()
                }}
              >
                <PendingImageStrip uploads={commentImages} className="pt-2" />
                <div className="flex items-end gap-1">
                  <textarea
                    rows={1}
                    value={commentDraft}
                    onChange={(event) => setCommentDraft(event.target.value)}
                    {...commentImages.inputProps}
                    aria-label={intl.formatMessage({ id: 'task.detail.comment', defaultMessage: 'Comment' })}
                    placeholder={commentPlaceholder}
                    className="field-sizing-content max-h-28 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-base outline-none"
                  />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="icon"
                    className="size-11 text-tint"
                    aria-label={intl.formatMessage({ id: 'task.detail.comment', defaultMessage: 'Comment' })}
                    disabled={
                      sending || commentImages.uploading || (!commentDraft.trim() && !commentImages.attachments.length)
                    }
                  >
                    {sending ? <Loader2 className="animate-spin" /> : <Send />}
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
        {mobile ? (
          <MobileSheet
            open={actionsOpen}
            onClose={() => setActionsOpen(false)}
            title={actionsLabel}
            expandable
            bodyClassName="min-h-0 max-h-none flex-1 px-0 pb-[var(--sheet-bottom,0px)]"
          >
            {properties}
          </MobileSheet>
        ) : (
          <div
            ref={propertiesScrollRef}
            className="transcript-scrollbar w-full md:w-60 shrink-0 border-border/40 border-t md:border-t-0 md:border-l md:overflow-y-auto"
          >
            {properties}
          </div>
        )}
      </div>
    </GithubLinkProvider>
  )
}

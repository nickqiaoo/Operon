import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { defineMessages, useIntl } from 'react-intl'
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Copy,
  FileText,
  FolderGit2,
  ListTodo,
  Loader2,
  Monitor,
  Package,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sunrise,
  TestTube,
  Timer,
  Trash2,
  Workflow,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { ModelSelectorLogo, type ModelSelectorLogoProps } from '@/components/ai-elements/model-selector'
import { TitlebarCrumb, TitlebarCurrent, TitlebarTitle } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MachineFilter, distinctMachineLabel } from '@/components/coordinator/MachineFilter'
import { Switch } from '@/components/ui/switch'
import { useCanvasWorkflows } from '@/lib/canvas-workflow-queries'
import { openWorkflowApp } from '@/lib/mcp-app-navigation'
import { chatKey, chatTabId, nodeKeyOf, sameNode } from '@/lib/chat-ref'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { apiFor } from '@/lib/api'
import { useProjectMachines } from '@/lib/coordinator-machines'
import { useCronjobActions, useCronjobHistory, useMachineSchedules } from '@/lib/cronjob-queries'
import { formatDuration } from '@/lib/format'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { usePageVisible } from '@/lib/page-visibility'
import { providersQueryFor } from '@/lib/provider-queries'
import { findWorkspace } from '@/lib/workspace-nav'
import { cn } from '@/lib/utils'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useNavigationStore, type ScheduleTemplate } from '@/stores/navigation-store'
import { useEditorStore } from '@/stores/editor-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import type { CronjobExecutionHistoryItem, CronjobTask } from '@/types/cronjob'
import { confirmDialog } from '@/lib/confirm-dialog'
import { CronjobEditorDialog } from './CronjobEditorDialog'
import { ScheduleTable } from './ScheduleTable'
import { cleanRunTitle, DEFAULT_DAYS, describeSchedule, formatDateTime, WEEKDAYS, weekdayName } from './cronjobUtils'
import { EmptyState } from '@/components/ui/empty-state'
import { LaunchTile } from '@/components/ui/launch-tile'
import { STATUS_TONE, StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import { useResettableState } from '@/hooks/useResettableState'

const titles = defineMessages({
  summary: { id: 'schedule.summary', defaultMessage: 'Morning repository summary' },
  dependencies: { id: 'schedule.dependencies', defaultMessage: 'Dependency updates' },
  tests: { id: 'schedule.tests', defaultMessage: 'Nightly tests' },
  todos: { id: 'schedule.todos', defaultMessage: 'TODO cleanup' },
  changes: { id: 'schedule.changes', defaultMessage: 'Weekly changelog' },
  security: { id: 'schedule.security', defaultMessage: 'Weekly security review' },
})
const descriptions = defineMessages({
  summary: { id: 'schedule.summaryDesc', defaultMessage: 'Catch up on yesterday’s commits.' },
  dependencies: { id: 'schedule.dependenciesDesc', defaultMessage: 'Check for outdated packages.' },
  tests: { id: 'schedule.testsDesc', defaultMessage: 'Review test results each night.' },
  todos: { id: 'schedule.todosDesc', defaultMessage: 'Find TODOs that can be closed.' },
  changes: { id: 'schedule.changesDesc', defaultMessage: 'Draft release notes from recent changes.' },
  security: { id: 'schedule.securityDesc', defaultMessage: 'Review dependencies for advisories.' },
})
const suggestions = [
  ['summary', Sunrise, 'Summarize commits from the last day.', '08:00', [1, 2, 3, 4, 5]],
  ['dependencies', Package, 'List available dependency updates and summarize relevant changes.', '09:00', [1]],
  ['tests', TestTube, 'Run the project test suite and summarize failures.', '23:00', [0, 1, 2, 3, 4, 5, 6]],
  ['todos', ListTodo, 'Review TODO comments and identify completed or obsolete items.', '14:00', [3]],
  ['changes', FileText, 'Draft a changelog for the past week from the repository history.', '16:00', [5]],
  [
    'security',
    ShieldCheck,
    'Check project dependencies against published advisories and summarize recommended updates.',
    '10:00',
    [1],
  ],
] as const

const PROMPT_COLLAPSE_LINES = 8
const PROMPT_COLLAPSE_CHARS = 480
const HEALTH_STRIP_LIMIT = 12

function isLongPrompt(prompt: string): boolean {
  return prompt.length > PROMPT_COLLAPSE_CHARS || prompt.split('\n').length > PROMPT_COLLAPSE_LINES
}

type DisplayRunStatus = CronjobExecutionHistoryItem['status'] | 'waiting'

const RUN_STATUS: Record<DisplayRunStatus, { icon: LucideIcon; tone: StatusTone }> = {
  waiting: { icon: AlertCircle, tone: 'warn' },
  running: { icon: Loader2, tone: 'info' },
  success: { icon: CheckCircle2, tone: 'ok' },
  error: { icon: XCircle, tone: 'error' },
  unknown: { icon: CircleDot, tone: 'neutral' },
}

function RunStatusTile({ status }: { status: DisplayRunStatus }) {
  const { icon: Icon, tone } = RUN_STATUS[status]
  return (
    <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', STATUS_TONE[tone])}>
      <Icon className={cn('size-3.5', status === 'running' && 'animate-spin')} />
    </span>
  )
}

export function CronjobPage({ onOpenChat }: { onOpenChat: (id: number, title: string, provider?: string) => void }) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const visible = usePageVisible()
  const hosts = useMachineSchedules(useProjectMachines(), visible)
  const machines = hosts.map((m) => ({ ...m, label: distinctMachineLabel(m.label, m.remoteId, hosts) }))
  const [filter, setFilter] = useState('all')
  const [choose, setChoose] = useState<{ template?: ScheduleTemplate }>()
  const multiple = machines.length > 1
  const selected = machines.find((m) => m.nodeId === filter)
  const filtered = selected ? [selected] : machines
  const loadingList = filtered.some((m) => m.discovering || (m.online && m.query.isPending))
  const canCreate = !filtered.some((m) => m.discovering) && filtered.some((m) => m.online && m.query.isSuccess)
  const runningChats = useChatRunningStore((s) => s.runningChats)
  const pendingByChat = useChatPendingInputStore((s) => s.pendingByChat)
  const id = useNavigationStore((s) => s.scheduleJobId)
  const selectedNode = useNavigationStore((s) => s.scheduleNodeId)
  const editor = useNavigationStore((s) => s.scheduleEditor)
  const setScheduleEditor = useNavigationStore((s) => s.setScheduleEditor)
  const selectSchedule = useNavigationStore((s) => s.selectSchedule)
  const showWorkbench = useNavigationStore((s) => s.showWorkbench)
  const nodeId = editor?.kind === 'new' ? editor.nodeId : selectedNode
  const machine = machines.find((m) => m.nodeId === nodeKeyOf(nodeId))
  const offline = !machine?.online
  const offlineText = intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' })
  const loadFailed = intl.formatMessage({ id: 'schedule.loadFailed', defaultMessage: 'Could not load schedule' })
  const statusText = (m: (typeof machines)[number]) => (m.query.isError ? loadFailed : offlineText)
  const rows = filtered.flatMap((m) =>
    m.jobs.map((job) => ({
      ...job,
      nodeId: m.remoteId,
      running: m.online && m.running.includes(job.id),
      machine: multiple ? m.label + (m.online ? '' : ' · ' + statusText(m)) : undefined,
    })),
  )
  const machineLabel = machine ? machine.label + (offline ? ' · ' + statusText(machine) : '') : offlineText
  const jobs = machine?.query
  const job = machine?.jobs.find((item) => item.id === id)
  const editing = editor?.kind === 'edit' ? machine?.jobs.find((item) => item.id === editor.id) : null
  const needResources = visible && !offline && (!!job || !!editor)
  const providers = useQuery({ ...providersQueryFor(nodeId), enabled: needResources }).data ?? []
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  const activeNodeId = useProjectStore((s) => s.activeNodeId)
  const activeProjectId = useProjectStore((s) => s.activeProjectId)
  const activeWorkspaceId = useProjectStore((s) => s.activeWorkspaceId)
  const onActiveMachine = sameNode(activeNodeId, nodeId)
  useEffect(() => {
    if (needResources && nodeId) void useProjectStore.getState().loadRemoteProjects(nodeId)
  }, [needResources, nodeId])
  const actions = useCronjobActions(nodeId)
  const history = useCronjobHistory(id ?? 0, visible && !offline && !!id, nodeId)
  const workflow = useCanvasWorkflows({ enabled: needResources && !!job?.canvasWorkflowId, nodeId }).workflows.find(
    (w) => w.id === job?.canvasWorkflowId,
  )
  const workspaceId = workflow?.workspaceId ?? job?.workspaceId
  const project = projects.find((p) => p.workspaces.some((w) => w.id === workspaceId))
  const workspace = project?.workspaces.find((w) => w.id === workspaceId)
  const provider = job?.taskType === 'chat' ? providers.find((p) => p.id === job.providerId) : undefined

  const [promptExpanded, setPromptExpanded, resetPromptExpanded] = useResettableState(false)
  const [copiedPrompt, setCopiedPrompt, resetCopiedPrompt] = useResettableState(false)

  const pageKey = `${nodeId ?? ''}:${id}`
  const [shownPage, setShownPage] = useState(pageKey)
  if (shownPage !== pageKey) {
    setShownPage(pageKey)
    resetPromptExpanded(false)
    resetCopiedPrompt(false)
  }

  useEffect(() => {
    if (visible && jobs?.isSuccess && !jobs.isFetching && id !== null && !job)
      useNavigationStore.getState().selectSchedule(null)
  }, [visible, jobs?.isSuccess, jobs?.isFetching, id, job])

  const running = id !== null && (actions.runningIds.has(id) || !!machine?.running.includes(id))

  function newSchedule(template?: ScheduleTemplate) {
    if (filtered.length > 1) setChoose({ template })
    else if (filtered[0]?.online) setScheduleEditor({ kind: 'new', nodeId: filtered[0].remoteId, template })
  }

  async function showRun(run: CronjobExecutionHistoryItem, chatId: number) {
    const ref = { nodeId, chatId }
    const { main } = useNavigationStore.getState()
    const existing = useEditorStore.getState().findChatTab(ref)
    // The schedule's workspace may have changed since the run.
    const workspaceId = existing
      ? existing.workspaceId
      : (await apiFor(nodeId).chatHistoryGet(chatId, { limit: 1 })).workspaceId
    if (workspaceId != null && nodeId && !findWorkspace(workspaceId, nodeId)) {
      await useProjectStore.getState().loadRemoteProjects(nodeId)
    }
    const location = workspaceId == null ? undefined : findWorkspace(workspaceId, nodeId)
    const current = useNavigationStore.getState()
    if (current.main !== main || current.scheduleJobId !== id || current.scheduleNodeId !== nodeId) return
    useProjectStore.getState().setActiveWorkspace(location?.workspace.id ?? null, location?.projectId, nodeId)
    if (!nodeId && !existing) return onOpenChat(chatId, run.title, run.providerId)
    useEditorStore.getState().openChatTab(existing?.tabId ?? chatTabId(ref), run.title, undefined, run.providerId)
    showWorkbench()
  }

  function openRun(run: CronjobExecutionHistoryItem) {
    if (!run.chatId || offline) return
    showRun(run, run.chatId).catch((error: unknown) =>
      reportError(intl.formatMessage({ id: 'schedule.openFailed', defaultMessage: 'Could not open run' }), error),
    )
  }
  const loading = (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
    </div>
  )

  function reportError(message: string, error?: unknown) {
    toast.error(message, {
      description: error instanceof Error ? error.message : error == null ? undefined : String(error),
    })
  }

  function runJob(target: CronjobTask) {
    const message = intl.formatMessage({ id: 'schedule.runFailed', defaultMessage: 'Could not run schedule' })
    actions
      .run(target)
      .then((result) => {
        if (!result.success) reportError(message, result.error)
      })
      .catch((error: unknown) => reportError(message, error))
  }

  async function removeJob(target: CronjobTask) {
    if (
      !(await confirmDialog({
        title: intl.formatMessage(
          { id: 'schedule.deleteTitle', defaultMessage: 'Delete “{name}”?' },
          { name: target.name },
        ),
        description: intl.formatMessage({
          id: 'schedule.deleteHint',
          defaultMessage: 'It stops running. Conversations from past runs are kept.',
        }),
        confirmLabel: intl.formatMessage({ id: 'schedule.delete', defaultMessage: 'Delete schedule' }),
        destructive: true,
      }))
    )
      return
    try {
      await actions.remove(target.id)
    } catch (error) {
      reportError(
        intl.formatMessage({ id: 'schedule.deleteFailed', defaultMessage: 'Could not delete schedule' }),
        error,
      )
    }
  }

  async function setJobEnabled(target: CronjobTask, enabled: boolean) {
    try {
      await actions.setEnabled(target, enabled)
    } catch (error) {
      reportError(
        intl.formatMessage({ id: 'schedule.updateFailed', defaultMessage: 'Could not update schedule' }),
        error,
      )
    }
  }

  async function copyPrompt(prompt: string) {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopiedPrompt(true)
      window.setTimeout(() => setCopiedPrompt(false), 1600)
    } catch {
      toast.error(intl.formatMessage({ id: 'common.copyFailed', defaultMessage: 'Could not copy' }))
    }
  }

  const resolveRunStatus = (run: CronjobExecutionHistoryItem): DisplayRunStatus => {
    if (run.chatId != null) {
      const key = chatKey({ nodeId, chatId: run.chatId })
      if ((pendingByChat.get(key)?.length ?? 0) > 0) return 'waiting'
      if (runningChats.has(key)) return 'running'
    }
    return run.status
  }

  const pageTitle = intl.formatMessage({ id: 'cronjob.page.title', defaultMessage: 'Schedule' })
  const activeDays = job ? (job.schedule.days.length ? job.schedule.days : DEFAULT_DAYS) : []
  const recentRuns = history.data ? history.data.slice(0, HEALTH_STRIP_LIMIT).reverse() : []
  const collapsiblePrompt = job?.prompt ? isLongPrompt(job.prompt) : false

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {/* The way back to the list, now that the sidebar keeps none. */}
        {id !== null ? (
          <>
            <TitlebarCrumb data-testid="schedule-back" onClick={() => selectSchedule(null)}>
              {pageTitle}
            </TitlebarCrumb>
            <TitlebarCurrent>{job?.name}</TitlebarCurrent>
            {(multiple || offline) && <span className="ml-auto truncate pr-3">{machineLabel}</span>}
          </>
        ) : (
          <TitlebarTitle>{pageTitle}</TitlebarTitle>
        )}
        {id === null && rows.length > 0 && loadingList && (
          <Loader2
            role="status"
            aria-label={intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
            className="size-3.5 animate-spin"
          />
        )}
        {id === null && multiple && (
          <MachineFilter
            className="ml-auto mr-3"
            value={selected?.nodeId ?? 'all'}
            onChange={setFilter}
            machines={machines.map((m) => ({
              nodeId: m.nodeId,
              label: m.label,
              offline: !m.online,
              syncedAt: m.query.dataUpdatedAt,
              status: !m.online
                ? statusText(m)
                : m.query.isPending
                  ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })
                  : undefined,
            }))}
          />
        )}
        {id === null && !multiple && machines[0]?.query.isError && rows.length > 0 && (
          <span role="status" className="ml-auto pr-3">
            {loadFailed}
          </span>
        )}
      </TitlebarRow>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto scroll-fade-y px-6 sm:px-8">
        {job ? (
          <div className="mx-auto w-full max-w-3xl space-y-8 py-8">
            {/* Header & Controls */}
            <header className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight text-foreground">
                    {job.name}
                  </h1>
                  <StatusBadge tone={job.enabled ? 'ok' : 'neutral'}>
                    {job.enabled
                      ? intl.formatMessage({ id: 'schedule.active', defaultMessage: 'Active' })
                      : intl.formatMessage({ id: 'schedule.paused', defaultMessage: 'Paused' })}
                  </StatusBadge>
                  {job.taskType === 'canvas-workflow' && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <Workflow className="size-3" />
                      {intl.formatMessage({ id: 'cronjob.listItem.workflow', defaultMessage: 'Workflow' })}
                    </span>
                  )}
                </div>

                {job.lastRunAt && (
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {intl.formatMessage(
                      { id: 'schedule.lastRunRelative', defaultMessage: 'Last run {time}' },
                      { time: relativeTime(job.lastRunAt) },
                    )}
                    {job.lastResult?.durationMs != null && (
                      <span className="text-muted-foreground"> · {formatDuration(job.lastResult.durationMs)}</span>
                    )}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  disabled={offline}
                  checked={job.enabled}
                  className="mr-1.5"
                  aria-label={intl.formatMessage({ id: 'cronjob.editor.enabled', defaultMessage: 'Enabled' })}
                  onCheckedChange={(value) => void setJobEnabled(job, value)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  disabled={running || offline}
                  onClick={() => runJob(job)}
                >
                  {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                  {intl.formatMessage({ id: 'schedule.run', defaultMessage: 'Run now' })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
                  disabled={offline}
                  onClick={() => setScheduleEditor({ kind: 'edit', id: job.id })}
                >
                  <Pencil className="size-3.5" />
                  {intl.formatMessage({ id: 'common.edit', defaultMessage: 'Edit' })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}
                  title={intl.formatMessage({ id: 'common.delete', defaultMessage: 'Delete' })}
                  disabled={offline}
                  onClick={() => void removeJob(job)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </header>

            {/* Last Error Banner */}
            {job.lastResult?.status === 'error' && job.lastResult.error && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-xl bg-status-error/10 px-4 py-3 text-xs text-status-error"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-medium">
                    {intl.formatMessage({ id: 'schedule.failed', defaultMessage: 'Last run failed' })}
                  </div>
                  <p className="break-words text-status-error/85">{job.lastResult.error}</p>
                </div>
              </div>
            )}

            {/* Overview Metadata Strip (borderless tonal surface) */}
            <section className="grid grid-cols-1 gap-6 rounded-xl bg-muted/45 px-5 py-4 sm:grid-cols-3 dark:bg-muted/30">
              {/* Schedule */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <CalendarClock className="size-3.5 opacity-75" />
                  {intl.formatMessage({ id: 'schedule.frequency', defaultMessage: 'Frequency' })}
                </div>
                <div className="text-sm font-medium tabular-nums text-foreground">
                  {describeSchedule(intl, job.schedule)}
                </div>
                <div className="flex items-center gap-1 pt-0.5">
                  {WEEKDAYS.map((day) => {
                    const active = activeDays.includes(day)
                    return (
                      <span
                        key={day}
                        title={weekdayName(intl, day, 'long')}
                        className={cn(
                          'flex size-5 items-center justify-center rounded-md text-[11px] font-medium',
                          active
                            ? 'bg-background text-foreground shadow-tab dark:bg-secondary'
                            : 'text-muted-foreground',
                        )}
                      >
                        {weekdayName(intl, day, 'narrow')}
                      </span>
                    )
                  })}
                </div>
              </div>

              {/* Next Run */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Timer className="size-3.5 opacity-75" />
                  {intl.formatMessage({ id: 'schedule.nextRun', defaultMessage: 'Next run' })}
                </div>
                <div
                  className={cn(
                    'text-sm font-medium tabular-nums',
                    job.enabled && job.nextRunAt ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {!job.enabled ? '–' : formatDateTime(intl, job.nextRunAt)}
                </div>
                <div className="text-xs tabular-nums text-muted-foreground">
                  {job.lastRunAt
                    ? intl.formatMessage(
                        { id: 'schedule.lastRunAt', defaultMessage: 'Last: {time}' },
                        { time: formatDateTime(intl, job.lastRunAt) },
                      )
                    : intl.formatMessage({ id: 'cronjob.history.empty', defaultMessage: 'No executions yet' })}
                </div>
              </div>

              {/* Execution Target */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  {job.taskType === 'canvas-workflow' ? (
                    <>
                      <Workflow className="size-3.5 opacity-75" />
                      {intl.formatMessage({ id: 'cronjob.editor.workflowLabel', defaultMessage: 'Workflow' })}
                    </>
                  ) : (
                    <>
                      <FolderGit2 className="size-3.5 opacity-75" />
                      {intl.formatMessage({ id: 'schedule.environment', defaultMessage: 'Environment' })}
                    </>
                  )}
                </div>
                <div className="space-y-1.5">
                  {workflow && nodeId ? (
                    <span className="block truncate text-sm font-medium">{workflow.name}</span>
                  ) : workflow ? (
                    <button
                      type="button"
                      className="group inline-flex max-w-full items-center gap-1 text-left text-sm font-medium text-link hover:underline underline-offset-2"
                      disabled={offline}
                      onClick={() =>
                        void openWorkflowApp(workflow.id).catch((e) =>
                          toast.error(e instanceof Error ? e.message : String(e)),
                        )
                      }
                    >
                      <span className="truncate">{workflow.name}</span>
                      <ArrowUpRight className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </button>
                  ) : job.taskType === 'canvas-workflow' && job.canvasWorkflowId != null ? (
                    <div className="truncate font-mono text-sm font-medium text-muted-foreground">
                      #{job.canvasWorkflowId}
                    </div>
                  ) : null}
                  {project && (
                    <div
                      className="truncate text-sm font-medium text-foreground"
                      title={workspace ? `${project.name} / ${workspace.name}` : project.name}
                    >
                      {project.name}
                      {workspace && <span className="font-normal text-muted-foreground"> / {workspace.name}</span>}
                    </div>
                  )}
                  {job.taskType === 'chat' && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5 text-foreground/85">
                        {provider?.logo ? (
                          <ModelSelectorLogo
                            provider={provider.logo as ModelSelectorLogoProps['provider']}
                            className="size-3.5"
                          />
                        ) : (
                          <Bot className="size-3.5 text-muted-foreground" />
                        )}
                        {provider?.label ?? job.providerId}
                      </span>
                      {job.modelId && (
                        <span className="max-w-full truncate rounded-md bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground dark:bg-background/40">
                          {job.modelId}
                        </span>
                      )}
                      {job.modeId && (
                        <span className="rounded-md bg-background/60 px-1.5 py-0.5 text-[11px] capitalize text-muted-foreground dark:bg-background/30">
                          {job.modeId}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Prompt Section */}
            {job.prompt && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {intl.formatMessage({ id: 'cronjob.editor.prompt', defaultMessage: 'Prompt' })}
                  </h2>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => void copyPrompt(job.prompt)}
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="size-3 text-status-ok" />
                        {intl.formatMessage({ id: 'common.copied', defaultMessage: 'Copied' })}
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" />
                        {intl.formatMessage({ id: 'common.copy', defaultMessage: 'Copy' })}
                      </>
                    )}
                  </Button>
                </div>

                <div className="rounded-xl bg-muted/35 px-5 py-4 dark:bg-muted/25">
                  <div className="relative">
                    <p
                      className={cn(
                        'whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90',
                        collapsiblePrompt && !promptExpanded && 'max-h-44 overflow-hidden',
                      )}
                    >
                      {job.prompt}
                    </p>
                    {collapsiblePrompt && !promptExpanded && (
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-muted/95 via-muted/70 to-transparent" />
                    )}
                  </div>
                  {collapsiblePrompt && (
                    <button
                      type="button"
                      className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                      onClick={() => setPromptExpanded((v) => !v)}
                    >
                      {promptExpanded ? (
                        <>
                          <ChevronUp className="size-3.5" />
                          {intl.formatMessage({ id: 'schedule.showLess', defaultMessage: 'Show less' })}
                        </>
                      ) : (
                        <>
                          <ChevronDown className="size-3.5" />
                          {intl.formatMessage({ id: 'schedule.showMore', defaultMessage: 'Show full prompt' })}
                        </>
                      )}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Execution History Section */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-xs font-semibold tracking-wide text-muted-foreground">
                    {intl.formatMessage({ id: 'schedule.runs', defaultMessage: 'Runs' })}
                  </h2>
                  {history.data && history.data.length > 0 && (
                    <>
                      <span className="rounded-full bg-muted/80 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                        {history.data.length}
                      </span>
                      <div className="hidden items-center gap-1 sm:flex" aria-hidden="true">
                        {recentRuns.map((run, idx) => {
                          const displayStatus = resolveRunStatus(run)
                          return (
                            <span
                              key={run.chatId ?? `${run.timestamp}-${idx}`}
                              title={`${intl.formatMessage(
                                {
                                  id: 'schedule.runStatus',
                                  defaultMessage:
                                    '{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}',
                                },
                                { status: displayStatus },
                              )} · ${formatDateTime(intl, run.timestamp)}`}
                              className={cn(
                                'h-2.5 w-1.5 rounded-full',
                                displayStatus === 'waiting'
                                  ? 'animate-pulse bg-status-warn/85'
                                  : displayStatus === 'running'
                                    ? 'animate-pulse bg-status-info/80'
                                    : displayStatus === 'success'
                                      ? 'bg-status-ok/75'
                                      : displayStatus === 'error'
                                        ? 'bg-status-error/80'
                                        : 'bg-muted-foreground/30',
                              )}
                            />
                          )
                        })}
                      </div>
                    </>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground hover:text-foreground"
                  disabled={offline || history.isFetching}
                  onClick={() => void history.refetch()}
                >
                  <RefreshCw className={cn('size-3', history.isFetching && 'animate-spin')} />
                  {intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
                </Button>
              </div>

              {offline && !history.data && <p className="text-xs text-muted-foreground">{offlineText}</p>}
              {!offline && history.isPending && (
                <div className="space-y-1">
                  {[0, 1, 2].map((item) => (
                    <div key={item} className="flex items-center gap-3.5 rounded-xl px-3 py-2.5 -mx-3">
                      <div className="size-7 shrink-0 animate-pulse rounded-lg bg-muted/60" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted/60" />
                        <div className="h-2.5 w-1/4 animate-pulse rounded bg-muted/45" />
                      </div>
                      <div className="h-3 w-28 shrink-0 animate-pulse rounded bg-muted/50" />
                    </div>
                  ))}
                </div>
              )}

              {history.isError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl bg-status-error/10 px-4 py-3 text-xs text-status-error"
                >
                  <AlertCircle className="size-4 shrink-0" />
                  {intl.formatMessage({ id: 'schedule.historyFailed', defaultMessage: 'Could not load runs' })} ·{' '}
                  {history.error.message}
                </div>
              )}

              {history.isSuccess && history.data.length === 0 && (
                <EmptyState
                  icon={Play}
                  title={intl.formatMessage({ id: 'cronjob.history.empty', defaultMessage: 'No executions yet' })}
                  description={intl.formatMessage({
                    id: 'cronjob.history.emptyHint',
                    defaultMessage: 'Run it now or wait for the schedule.',
                  })}
                />
              )}

              {history.data && history.data.length > 0 && (
                <div className="space-y-0.5">
                  {history.data.map((run, index) => {
                    const displayStatus = resolveRunStatus(run)
                    const summary = cleanRunTitle(run.title)
                    const statusText = intl.formatMessage(
                      {
                        id: 'schedule.runStatus',
                        defaultMessage:
                          '{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}',
                      },
                      { status: displayStatus },
                    )
                    return (
                      <button
                        type="button"
                        key={run.chatId ?? `${run.timestamp}-${index}`}
                        disabled={!run.chatId || offline}
                        className="group -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-row-hover disabled:cursor-default"
                        onClick={() => openRun(run)}
                      >
                        <RunStatusTile status={displayStatus} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground/90" title={summary}>
                            {summary}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            <span
                              className={cn(
                                'font-medium',
                                displayStatus === 'waiting'
                                  ? 'text-status-warn'
                                  : displayStatus === 'running'
                                    ? 'text-status-info'
                                    : displayStatus === 'success'
                                      ? 'text-status-ok'
                                      : displayStatus === 'error'
                                        ? 'text-status-error'
                                        : 'text-muted-foreground',
                              )}
                            >
                              {statusText}
                            </span>
                            <span className="text-muted-foreground/70">·</span>
                            <span>{relativeTime(run.timestamp)}</span>
                            {multiple && <span className="truncate">{machine?.label}</span>}
                            {run.model && (
                              <>
                                <span className="text-muted-foreground/70">·</span>
                                <span className="truncate font-mono text-[11px] text-muted-foreground">
                                  {run.model}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                            {formatDateTime(intl, run.timestamp)}
                          </span>
                          {run.chatId && (
                            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground/70 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        ) : id !== null ? (
          <div className="m-auto">
            {offline ? (
              <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                {loadFailed} · {jobs?.error?.message ?? offlineText}
              </div>
            ) : (
              loading
            )}
          </div>
        ) : rows.length > 0 ? (
          <ScheduleTable jobs={rows} onNew={() => newSchedule()} canCreate={canCreate} />
        ) : loadingList ? (
          <div className="m-auto">{loading}</div>
        ) : !canCreate ? (
          <div className="m-auto text-xs text-muted-foreground">
            {filtered.some((m) => m.query.isError) ? loadFailed : offlineText}
          </div>
        ) : (
          <div className="@container m-auto w-full max-w-3xl py-10">
            <div className="text-center">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                {intl.formatMessage({ id: 'schedule.landing', defaultMessage: 'Schedule a task' })}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {intl.formatMessage({
                  id: 'schedule.hint',
                  defaultMessage: 'Let an agent handle recurring work in your repository.',
                })}
              </p>
              <div className="mt-5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => newSchedule()}
                >
                  <Plus className="size-3.5" />
                  {intl.formatMessage({ id: 'schedule.new', defaultMessage: 'New schedule' })}
                </Button>
              </div>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3 @min-[40rem]:grid-cols-2">
              {suggestions.map(([key, Icon, prompt, time, days]) => {
                const templateSchedule = { type: 'daily' as const, time, days: [...days] }
                return (
                  <LaunchTile
                    key={key}
                    icon={<Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                    title={intl.formatMessage(titles[key])}
                    description={intl.formatMessage(descriptions[key])}
                    meta={time}
                    onClick={() =>
                      newSchedule({
                        name: intl.formatMessage(titles[key]),
                        prompt,
                        schedule: templateSchedule,
                      })
                    }
                  />
                )
              })}
            </div>
          </div>
        )}
      </div>
      <Dialog
        open={visible && !!choose}
        onOpenChange={(open) => {
          if (!open) setChoose(undefined)
        }}
      >
        <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage({ id: 'schedule.chooseMachine', defaultMessage: 'Choose a machine' })}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-1">
            {machines.map((m) => (
              <Button
                key={m.nodeId}
                variant="ghost"
                className="w-full justify-start gap-2"
                disabled={!m.online || !m.query.isSuccess}
                onClick={() => {
                  setScheduleEditor({ kind: 'new', nodeId: m.remoteId, template: choose?.template })
                  setChoose(undefined)
                }}
              >
                <Monitor className="size-4" />
                <span className="truncate">{m.label}</span>
                {m.online && m.query.isPending && <Loader2 className="ml-auto size-3.5 animate-spin" />}
                {!m.online && <span className="ml-auto text-xs text-muted-foreground">{statusText(m)}</span>}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <ChatApiProvider nodeId={nodeId}>
        <CronjobEditorDialog
          key={nodeKeyOf(nodeId)}
          open={visible && !!editor && (editor.kind === 'new' || !!editing)}
          offline={offline}
          machineLabel={multiple || offline ? machineLabel : undefined}
          initial={editing ?? null}
          template={editor?.kind === 'new' ? editor.template : undefined}
          projects={projects}
          providers={providers}
          activeProjectId={onActiveMachine ? (activeProjectId ?? undefined) : undefined}
          activeWorkspaceId={onActiveMachine ? (activeWorkspaceId ?? undefined) : undefined}
          onOpenChange={(open) => {
            if (!open) setScheduleEditor(null)
          }}
          onSave={async (input) => {
            if (offline) throw new Error(offlineText)
            const saved = editing ? await actions.update(editing.id, input) : await actions.create(input)
            if (useNavigationStore.getState().scheduleEditor !== editor) return
            if (editing) setScheduleEditor(null)
            else selectSchedule(saved.id, nodeId)
          }}
        />
      </ChatApiProvider>
    </div>
  )
}

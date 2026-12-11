import { useEffect, useState } from "react"
import { defineMessages, useIntl } from "react-intl"
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Copy,
  FileText,
  FolderGit2,
  ListTodo,
  Loader2,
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
} from "lucide-react"
import { toast } from "sonner"
import { ModelSelectorLogo, type ModelSelectorLogoProps } from "@/components/ai-elements/model-selector"
import { TitlebarRow } from "@/components/app-shell/TitlebarRow"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { useCanvasWorkflows } from "@/lib/canvas-workflow-queries"
import { openWorkflowApp } from "@/lib/mcp-app-navigation"
import { chatKey } from "@/lib/chat-ref"
import { useCronjobActions, useCronjobEvents, useCronjobHistory, useCronjobs } from "@/lib/cronjob-queries"
import { formatDuration, formatRelativeTime } from "@/lib/format"
import { usePageVisible } from "@/lib/page-visibility"
import { useProviders } from "@/lib/provider-queries"
import { cn } from "@/lib/utils"
import { useChatPendingInputStore } from "@/stores/chat-pending-input-store"
import { useChatRunningStore } from "@/stores/chat-running-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { useProjectStore } from "@/stores/project-store"
import type { CronjobExecutionHistoryItem, CronjobTask } from "@/types/cronjob"
import { CronjobEditorDialog } from "./CronjobEditorDialog"
import { ScheduleTable } from "./ScheduleTable"
import { cleanRunTitle, DEFAULT_DAYS, describeSchedule, formatDateTime, WEEKDAYS, weekdayName } from "./cronjobUtils"

const titles = defineMessages({
  summary: { id: "schedule.summary", defaultMessage: "Morning repository summary" },
  dependencies: { id: "schedule.dependencies", defaultMessage: "Dependency updates" },
  tests: { id: "schedule.tests", defaultMessage: "Nightly tests" },
  todos: { id: "schedule.todos", defaultMessage: "TODO cleanup" },
  changes: { id: "schedule.changes", defaultMessage: "Weekly changelog" },
  security: { id: "schedule.security", defaultMessage: "Weekly security review" },
})
const descriptions = defineMessages({
  summary: { id: "schedule.summaryDesc", defaultMessage: "Catch up on yesterday’s commits." },
  dependencies: { id: "schedule.dependenciesDesc", defaultMessage: "Check for outdated packages." },
  tests: { id: "schedule.testsDesc", defaultMessage: "Review test results each night." },
  todos: { id: "schedule.todosDesc", defaultMessage: "Find TODOs that can be closed." },
  changes: { id: "schedule.changesDesc", defaultMessage: "Draft release notes from recent changes." },
  security: { id: "schedule.securityDesc", defaultMessage: "Review dependencies for advisories." },
})
const suggestions = [
  ["summary", Sunrise, "Summarize commits from the last day.", "08:00", [1, 2, 3, 4, 5]],
  ["dependencies", Package, "List available dependency updates and summarize relevant changes.", "09:00", [1]],
  ["tests", TestTube, "Run the project test suite and summarize failures.", "23:00", [0, 1, 2, 3, 4, 5, 6]],
  ["todos", ListTodo, "Review TODO comments and identify completed or obsolete items.", "14:00", [3]],
  ["changes", FileText, "Draft a changelog for the past week from the repository history.", "16:00", [5]],
  [
    "security",
    ShieldCheck,
    "Check project dependencies against published advisories and summarize recommended updates.",
    "10:00",
    [1],
  ],
] as const

const PROMPT_COLLAPSE_LINES = 8
const PROMPT_COLLAPSE_CHARS = 480
const HEALTH_STRIP_LIMIT = 12

function isLongPrompt(prompt: string): boolean {
  return prompt.length > PROMPT_COLLAPSE_CHARS || prompt.split("\n").length > PROMPT_COLLAPSE_LINES
}

type DisplayRunStatus = CronjobExecutionHistoryItem["status"] | "waiting"

function RunStatusBadge({ status }: { status: DisplayRunStatus }) {
  if (status === "waiting") {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-warn/10 text-status-warn">
        <AlertCircle className="size-3.5" />
      </span>
    )
  }
  if (status === "running") {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-info/10 text-status-info">
        <Loader2 className="size-3.5 animate-spin" />
      </span>
    )
  }
  if (status === "success") {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-ok/10 text-status-ok">
        <CheckCircle2 className="size-3.5" />
      </span>
    )
  }
  if (status === "error") {
    return (
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-error/10 text-status-error">
        <XCircle className="size-3.5" />
      </span>
    )
  }
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
      <CircleDot className="size-3.5" />
    </span>
  )
}

export function CronjobPage({ onOpenChat }: { onOpenChat: (id: number, title: string, provider?: string) => void }) {
  const intl = useIntl()
  const visible = usePageVisible()
  useCronjobEvents(visible)
  const jobs = useCronjobs(visible)
  const providers = useProviders({ enabled: visible }).data ?? []
  const runningChats = useChatRunningStore((s) => s.runningChats)
  const pendingByChat = useChatPendingInputStore((s) => s.pendingByChat)
  const id = useNavigationStore((s) => s.scheduleJobId)
  const editor = useNavigationStore((s) => s.scheduleEditor)
  const nav = useNavigationStore.getState()
  const projects = useProjectStore((s) => s.projects)
  const job = jobs.data?.find((item) => item.id === id)
  const editing = editor?.kind === "edit" ? jobs.data?.find((item) => item.id === editor.id) : null
  const actions = useCronjobActions()
  const history = useCronjobHistory(id ?? 0, visible && !!id)
  const workflow = useCanvasWorkflows({ enabled: visible && !!job?.canvasWorkflowId }).workflows.find(
    (w) => w.id === job?.canvasWorkflowId,
  )
  const workspaceId = workflow?.workspaceId ?? job?.workspaceId
  const project = projects.find((p) => p.workspaces.some((w) => w.id === workspaceId))
  const workspace = project?.workspaces.find((w) => w.id === workspaceId)
  const provider = job?.taskType === "chat" ? providers.find((p) => p.id === job.providerId) : undefined

  const [promptExpanded, setPromptExpanded] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)

  useEffect(() => {
    setPromptExpanded(false)
    setCopiedPrompt(false)
  }, [id])

  useEffect(() => {
    if (visible && jobs.isSuccess && !jobs.isFetching && id !== null && !job) nav.selectSchedule(null)
  }, [visible, jobs.isSuccess, jobs.isFetching, id, job, nav.selectSchedule])

  const running = id !== null && actions.runningIds.has(id)
  const loading = (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {intl.formatMessage({ id: "common.loading", defaultMessage: "Loading…" })}
    </div>
  )

  function reportError(message: string, error?: unknown) {
    toast.error(message, {
      description: error instanceof Error ? error.message : error == null ? undefined : String(error),
    })
  }

  async function runJob(target: CronjobTask) {
    const message = intl.formatMessage({ id: "schedule.runFailed", defaultMessage: "Could not run schedule" })
    try {
      const result = await actions.run(target)
      if (!result.success) reportError(message, result.error)
    } catch (error) {
      reportError(message, error)
    }
  }

  async function removeJob(target: CronjobTask) {
    const confirm = intl.formatMessage(
      { id: "cronjob.page.deleteConfirm", defaultMessage: 'Delete schedule "{name}"?' },
      { name: target.name },
    )
    if (!window.confirm(confirm)) return
    try {
      await actions.remove(target.id)
    } catch (error) {
      reportError(intl.formatMessage({ id: "schedule.deleteFailed", defaultMessage: "Could not delete schedule" }), error)
    }
  }

  async function setJobEnabled(target: CronjobTask, enabled: boolean) {
    try {
      await actions.setEnabled(target, enabled)
    } catch (error) {
      reportError(intl.formatMessage({ id: "schedule.updateFailed", defaultMessage: "Could not update schedule" }), error)
    }
  }

  async function copyPrompt(prompt: string) {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopiedPrompt(true)
      window.setTimeout(() => setCopiedPrompt(false), 1600)
    } catch {
      toast.error(intl.formatMessage({ id: "common.copyFailed", defaultMessage: "Copy failed" }))
    }
  }

  const resolveRunStatus = (run: CronjobExecutionHistoryItem): DisplayRunStatus => {
    if (run.chatId != null) {
      const key = chatKey({ chatId: run.chatId })
      if ((pendingByChat.get(key)?.length ?? 0) > 0) return "waiting"
      if (runningChats.has(key)) return "running"
    }
    return run.status
  }

  const activeDays = job ? (job.schedule.days.length ? job.schedule.days : DEFAULT_DAYS) : []
  const recentRuns = history.data ? history.data.slice(0, HEALTH_STRIP_LIMIT).reverse() : []
  const collapsiblePrompt = job?.prompt ? isLongPrompt(job.prompt) : false

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {/* The way back to the list, now that the sidebar keeps none. */}
        {id !== null ? (
          <>
            <button
              type="button"
              data-testid="schedule-back"
              className="no-drag rounded-md px-1 -mx-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() => nav.selectSchedule(null)}
            >
              {intl.formatMessage({ id: "cronjob.page.title", defaultMessage: "Schedules" })}
            </button>
            <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" />
            <span className="truncate text-foreground/85">{job?.name}</span>
          </>
        ) : (
          intl.formatMessage({ id: "cronjob.page.title", defaultMessage: "Schedules" })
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
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                      job.enabled
                        ? "bg-status-ok/10 text-status-ok"
                        : "bg-muted/80 text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        job.enabled ? "bg-status-ok" : "bg-muted-foreground/50",
                      )}
                    />
                    {job.enabled
                      ? intl.formatMessage({ id: "schedule.active", defaultMessage: "Active" })
                      : intl.formatMessage({ id: "schedule.paused", defaultMessage: "Paused" })}
                  </span>
                  {job.taskType === "canvas-workflow" && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <Workflow className="size-3" />
                      {intl.formatMessage({ id: "cronjob.listItem.workflow", defaultMessage: "Workflow" })}
                    </span>
                  )}
                </div>

                {job.lastRunAt && (
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {intl.formatMessage(
                      { id: "schedule.lastRunRelative", defaultMessage: "Last run {time}" },
                      { time: formatRelativeTime(intl, job.lastRunAt) },
                    )}
                    {job.lastResult?.durationMs != null && (
                      <span className="text-muted-foreground/70"> · {formatDuration(job.lastResult.durationMs)}</span>
                    )}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  checked={job.enabled}
                  className="mr-1.5"
                  aria-label={intl.formatMessage({ id: "cronjob.editor.enabled", defaultMessage: "Enabled" })}
                  onCheckedChange={(value) => void setJobEnabled(job, value)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  disabled={running}
                  onClick={() => void runJob(job)}
                >
                  {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                  {intl.formatMessage({ id: "schedule.run", defaultMessage: "Run now" })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
                  onClick={() => nav.setScheduleEditor({ kind: "edit", id: job.id })}
                >
                  <Pencil className="size-3.5" />
                  {intl.formatMessage({ id: "common.edit", defaultMessage: "Edit" })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={intl.formatMessage({ id: "common.delete", defaultMessage: "Delete" })}
                  title={intl.formatMessage({ id: "common.delete", defaultMessage: "Delete" })}
                  onClick={() => void removeJob(job)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </header>

            {/* Last Error Banner */}
            {job.lastResult?.status === "error" && job.lastResult.error && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-2xl bg-status-error/8 px-4 py-3 text-xs text-status-error"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-medium">
                    {intl.formatMessage({ id: "schedule.failed", defaultMessage: "Last run failed" })}
                  </div>
                  <p className="break-words text-status-error/85">{job.lastResult.error}</p>
                </div>
              </div>
            )}

            {/* Overview Metadata Strip (borderless tonal surface) */}
            <section className="grid grid-cols-1 gap-6 rounded-2xl bg-muted/45 px-5 py-4 sm:grid-cols-3 dark:bg-muted/30">
              {/* Schedule */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <CalendarClock className="size-3.5 opacity-75" />
                  {intl.formatMessage({ id: "schedule.frequency", defaultMessage: "Frequency" })}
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
                        title={weekdayName(intl, day, "long")}
                        className={cn(
                          "flex size-5 items-center justify-center rounded-md text-[11px] font-medium",
                          active
                            ? "bg-background text-foreground shadow-tab dark:bg-secondary"
                            : "text-muted-foreground/45",
                        )}
                      >
                        {weekdayName(intl, day, "narrow")}
                      </span>
                    )
                  })}
                </div>
              </div>

              {/* Next Run */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Timer className="size-3.5 opacity-75" />
                  {intl.formatMessage({ id: "schedule.nextRun", defaultMessage: "Next run" })}
                </div>
                <div
                  className={cn(
                    "text-sm font-medium tabular-nums",
                    job.enabled && job.nextRunAt ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {!job.enabled ? "–" : formatDateTime(intl, job.nextRunAt)}
                </div>
                <div className="text-xs tabular-nums text-muted-foreground/80">
                  {job.lastRunAt
                    ? intl.formatMessage(
                        { id: "schedule.lastRunAt", defaultMessage: "Last: {time}" },
                        { time: formatDateTime(intl, job.lastRunAt) },
                      )
                    : intl.formatMessage({ id: "cronjob.history.empty", defaultMessage: "No executions yet" })}
                </div>
              </div>

              {/* Execution Target */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  {job.taskType === "canvas-workflow" ? (
                    <>
                      <Workflow className="size-3.5 opacity-75" />
                      {intl.formatMessage({ id: "cronjob.editor.workflowLabel", defaultMessage: "Workflow" })}
                    </>
                  ) : (
                    <>
                      <FolderGit2 className="size-3.5 opacity-75" />
                      {intl.formatMessage({ id: "schedule.environment", defaultMessage: "Environment" })}
                    </>
                  )}
                </div>
                <div className="space-y-1.5">
                  {workflow ? (
                    <button
                      type="button"
                      className="group inline-flex max-w-full items-center gap-1 text-left text-sm font-medium text-link hover:underline underline-offset-2"
                      onClick={() => void openWorkflowApp(workflow.id).catch((e) => toast.error(e instanceof Error ? e.message : String(e)))}
                    >
                      <span className="truncate">{workflow.name}</span>
                      <ArrowUpRight className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </button>
                  ) : job.taskType === "canvas-workflow" && job.canvasWorkflowId != null ? (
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
                  {job.taskType === "chat" && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5 text-foreground/85">
                        {provider?.logo ? (
                          <ModelSelectorLogo
                            provider={provider.logo as ModelSelectorLogoProps["provider"]}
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
                        <span className="rounded-md bg-background/60 px-1.5 py-0.5 text-[11px] capitalize text-muted-foreground/85 dark:bg-background/30">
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
                    {intl.formatMessage({ id: "cronjob.editor.prompt", defaultMessage: "Prompt" })}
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
                        {intl.formatMessage({ id: "common.copied", defaultMessage: "Copied" })}
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" />
                        {intl.formatMessage({ id: "common.copy", defaultMessage: "Copy" })}
                      </>
                    )}
                  </Button>
                </div>

                <div className="rounded-2xl bg-muted/35 px-5 py-4 dark:bg-muted/25">
                  <div className="relative">
                    <p
                      className={cn(
                        "whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-foreground/90",
                        collapsiblePrompt && !promptExpanded && "max-h-44 overflow-hidden",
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
                          {intl.formatMessage({ id: "schedule.showLess", defaultMessage: "Show less" })}
                        </>
                      ) : (
                        <>
                          <ChevronDown className="size-3.5" />
                          {intl.formatMessage({ id: "schedule.showMore", defaultMessage: "Show full prompt" })}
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
                    {intl.formatMessage({ id: "schedule.runs", defaultMessage: "Runs" })}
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
                                  id: "schedule.runStatus",
                                  defaultMessage:
                                    "{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}",
                                },
                                { status: displayStatus },
                              )} · ${formatDateTime(intl, run.timestamp)}`}
                              className={cn(
                                "h-2.5 w-1.5 rounded-full",
                                displayStatus === "waiting"
                                  ? "animate-pulse bg-status-warn/85"
                                  : displayStatus === "running"
                                    ? "animate-pulse bg-status-info/80"
                                    : displayStatus === "success"
                                      ? "bg-status-ok/75"
                                      : displayStatus === "error"
                                        ? "bg-status-error/80"
                                        : "bg-muted-foreground/30",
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
                  disabled={history.isFetching}
                  onClick={() => void history.refetch()}
                >
                  <RefreshCw className={cn("size-3", history.isFetching && "animate-spin")} />
                  {intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" })}
                </Button>
              </div>

              {history.isPending && (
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
                  className="flex items-center gap-2 rounded-2xl bg-status-error/8 px-4 py-3 text-xs text-status-error"
                >
                  <AlertCircle className="size-4 shrink-0" />
                  {intl.formatMessage({ id: "schedule.historyFailed", defaultMessage: "Could not load runs" })} ·{" "}
                  {history.error.message}
                </div>
              )}

              {history.isSuccess && history.data.length === 0 && (
                <div className="flex flex-col items-center justify-center rounded-2xl bg-muted/25 px-6 py-9 text-center">
                  <div className="mb-2.5 flex size-9 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground/70">
                    <Play className="size-4" />
                  </div>
                  <p className="text-sm font-medium text-foreground/80">
                    {intl.formatMessage({ id: "cronjob.history.empty", defaultMessage: "No executions yet" })}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground/80">
                    {intl.formatMessage({
                      id: "cronjob.history.emptyHint",
                      defaultMessage: "Run the job manually or wait for the schedule.",
                    })}
                  </p>
                </div>
              )}

              {history.data && history.data.length > 0 && (
                <div className="space-y-0.5">
                  {history.data.map((run, index) => {
                    const displayStatus = resolveRunStatus(run)
                    const summary = cleanRunTitle(run.title)
                    const statusText = intl.formatMessage(
                      {
                        id: "schedule.runStatus",
                        defaultMessage:
                          "{status, select, waiting {Waiting for input} running {Running} success {Succeeded} error {Failed} other {Unknown}}",
                      },
                      { status: displayStatus },
                    )
                    return (
                      <button
                        type="button"
                        key={run.chatId ?? `${run.timestamp}-${index}`}
                        disabled={!run.chatId}
                        className="group -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-row-hover disabled:cursor-default"
                        onClick={() => run.chatId && onOpenChat(run.chatId, run.title, run.providerId)}
                      >
                        <RunStatusBadge status={displayStatus} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground/90" title={summary}>
                            {summary}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            <span
                              className={cn(
                                "font-medium",
                                displayStatus === "waiting"
                                  ? "text-status-warn"
                                  : displayStatus === "running"
                                    ? "text-status-info"
                                    : displayStatus === "success"
                                      ? "text-status-ok"
                                      : displayStatus === "error"
                                        ? "text-status-error"
                                        : "text-muted-foreground",
                              )}
                            >
                              {statusText}
                            </span>
                            <span className="text-muted-foreground/40">·</span>
                            <span>{formatRelativeTime(intl, run.timestamp)}</span>
                            {run.model && (
                              <>
                                <span className="text-muted-foreground/40">·</span>
                                <span className="truncate font-mono text-[11px] text-muted-foreground/80">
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
                            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground/35 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground" />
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
            {jobs.isError ? (
              <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                {intl.formatMessage({ id: "schedule.loadFailed", defaultMessage: "Could not load schedule" })} ·{" "}
                {jobs.error.message}
              </div>
            ) : (
              loading
            )}
          </div>
        ) : jobs.data && jobs.data.length > 0 ? (
          <ScheduleTable jobs={jobs.data} />
        ) : jobs.isPending ? (
          <div className="m-auto">{loading}</div>
        ) : (
          <div className="@container m-auto w-full max-w-3xl py-10">
            <div className="text-center">
              <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-muted/60 text-foreground/80">
                <CalendarClock className="size-6" />
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                {intl.formatMessage({ id: "schedule.landing", defaultMessage: "Schedule a task" })}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {intl.formatMessage({
                  id: "schedule.hint",
                  defaultMessage: "Let an agent handle recurring work in your repository.",
                })}
              </p>
              <div className="mt-5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => nav.setScheduleEditor({ kind: "new" })}
                >
                  <Plus className="size-3.5" />
                  {intl.formatMessage({ id: "schedule.new", defaultMessage: "New schedule" })}
                </Button>
              </div>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-3 @min-[40rem]:grid-cols-2">
              {suggestions.map(([key, Icon, prompt, time, days]) => {
                const templateSchedule = { type: "daily" as const, time, days: [...days] }
                return (
                  <button
                    type="button"
                    key={key}
                    className="group flex items-start gap-3.5 rounded-2xl bg-muted/40 p-4 text-left transition-colors hover:bg-muted/70 dark:bg-muted/25 dark:hover:bg-muted/45"
                    onClick={() =>
                      nav.setScheduleEditor({
                        kind: "new",
                        template: {
                          name: intl.formatMessage(titles[key]),
                          prompt,
                          schedule: templateSchedule,
                        },
                      })
                    }
                  >
                    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-background/80 text-muted-foreground transition-colors group-hover:text-foreground dark:bg-background/40">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {intl.formatMessage(titles[key])}
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/80">
                          {time}
                        </span>
                      </span>
                      <span className="block text-xs leading-relaxed text-muted-foreground">
                        {intl.formatMessage(descriptions[key])}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
      <CronjobEditorDialog
        open={visible && !!editor && (editor.kind === "new" || !!editing)}
        initial={editing ?? null}
        template={editor?.kind === "new" ? editor.template : undefined}
        projects={projects}
        providers={providers}
        activeProjectId={useProjectStore.getState().activeProjectId ?? undefined}
        activeWorkspaceId={useProjectStore.getState().activeWorkspaceId ?? undefined}
        onOpenChange={(open) => {
          if (!open) nav.setScheduleEditor(null)
        }}
        onSave={async (input) => {
          if (editing) await actions.update(editing.id, input)
          else nav.selectSchedule((await actions.create(input)).id)
          nav.setScheduleEditor(null)
        }}
      />
    </div>
  )
}

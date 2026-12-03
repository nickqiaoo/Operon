import { useEffect } from "react"
import { defineMessages, useIntl } from "react-intl"
import { CalendarClock, Loader2, Pencil, Play, Trash2, Sunrise, Package, TestTube, ListTodo, FileText, ShieldCheck } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { TitlebarRow } from "@/components/app-shell/TitlebarRow"
import { useCronjobs, useCronjobActions, useCronjobHistory } from "@/lib/cronjob-queries"
import { useCanvasWorkflows } from "@/lib/canvas-workflow-queries"
import { useProviders } from "@/lib/provider-queries"
import { usePageVisible } from "@/lib/page-visibility"
import { useNavigationStore } from "@/stores/navigation-store"
import type { CronjobTask } from "@/types/cronjob"
import { useProjectStore } from "@/stores/project-store"
import { CronjobEditorDialog } from "./CronjobEditorDialog"
import { describeSchedule, formatDateTime } from "./cronjobUtils"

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

export function CronjobPage({ onOpenChat }: { onOpenChat: (id: number, title: string, provider?: string) => void }) {
  const intl = useIntl()
  const visible = usePageVisible()
  const jobs = useCronjobs(visible)
  const providers = useProviders({ enabled: visible }).data ?? []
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
  useEffect(() => {
    if (visible && jobs.isSuccess && !jobs.isFetching && id !== null && !job) nav.selectSchedule(null)
  }, [visible, jobs.isSuccess, jobs.isFetching, id, job, nav.selectSchedule])
  const running = id !== null && actions.runningIds.has(id)
  const loading = (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" />
      {intl.formatMessage({ id: "common.loading", defaultMessage: "Loading…" })}
    </div>
  )

  function reportError(message: string, error?: unknown) {
    toast.error(message, {
      description: error instanceof Error ? error.message : error == null ? undefined : String(error),
    })
  }

  async function runJob(job: CronjobTask) {
    const message = intl.formatMessage({ id: "schedule.runFailed", defaultMessage: "Could not run schedule" })
    try {
      const result = await actions.run(job)
      if (!result.success) reportError(message, result.error)
    } catch (error) {
      reportError(message, error)
    }
  }

  async function removeJob(job: CronjobTask) {
    const confirm = intl.formatMessage(
      { id: "cronjob.page.deleteConfirm", defaultMessage: 'Delete schedule "{name}"?' },
      { name: job.name },
    )
    if (!window.confirm(confirm)) return
    try {
      await actions.remove(job.id)
    } catch (error) {
      reportError(intl.formatMessage({ id: "schedule.deleteFailed", defaultMessage: "Could not delete schedule" }), error)
    }
  }

  async function setJobEnabled(job: CronjobTask, enabled: boolean) {
    try {
      await actions.setEnabled(job, enabled)
    } catch (error) {
      reportError(intl.formatMessage({ id: "schedule.updateFailed", defaultMessage: "Could not update schedule" }), error)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center text-xs text-muted-foreground">
        {intl.formatMessage({ id: "cronjob.page.title", defaultMessage: "Schedules" })}
      </TitlebarRow>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-6">
        {job ? (
          <article className="mx-auto w-full max-w-3xl space-y-5 py-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="min-w-0 break-words text-xl font-semibold">{job.name}</h1>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  disabled={running}
                  onClick={() => void runJob(job)}
                >
                  {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  {intl.formatMessage({ id: "schedule.run", defaultMessage: "Run now" })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => nav.setScheduleEditor({ kind: "edit", id: job.id })}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {intl.formatMessage({ id: "common.edit", defaultMessage: "Edit" })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => void removeJob(job)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {intl.formatMessage({ id: "common.delete", defaultMessage: "Delete" })}
                </Button>
              </div>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2 text-sm [&>dt]:text-muted-foreground">
              <dt>{intl.formatMessage({ id: "schedule.status", defaultMessage: "Status" })}</dt>
              <dd className="flex items-center gap-2">
                <Switch
                  checked={job.enabled}
                  aria-label={intl.formatMessage({ id: "cronjob.editor.enabled", defaultMessage: "Enabled" })}
                  onCheckedChange={(value) => void setJobEnabled(job, value)}
                />
                {job.enabled
                  ? intl.formatMessage({ id: "schedule.active", defaultMessage: "Active" })
                  : intl.formatMessage({ id: "schedule.paused", defaultMessage: "Paused" })}
              </dd>
              <dt>{intl.formatMessage({ id: "schedule.frequency", defaultMessage: "Frequency" })}</dt>
              <dd>{describeSchedule(intl, job.schedule)}</dd>
              <dt>{intl.formatMessage({ id: "schedule.nextRun", defaultMessage: "Next run" })}</dt>
              <dd>{formatDateTime(intl, job.nextRunAt)}</dd>
              {project && (
                <>
                  <dt>{intl.formatMessage({ id: "cronjob.editor.workspace", defaultMessage: "Workspace" })}</dt>
                  <dd>
                    {project.name} / {project.workspaces.find((w) => w.id === workspaceId)?.name}
                  </dd>
                </>
              )}
              {job.taskType === "chat" && (
                <>
                  <dt>{intl.formatMessage({ id: "schedule.agent", defaultMessage: "Agent" })}</dt>
                  <dd>{providers.find((p) => p.id === job.providerId)?.label ?? job.providerId}</dd>
                </>
              )}
              {workflow && (
                <>
                  <dt>{intl.formatMessage({ id: "cronjob.editor.workflowLabel", defaultMessage: "Workflow" })}</dt>
                  <dd>
                    <button
                      type="button"
                      className="text-left underline-offset-2 hover:underline"
                      onClick={() => nav.selectWorkflow(workflow.id)}
                    >
                      {workflow.name}
                    </button>
                  </dd>
                </>
              )}
            </dl>
            {job.prompt && (
              <section>
                <h2 className="mb-2 text-sm font-semibold">
                  {intl.formatMessage({ id: "cronjob.editor.prompt", defaultMessage: "Prompt" })}
                </h2>
                <p className="whitespace-pre-wrap text-sm">{job.prompt}</p>
              </section>
            )}
            <section>
              <h2 className="mb-2 text-sm font-semibold">
                {intl.formatMessage({ id: "schedule.runs", defaultMessage: "Runs" })}
              </h2>
              {history.isPending && loading}
              {history.isError && (
                <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                  {intl.formatMessage({ id: "schedule.historyFailed", defaultMessage: "Could not load runs" })} · {history.error.message}
                </div>
              )}
              {history.isSuccess && history.data.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {intl.formatMessage({ id: "cronjob.history.empty", defaultMessage: "No executions yet" })}
                </p>
              )}
              {history.data?.map((run, index) => (
                <button
                  type="button"
                  key={run.chatId ?? index}
                  disabled={!run.chatId}
                  className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-sm enabled:hover:bg-row-hover"
                  onClick={() => run.chatId && onOpenChat(run.chatId, run.title, run.providerId)}
                >
                  <span>{run.title}</span>
                  <span className="text-muted-foreground">
                    {intl.formatMessage(
                      {
                        id: "schedule.runStatus",
                        defaultMessage: "{status, select, success {Succeeded} error {Failed} other {Unknown}}",
                      },
                      { status: run.status },
                    )}{" "}
                    · {formatDateTime(intl, run.timestamp)}
                  </span>
                </button>
              ))}
            </section>
          </article>
        ) : id !== null ? (
          <div className="m-auto">
            {jobs.isError ? (
              <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                {intl.formatMessage({ id: "schedule.loadFailed", defaultMessage: "Could not load schedule" })} · {jobs.error.message}
              </div>
            ) : loading}
          </div>
        ) : (
          <div className="@container m-auto w-full max-w-3xl py-10 text-center">
            <CalendarClock className="mx-auto mb-4 size-9 text-muted-foreground" />
            <h1 className="text-xl font-semibold">
              {intl.formatMessage({ id: "schedule.landing", defaultMessage: "Schedule a task" })}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {intl.formatMessage({
                id: "schedule.hint",
                defaultMessage: "Let an agent handle recurring work in your repository.",
              })}
            </p>
            <div className="mt-8 grid grid-cols-1 gap-3 @min-[40rem]:grid-cols-2">
              {suggestions.map(([key, Icon, prompt, time, days]) => (
                <button
                  type="button"
                  key={key}
                  className="flex items-center gap-3 rounded-xl border border-dashed border-border/50 p-4 text-left hover:bg-row-hover dark:border-border/60"
                  onClick={() =>
                    nav.setScheduleEditor({
                      kind: "new",
                      template: {
                        name: intl.formatMessage(titles[key]),
                        prompt,
                        schedule: { type: "daily", time, days: [...days] },
                      },
                    })
                  }
                >
                  <Icon className="size-5 shrink-0 text-muted-foreground" />
                  <span className="text-sm">
                    {intl.formatMessage(titles[key])}
                    <span className="block text-xs text-muted-foreground">{intl.formatMessage(descriptions[key])}</span>
                  </span>
                </button>
              ))}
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

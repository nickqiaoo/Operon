import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Loader2, Radar, SquareStack, StopCircle, Trash2 } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'

import { useTaskOutput } from '@/lib/agent-session-queries'
import { formatDuration } from '@/lib/format'
import type { BackgroundTaskSummary } from '@shared/background-tasks'
import * as agent from './agentControl'
import { INDENT, ROW, ROWS, RowStatus, Section, type RowState } from './session-panel-parts'
import type { OperonBackgroundTaskDTO } from './agentControl'
import { useChatRef } from '@/lib/chat-api-context'
import { IconButton } from '@/components/ui/icon-button'
import { type Resource, StateRow } from './section-state'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'

// ── Background tasks ─────────────────────────────────────────────────────────
export function TasksSection({
  chatId,
  providerId,
  res,
}: {
  chatId: number
  providerId: string | undefined
  res: Resource<{ tasks: OperonBackgroundTaskDTO[] }>
}) {
  const [expanded, setExpanded] = useState(true)
  const tasks = res.data?.tasks ?? []
  const running = tasks.filter((t) => t.status === 'running').length
  const failed = tasks.filter((t) => t.status === 'failed' || t.status === 'timed_out').length
  // Running work first, then most recently started.
  const sorted = [...tasks].sort(
    (a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt,
  )

  return (
    <Section
      icon={SquareStack}
      title={<FormattedMessage id="editor.session.tasks" defaultMessage="Background tasks" />}
      counts={{ total: tasks.length, active: running, problems: failed, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow
        res={res}
        empty={tasks.length === 0}
        emptyText={
          <FormattedMessage id="editor.session.tasksEmpty" defaultMessage="Nothing running in the background." />
        }
      />
      <div className={ROWS}>
        {sorted.map((t) => (
          <TaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} onChanged={res.reload} />
        ))}
      </div>
    </Section>
  )
}

/** Marks a monitor's row: the same radar the chat draws on the Monitor call and its events. */
function MonitorMark() {
  return <Radar className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
}

const TASK_KIND_LABEL: Record<OperonBackgroundTaskDTO['kind'], string> = {
  process: 'Bash',
  agent: 'Agent',
  question: 'Question',
  workflow: 'Workflow',
  code: 'RunCode',
  mcp: 'MCP tool',
}

const TASK_STATE: Record<OperonBackgroundTaskDTO['status'], RowState> = {
  running: 'running',
  completed: 'done',
  paused: 'paused',
  lost: 'stopped',
  failed: 'failed',
  timed_out: 'failed',
  killed: 'stopped',
}

function TaskRow({
  chatId,
  providerId,
  task,
  onChanged,
}: {
  chatId: number
  providerId: string | undefined
  task: OperonBackgroundTaskDTO
  onChanged: () => void
}) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const isRunning = task.status === 'running'
  // Read while the row is open, and re-read while the task runs: a monitor's or a
  // background command's log keeps growing, and an open row should keep up with it.
  const output = useTaskOutput(providerId, chatId, task.taskId, { enabled: open, live: isRunning })
  const monitor = task.monitor
  const kind = monitor ? 'Monitor' : TASK_KIND_LABEL[task.kind]
  const title = task.description || kind

  // A live tail reads from the bottom: keep it pinned there as lines arrive.
  const outputRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = outputRef.current
    if (el && isRunning) el.scrollTop = el.scrollHeight
  }, [output.data, isRunning])

  const { mutate: stop, isPending: busy } = useMutation({
    mutationFn: () => agent.tasksStop(chat, task.taskId),
    onSuccess: () => onChanged(),
    onError: (error) => toast.error(error.message),
  })

  return (
    <div className={ROW}>
      <div className="flex items-center gap-2">
        <RowStatus state={TASK_STATE[task.status]} />
        {monitor && <MonitorMark />}
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={title}
          className="min-w-0 flex-1 truncate text-left text-foreground/85 transition-colors hover:text-foreground"
        >
          {title}
        </button>
        {monitor && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            <FormattedMessage
              id="editor.session.monitorEvents"
              defaultMessage="monitor · {count, plural, one {# event} other {# events}}"
              values={{ count: monitor.eventsDelivered }}
            />
          </span>
        )}
        {isRunning && (
          <IconButton
            onClick={() => stop()}
            disabled={busy}
            label={intl.formatMessage({ id: 'editor.session.stopTask', defaultMessage: 'Stop task' })}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <StopCircle className="h-3 w-3" />}
          </IconButton>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-1.5 pb-1">
          {task.command && (
            <div className="truncate font-mono text-[11px] text-muted-foreground" title={task.command}>
              {task.command}
            </div>
          )}
          {monitor && monitor.eventsSuppressed > 0 && (
            <div className="text-[11px] text-status-warn">
              <FormattedMessage
                id="editor.session.monitorSuppressed"
                defaultMessage="{count, plural, one {# event} other {# events}} dropped — output rate too high"
                values={{ count: monitor.eventsSuppressed }}
              />
            </div>
          )}
          {output.isPending ? (
            <div className="text-[11px] text-muted-foreground">
              <FormattedMessage id="editor.session.loadingOutput" defaultMessage="Loading output…" />
            </div>
          ) : output.error ? (
            <div className="text-[11px] text-status-error">{output.error.message}</div>
          ) : output.data ? (
            <pre
              ref={outputRef}
              className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2 font-mono text-[11px] leading-relaxed"
            >
              {output.data}
            </pre>
          ) : (
            <div className="text-[11px] text-muted-foreground">
              <FormattedMessage id="editor.session.noOutput" defaultMessage="No output." />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Claude Code tasks ────────────────────────────────────────────────────────
// Claude Code's own task list — commands that ran for more than a few seconds,
// background shells, sub-agents — pushed on the chat status stream rather than
// polled. Running work on top; finished work below, folded under a count, the
// way Claude's app lists it.

/** Finished rows shown before "Show more". */
const FINISHED_PREVIEW = 5

const CLAUDE_TASK_STATE: Record<BackgroundTaskSummary['status'], RowState> = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
}

/** Claude Code's task kinds, in the panel's words. */
const CLAUDE_TASK_KIND: Record<string, string> = {
  local_bash: 'shell',
  local_agent: 'agent',
  local_workflow: 'workflow',
  monitor: 'monitor',
  mcp_task: 'MCP',
}

const byNewest = (a: BackgroundTaskSummary, b: BackgroundTaskSummary) =>
  (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)

export function ClaudeTasksSection({
  chatId,
  providerId,
  tasks,
}: {
  chatId: number
  providerId: string
  tasks: BackgroundTaskSummary[]
}) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [expanded, setExpanded] = useState(true)
  const [finishedOpen, setFinishedOpen] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const running = useMemo(() => tasks.filter((t) => t.status === 'running').sort(byNewest), [tasks])
  const finished = useMemo(() => tasks.filter((t) => t.status !== 'running').sort(byNewest), [tasks])
  const failed = finished.filter((t) => t.status === 'failed').length
  const shownFinished = showAll ? finished : finished.slice(0, FINISHED_PREVIEW)

  return (
    <Section
      icon={SquareStack}
      title={<FormattedMessage id="editor.session.tasks" defaultMessage="Background tasks" />}
      counts={{ total: tasks.length, active: running.length, problems: failed, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      {running.length > 0 && (
        <div className={ROWS}>
          {running.map((t) => (
            <ClaudeTaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} />
          ))}
        </div>
      )}
      {finished.length > 0 && (
        <>
          <div className={cn(INDENT, 'flex h-6 items-center gap-2', running.length > 0 && 'mt-1')}>
            <button
              onClick={() => setFinishedOpen((v) => !v)}
              aria-expanded={finishedOpen}
              className="relative flex min-w-0 flex-1 items-center text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {/* In the status-dot column, like the rows' dots, so the label starts
                  where their commands do. */}
              <ChevronRight
                className={cn('absolute -left-4 h-3 w-3 shrink-0 transition-transform', finishedOpen && 'rotate-90')}
              />
              <FormattedMessage
                id="editor.session.tasksFinished"
                defaultMessage="Finished {count}"
                values={{ count: finished.length }}
              />
            </button>
            <IconButton
              onClick={() => void agent.tasksClearFinished(chat)}
              label={intl.formatMessage({ id: 'editor.session.clearFinished', defaultMessage: 'Clear finished tasks' })}
            >
              <Trash2 className="h-3 w-3" />
            </IconButton>
          </div>
          {finishedOpen && (
            <div className={ROWS}>
              {shownFinished.map((t) => (
                <ClaudeTaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} />
              ))}
              {finished.length > shownFinished.length && (
                <button
                  onClick={() => setShowAll(true)}
                  className="py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <FormattedMessage id="editor.session.showMore" defaultMessage="Show more" />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Section>
  )
}

function ClaudeTaskRow({
  chatId,
  providerId,
  task,
}: {
  chatId: number
  providerId: string
  task: BackgroundTaskSummary
}) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [stopRequested, setStopRequested] = useState(false)
  const isRunning = task.status === 'running'
  // A monitor is a shell command too; its stdout is the event stream.
  const isMonitor = task.taskType === 'monitor'
  const isShell = task.taskType === 'local_bash' || isMonitor
  const output = useTaskOutput(providerId, chatId, task.taskId, { enabled: open && isShell, live: isRunning })
  // A monitor's command is a long watch loop; the row names it by what it watches for.
  const title = isMonitor ? task.description || task.command || '' : (task.command ?? task.description)
  const titleIsCommand = !!task.command && title === task.command
  const kind = CLAUDE_TASK_KIND[task.taskType] ?? task.taskType
  const elapsed = isRunning || task.endedAt == null ? undefined : formatDuration(task.endedAt - task.startedAt)
  const stopping = stopRequested && isRunning

  // A live tail reads from the bottom: keep it pinned there as lines arrive.
  const outputRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = outputRef.current
    if (el && isRunning) el.scrollTop = el.scrollHeight
  }, [output.data, isRunning])

  const stop = async () => {
    setStopRequested(true)
    try {
      await agent.tasksStop(chat, task.taskId)
    } catch {
      setStopRequested(false)
    }
  }

  return (
    <div className={ROW}>
      <div className="flex items-center gap-2">
        <RowStatus state={CLAUDE_TASK_STATE[task.status]} />
        {isMonitor && <MonitorMark />}
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={title}
          className={cn(
            'min-w-0 flex-1 truncate text-left text-foreground/85 transition-colors hover:text-foreground',
            titleIsCommand && 'font-mono text-xs',
          )}
        >
          {title}
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
          {/* A finished monitor keeps its kind: the duration alone reads like any command's. */}
          {isMonitor ? (elapsed ? `${kind} · ${elapsed}` : kind) : (elapsed ?? kind)}
        </span>
        {isRunning && (
          <IconButton
            onClick={stop}
            disabled={stopping}
            label={intl.formatMessage({ id: 'editor.session.stopTask', defaultMessage: 'Stop task' })}
          >
            {stopping ? <Loader2 className="h-3 w-3 animate-spin" /> : <StopCircle className="h-3 w-3" />}
          </IconButton>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-1.5 pb-1">
          {/* The row shows the command; the model's own words for it go here. A monitor's
              row shows those words, so its command goes here instead. */}
          {titleIsCommand && task.description && (
            <div className="text-xs text-muted-foreground">{task.description}</div>
          )}
          {!titleIsCommand && task.command && (
            <div className="truncate font-mono text-[11px] text-muted-foreground" title={task.command}>
              {task.command}
            </div>
          )}
          {isShell ? (
            output.isPending ? (
              <div className="text-[11px] text-muted-foreground">
                <FormattedMessage id="editor.session.loadingOutput" defaultMessage="Loading output…" />
              </div>
            ) : output.error ? (
              <div className="text-[11px] text-status-error">{output.error.message}</div>
            ) : output.data ? (
              <pre
                ref={outputRef}
                className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2 font-mono text-[11px] leading-relaxed"
              >
                {output.data}
              </pre>
            ) : (
              <div className="text-[11px] text-muted-foreground">
                {isRunning && isMonitor ? (
                  // Claude Code names a monitor's log only once the watch ends; until then its
                  // events are in the chat, one row each.
                  <FormattedMessage
                    id="editor.session.monitorOutputPending"
                    defaultMessage="Events show in the chat as they arrive."
                  />
                ) : isRunning && !task.backgrounded ? (
                  <FormattedMessage
                    id="editor.session.outputPending"
                    defaultMessage="Output shows when the command finishes."
                  />
                ) : (
                  <FormattedMessage id="editor.session.noOutput" defaultMessage="No output." />
                )}
              </div>
            )
          ) : (
            <div className="text-xs text-muted-foreground">
              {task.summary ?? (
                <FormattedMessage
                  id="editor.session.toolUses"
                  defaultMessage="{count, plural, one {# tool call} other {# tool calls}}"
                  values={{ count: task.toolUses ?? 0 }}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

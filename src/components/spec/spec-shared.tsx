import { fileCitationsToText } from '@/lib/file-citation'
import { useState } from 'react'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { AlertCircle, ChevronRight, Clock, ExternalLink, Loader2, Square } from 'lucide-react'
import { ProviderLabel } from '@/components/icons/ProviderLabel'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { invalidateSpec, useSpecView } from '@/lib/spec-queries'
import { cn } from '@/lib/utils'
import { AgentRow } from '@/components/editor/components/WorkflowRunDetail'
import { formatDuration } from '@/lib/format'
import type { SpecChatRef, SpecStage, SpecTicketBuild, SpecTicketState, SpecView } from '@shared/spec'
import type { TaskListItem } from '@/types/task'
import { isTaskRunning, RunningBars } from '@/components/task/TaskExecutionIndicator'

/** Every mounted view of a spec shares one query; an action on one (chat card, task page) refreshes the others. */
export function notifySpecChanged(taskId: number): void {
  void invalidateSpec(taskId)
}

export { useSpecView }

export function stageLabel(intl: IntlShape, stage: SpecStage): string {
  switch (stage) {
    case 'grounding':
      return intl.formatMessage({ id: 'spec.stage.grounding', defaultMessage: 'Mapping the code' })
    case 'designing':
      return intl.formatMessage({ id: 'spec.stage.designing', defaultMessage: 'Designing' })
    case 'awaiting_answers':
      return intl.formatMessage({ id: 'spec.stage.awaitingAnswers', defaultMessage: 'Needs your answers' })
    case 'awaiting_design':
      return intl.formatMessage({ id: 'spec.stage.awaitingDesign', defaultMessage: 'Awaiting approval' })
    case 'building':
      return intl.formatMessage({ id: 'spec.stage.building', defaultMessage: 'Building' })
    case 'reviewing':
      return intl.formatMessage({ id: 'spec.stage.reviewing', defaultMessage: 'Reviewing the change' })
    case 'awaiting_signoff':
      return intl.formatMessage({ id: 'spec.stage.awaitingSignoff', defaultMessage: 'Awaiting sign-off' })
    case 'integrating':
      return intl.formatMessage({ id: 'spec.stage.integrating', defaultMessage: 'Resolving a merge conflict' })
    case 'done':
      return intl.formatMessage({ id: 'spec.stage.done', defaultMessage: 'Done' })
    case 'stopped':
      return intl.formatMessage({ id: 'spec.stage.stopped', defaultMessage: 'Stopped' })
    case 'failed':
      return intl.formatMessage({ id: 'spec.stage.failed', defaultMessage: 'Failed' })
  }
}

const STAGE_TONE: Record<SpecStage, string> = {
  grounding: 'bg-status-info/10 text-status-info',
  designing: 'bg-status-info/10 text-status-info',
  awaiting_answers: 'bg-status-warn/10 text-status-warn',
  awaiting_design: 'bg-status-warn/10 text-status-warn',
  building: 'bg-status-info/10 text-status-info',
  reviewing: 'bg-status-info/10 text-status-info',
  awaiting_signoff: 'bg-status-warn/10 text-status-warn',
  integrating: 'bg-status-info/10 text-status-info',
  done: 'bg-status-ok/10 text-status-ok',
  stopped: 'bg-muted text-muted-foreground',
  failed: 'bg-status-error/10 text-status-error',
}

export function SpecStageBadge({ stage, running }: { stage: SpecStage; running?: boolean }) {
  const intl = useIntl()
  const busy = !!running
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide',
        STAGE_TONE[stage],
      )}
    >
      {busy && <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />}
      {stageLabel(intl, stage)}
    </span>
  )
}

/** Who plays which part, in one line: "claude-code, codex · judge grok". */
export function SpecSeatsLine({ spec }: { spec: SpecView }) {
  const { config } = spec.run
  return (
    <span className="text-xs text-foreground/75">
      <FormattedMessage
        id="spec.seats"
        defaultMessage="Candidates {candidates} · judge {judge} · lead {lead}"
        values={{
          candidates: <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 align-middle">{config.candidates.map((c, i) => <ProviderLabel key={i} id={c.providerId} />)}</span>,
          judge: <ProviderLabel id={config.judge.providerId} />,
          lead: <ProviderLabel id={config.lead.providerId} />,
        }}
      />
    </span>
  )
}

/**
 * Every agent the spec has run, behind one line that says what it cost so far
 * (calls and wall-clock time) and, while closed, who is working right now. Each
 * row opens to that agent's recorded output — the same row as the Workflow panel.
 */
export function SpecAgentList({ spec, onOpenChat }: { spec: SpecView; onOpenChat?: (chat: SpecChatRef) => void }) {
  const [open, setOpen] = useState(false)
  if (spec.agents.length === 0) return null
  const working = spec.agents.filter((a) => a.state === 'running')
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex max-w-full items-center gap-2 rounded-md py-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-transform', open && 'rotate-90')} />
        <span className="shrink-0 font-medium tabular-nums">
          <FormattedMessage
            id="spec.agents.calls"
            defaultMessage="{count, plural, one {# agent call} other {# agent calls}}"
            values={{ count: spec.agents.length }}
          />
        </span>
        <span aria-hidden className="h-3 w-px shrink-0 bg-border/60" />
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground/70">
          <Clock className="h-3 w-3" aria-hidden />
          {formatDuration(spec.elapsedMs)}
        </span>
        {working.length > 0 && (
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-status-info">
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
            <span className="truncate">{working.map((a) => fileCitationsToText(a.label)).join(', ')}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="scroll-fade-y max-h-[60vh] space-y-2 overflow-y-auto">
          {spec.agents.map((agent, i) => (
            <div key={`${agent.runId}:${agent.index}`} className="space-y-1.5">
              {agent.phase && agent.phase !== spec.agents[i - 1]?.phase && (
                <div className={cn("heading-section px-1 pb-0.5", i > 0 && "pt-3")}>{agent.phase}</div>
              )}
              <AgentRow
                runId={agent.runId}
                agent={{ ...agent, chatIds: agent.chats?.map((c) => c.chatId) }}
                referenceRootPath={agent.chats?.at(-1)?.cwd ?? null}
                onOpenChat={
                  onOpenChat
                    ? (chatId) => {
                        const chat = agent.chats?.find((c) => c.chatId === chatId)
                        if (chat) onOpenChat(chat)
                      }
                    : undefined
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Stop a running spec, as a compact header control: the chat card keeps it
 * beside its other buttons instead of spending a row on it below the card.
 */
export function SpecStopButton({ spec, className }: { spec: SpecView; className?: string }) {
  const intl = useIntl()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = intl.formatMessage({ id: 'spec.action.stop', defaultMessage: 'Stop' })
  const stop = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.specStop(spec.taskId)
      notifySpecChanged(spec.taskId)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className={cn(
        'h-7 w-7 p-0 text-muted-foreground hover:bg-status-error/10 hover:text-status-error',
        error && 'text-status-error',
        className,
      )}
      disabled={busy}
      onClick={() => void stop()}
      aria-label={label}
      // The failure has nowhere else to go on a button this small.
      title={error ?? label}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5" />}
    </Button>
  )
}

/** Markdown look for design documents — the same reading rhythm as the rest of the task page. */
export const SPEC_MARKDOWN_CLASS = cn(
  'text-[13px] text-foreground',
  'prose-headings:font-semibold prose-headings:tracking-normal prose-h1:mb-3 prose-h1:text-lg',
  'prose-h2:mt-6 prose-h2:mb-2 prose-h2:border-t prose-h2:border-border/40 prose-h2:pt-5 prose-h2:text-xs',
  'prose-h2:uppercase prose-h2:tracking-[0.08em] prose-h2:text-foreground',
  '[&>:first-child]:mt-0 [&>h2:first-child]:border-t-0 [&>h2:first-child]:pt-0',
  'prose-h3:mt-4 prose-h3:mb-1.5 prose-h3:text-sm prose-h4:mt-4 prose-h4:mb-1.5 prose-h4:text-sm',
  'prose-p:my-1 prose-p:leading-6 prose-li:my-1 prose-li:leading-6 prose-ul:my-2 prose-ol:my-2',
  'prose-strong:text-foreground',
)

const TICKET_TONE: Record<SpecTicketState, string> = {
  waiting: 'text-muted-foreground',
  building: 'text-status-info',
  reviewing: 'text-status-info',
  merged: 'text-status-ok',
  blocked: 'text-status-error',
}

function ticketStateLabel(intl: IntlShape, state: SpecTicketState): string {
  switch (state) {
    case 'waiting':
      return intl.formatMessage({ id: 'spec.ticketState.waiting', defaultMessage: 'Waiting' })
    case 'building':
      return intl.formatMessage({ id: 'spec.ticketState.building', defaultMessage: 'Building' })
    case 'reviewing':
      return intl.formatMessage({ id: 'spec.ticketState.reviewing', defaultMessage: 'In review' })
    case 'merged':
      return intl.formatMessage({ id: 'spec.ticketState.merged', defaultMessage: 'Merged' })
    case 'blocked':
      return intl.formatMessage({ id: 'spec.ticketState.blocked', defaultMessage: 'Blocked' })
  }
}

/**
 * Where one ticket stands in the build: state, who builds and reviews it, rework
 * so far, and why it was stuck.
 */
export function TicketBuildLine({
  build,
  onOpenSession,
}: {
  build: SpecTicketBuild
  onOpenSession?: () => void
}) {
  const intl = useIntl()
  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className={cn('font-medium', TICKET_TONE[build.state])}>{ticketStateLabel(intl, build.state)}</span>
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground">
          <ProviderLabel id={build.implementer}>{build.implementerModelId ? `${build.implementer} · ${build.implementerModelId}` : build.implementer}</ProviderLabel>
          <span>→</span>
          <ProviderLabel id={build.reviewer} />
        </span>
        {build.rounds > 0 && (
          <span className="text-muted-foreground">
            <FormattedMessage
              id="spec.ticket.rounds"
              defaultMessage="{count, plural, one {# review round sent back} other {# review rounds sent back}}"
              values={{ count: build.rounds }}
            />
          </span>
        )}
        {onOpenSession && build.state !== 'waiting' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-1.5 text-xs" onClick={onOpenSession}>
              <ExternalLink className="h-3.5 w-3.5" />
              <FormattedMessage id="spec.ticket.openSession" defaultMessage="Open its session" />
            </Button>
          </div>
        )}
      </div>
      {build.state === 'blocked' && build.blockedReason && (
        <div className="flex items-start gap-1.5 text-xs text-status-error">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{build.blockedReason}</span>
        </div>
      )}
    </div>
  )
}

/** The coordinator's identity and live status in the Spec header. */
export function SpecCoordinatorLine({ spec }: { spec: SpecView }) {
  const coordinator = spec.coordinator
  if (!coordinator) return null
  const active = coordinator.status === 'active'
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground/75">
      <span>
        <FormattedMessage
          id="spec.coordinator.line"
          defaultMessage="Coordinated by {provider}"
          values={{ provider: <ProviderLabel id={coordinator.providerId}>{coordinator.modelId ? `${coordinator.providerId} · ${coordinator.modelId}` : coordinator.providerId}</ProviderLabel> }}
        />
      </span>
      {active && (
        <span className="inline-flex items-center gap-1 text-status-info">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-status-info" />
          <FormattedMessage id="spec.coordinator.working" defaultMessage="working" />
        </span>
      )}

    </div>
  )
}

/** One line for the chat card while tickets are built: how many are in, how many need someone. */
export function SpecBuildSummary({ spec }: { spec: SpecView }) {
  const build = spec.run.build
  if (build.length === 0) return null
  const merged = build.filter((b) => b.state === 'merged').length
  const blocked = build.filter((b) => b.state === 'blocked').length
  return (
    <div className="text-xs text-foreground/75">
      <FormattedMessage
        id="spec.build.summary"
        defaultMessage="{merged} of {total} tickets merged"
        values={{ merged, total: build.length }}
      />
      {blocked > 0 && (
        <span className="text-status-error">
          {' · '}
          <FormattedMessage
            id="spec.build.blocked"
            defaultMessage="{count, plural, one {# blocked} other {# blocked}}"
            values={{ count: blocked }}
          />
        </span>
      )}
    </div>
  )
}

/**
 * The spec's place on its board card: the stage (with merged/total while
 * building), or "Blocked" when something waits on a person. A ticket shows only
 * "Blocked" — its column already says the rest.
 */
type SpecCardTask = Pick<TaskListItem, 'specStage' | 'specProgress' | 'ticketState' | 'status' | 'archivedAt' | 'executionStatus'>

function specCardBlocked(task: SpecCardTask): boolean {
  return task.ticketState === 'blocked' || (task.specProgress?.blocked ?? 0) > 0
}

/**
 * Whether `SpecCardBadge` shows anything. When it does, the card leaves out the
 * running chip: the badge carries the live state, and the chip only repeated it
 * (and named one agent while the arena ran two).
 */
export function specCardBadgeShown(task: SpecCardTask): boolean {
  if (specCardBlocked(task)) return true
  // A finished spec says nothing its task status doesn't already say.
  if (task.specStage == null || task.specStage === 'done') return false
  // Approved before the build stage existed: nothing is being built by it.
  return !(task.specStage === 'building' && !task.specProgress)
}

export function SpecCardBadge({ task, className, bare = false }: {
  task: SpecCardTask
  className?: string
  /**
   * Bare coloured text in a board card's top row, like the Running mark
   * (`TaskExecutionIndicator`) that it stands in for. Off: a small tinted chip (list rows).
   */
  bare?: boolean
}) {
  const intl = useIntl()
  const shape = bare
    ? 'inline-flex min-w-0 items-center gap-1 bg-transparent text-[11px]'
    : 'inline-flex items-center gap-1 whitespace-nowrap rounded px-1 text-[10px] font-medium'
  if (specCardBlocked(task)) {
    return (
      <span className={cn('bg-status-error/10 text-status-error', shape, className)}>
        <AlertCircle className={bare ? 'h-3 w-3 shrink-0' : 'h-2.5 w-2.5'} aria-hidden />
        <FormattedMessage id="spec.card.blocked" defaultMessage="Blocked" />
      </span>
    )
  }
  if (!specCardBadgeShown(task) || task.specStage == null) return null
  const progress =
    task.specStage === 'building' && task.specProgress ? ` ${task.specProgress.merged}/${task.specProgress.total}` : ''
  return (
    <span className={cn(STAGE_TONE[task.specStage], shape, 'tabular-nums', className)}>
      {isTaskRunning(task) && <RunningBars small />}
      {bare && !isTaskRunning(task) && task.specStage === 'failed' && <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />}
      <span className={bare ? 'truncate' : undefined} title={bare ? stageLabel(intl, task.specStage) + progress : undefined}>{stageLabel(intl, task.specStage)}{progress}</span>
    </span>
  )
}

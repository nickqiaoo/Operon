import { FormattedMessage } from 'react-intl'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import { ProviderLabel } from '@/components/icons/ProviderLabel'
import { cn } from '@/lib/utils'
import type { TaskListItem } from '@/types/task'
import type { Agent } from '@/types/channel'

export function isTaskRunning(task: Pick<TaskListItem, 'status' | 'archivedAt' | 'executionStatus'>): boolean {
  return task.executionStatus === 'active' && task.archivedAt == null && task.status !== 'done' && task.status !== 'cancelled'
}

/** The pulsing bars that mean "an agent is working on this right now". `small` fits a 10px badge. */
export function RunningBars({ small = false }: { small?: boolean }) {
  return (
    <span className={cn('flex shrink-0 items-center gap-0.5', small ? 'h-2.5' : 'h-3')} aria-hidden>
      {(small ? [6, 9, 5] : [8, 12, 6]).map((height, i) => (
        <span
          key={i}
          className="w-0.5 rounded-full bg-current motion-safe:animate-pulse"
          style={{ height, animationDelay: `${i * 180}ms`, animationDuration: '1s' }}
        />
      ))}
    </span>
  )
}

/**
 * Driven by the task's binding, never another task using the same agent.
 * A spec task shows its running state on its stage badge instead (`SpecCardBadge`).
 */
export function TaskExecutionIndicator({ task, className }: { task: TaskListItem; className?: string }) {
  if (!isTaskRunning(task)) return null
  const agent = task.executionAgent
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-2 rounded-md bg-status-info/8 px-2 py-1 text-[11px] text-status-info', className)}>
      <RunningBars />
      {agent && <ProviderLabel id={agent.provider} size={12} />}
      <span className="shrink-0"><FormattedMessage id="task.execution.running" defaultMessage="Running" /></span>
    </span>
  )
}

/** Includes hidden Spec agents; the dot describes this task's own execution. */
export function TaskAssigneeAvatar({
  task,
  agents,
  showRunning = true,
}: {
  task: TaskListItem
  agents: Agent[]
  /** Off where the run is already spelled out beside it (the detail view's status line). */
  showRunning?: boolean
}) {
  const bot = agents.find(a => a.id === task.assignedAgentId)
  const agent = bot ?? (task.assignedAgent?.id === task.assignedAgentId ? task.assignedAgent : null)
  if (!agent) return <span className="size-5 shrink-0 rounded-full border border-dashed border-muted-foreground/40" title="Unassigned" />
  const running = showRunning && isTaskRunning(task) && task.executionAgent?.id === agent.id
  return (
    <span className="relative inline-flex shrink-0" title={agent.name}>
      <AgentAvatar agent={bot} provider={agent.provider} size="sm" />
      {running && <span className="absolute -bottom-0.5 -right-0.5 size-2 rounded-full bg-status-info ring-2 ring-background motion-safe:animate-pulse" />}
    </span>
  )
}

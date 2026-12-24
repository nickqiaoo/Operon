import { TaskAssigneeAvatar, TaskExecutionIndicator } from './TaskExecutionIndicator'
import { ListTodo, Archive } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { PriorityIcon, LabelChip, PullRequestBadge, TaskRef, type TaskGroup } from './task-meta'
import { SpecCardBadge, specCardBadgeShown } from '@/components/spec/spec-shared'
import { boardTaskKey, type BoardTask } from '@/lib/machine-task-queries'
import { formatRelativeTime } from '@/lib/format'

interface TaskListViewProps {
  tasks: BoardTask[]
  groups: TaskGroup[]
  groupKeyOf: (task: BoardTask) => string
  onOpen: (task: BoardTask) => void
  /** Clear a header floating over the list (the phone's native bar); the rows scroll under it. */
  topOffset?: string
  /** Likewise the phone's floating tab bar, at the bottom. */
  bottomOffset?: string
}

export function TaskListView({ tasks, groups, groupKeyOf, onOpen, topOffset, bottomOffset }: TaskListViewProps) {
  if (tasks.length === 0) return <div className="h-full" style={{ paddingTop: topOffset }}><EmptyTasks /></div>

  return (
    // The viewport's inner wrapper is `display: table`, which grows to the longest title and
    // defeats the rows' truncate (the date and assignee went off-screen); block keeps it to the width.
    <ScrollArea className="h-full" viewportClassName="[&>div]:!block">
      <div
        className="py-2"
        style={{
          paddingTop: topOffset ? `calc(${topOffset} + 0.5rem)` : undefined,
          paddingBottom: bottomOffset ? `calc(${bottomOffset} + 0.5rem)` : undefined,
        }}
      >
        {groups.map((group) => {
          const inGroup = tasks.filter((t) => groupKeyOf(t) === group.key)
          if (inGroup.length === 0) return null
          return (
            <div key={group.key} className="mb-1">
              <div className="flex items-center gap-2 px-4 md:px-5 py-1.5 text-xs">
                {group.accent}
                <span className="font-semibold text-foreground/80">{group.label}</span>
                <span className="text-muted-foreground/50 tabular-nums">{inGroup.length}</span>
              </div>
              <div>
                {inGroup.map((task) => (
                  <TaskRow
                    key={boardTaskKey(task)}
                    task={task}
                    onClick={() => onOpen(task)}
                  />
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </ScrollArea>
  )
}

function TaskRow({
  task,
  onClick,
}: {
  task: BoardTask
  onClick: () => void
}) {
  const intl = useIntl()
  const archived = task.archivedAt != null
  return (
    <button
      onClick={onClick}
      disabled={!task.source.online}
      className={cn(
        'w-full flex items-center gap-2 px-4 md:gap-3 md:px-5 py-2 text-left border-b border-border/40 hover:bg-row-hover transition-colors',
        'phone:min-h-mobile-row phone:flex-wrap phone:content-center phone:gap-x-1.5 phone:gap-y-1',
        (archived || !task.source.online) && 'opacity-55',
      )}
    >
      <PriorityIcon priority={task.priority} />
      <TaskRef source={task.source} projectId={task.projectId} number={task.number} className="text-xs text-muted-foreground/50 min-w-12 max-w-48 shrink-0 phone:flex-1 phone:max-w-none phone:text-muted-foreground" />
      {archived && <Archive className="w-3 h-3 text-muted-foreground/50 shrink-0" />}
      <span className={cn('min-w-0 flex-1 truncate text-sm text-foreground/90 phone:order-first phone:basis-full phone:text-[15px] phone:font-medium', task.titlePending && 'shimmer motion-reduce:shimmer-none')}>{task.title}</span>
      {task.source.online && !specCardBadgeShown(task) && <TaskExecutionIndicator task={task} className="shrink-0 whitespace-nowrap phone:gap-1 phone:py-0.5" />}
      <div className="contents shrink-0 items-center justify-end gap-1.5 overflow-hidden whitespace-nowrap md:flex md:w-60">
        {task.pullRequest && <PullRequestBadge pr={task.pullRequest} />}
        <SpecCardBadge task={task} className={cn('shrink-0', task.specStage === 'failed' && 'hidden md:inline-flex')} />
        <span className="hidden md:contents">
          {task.labels.slice(0, 3).map((l) => (
            <LabelChip key={l.id} label={l} />
          ))}
        </span>
      </div>
      <span className="w-10 shrink-0 truncate text-right text-[11px] tabular-nums text-muted-foreground/40 md:w-12 phone:w-auto phone:text-xs phone:text-muted-foreground">
        {formatRelativeTime(intl, task.updatedAt, { compact: true })}
      </span>
      <span className="flex w-6 shrink-0 items-center justify-center">
        <TaskAssigneeAvatar task={task} agents={task.source.agents} showRunning={task.source.online} />
      </span>
    </button>
  )
}

function EmptyTasks() {
  return (
    <div className="flex flex-col items-center justify-center h-full text-muted-foreground/50 gap-2">
      <ListTodo className="w-8 h-8 opacity-40" />
      <p className="text-sm"><FormattedMessage id="task.list.empty.title" defaultMessage="No tasks yet" /></p>
      <p className="text-xs"><FormattedMessage id="task.list.empty.hint" defaultMessage='Click "New Task" to create one' /></p>
    </div>
  )
}

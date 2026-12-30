import { TaskAssigneeAvatar, TaskExecutionIndicator } from './TaskExecutionIndicator'
import { useState } from 'react'
import { useStore } from 'zustand'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
} from '@dnd-kit/core'
import { Archive, Ban, CornerDownRight } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { PriorityIcon, LabelChip, PullRequestBadge, TaskRef, type TaskGroup } from './task-meta'
import { SpecCardBadge, specCardBadgeShown } from '@/components/spec/spec-shared'
import type { TaskListItem } from '@/types/task'
import { boardTaskKey, type BoardTask } from '@/lib/machine-task-queries'

interface TaskBoardViewProps {
  tasks: BoardTask[]
  groups: TaskGroup[]
  groupKeyOf: (task: BoardTask) => string
  onOpen: (task: BoardTask) => void
  /** Card dropped onto a different group's column (status: dispatch/move; team: reassign). */
  onDrop: (task: BoardTask, groupKey: string) => void
}

export function TaskBoardView({ tasks, groups, groupKeyOf, onOpen, onDrop }: TaskBoardViewProps) {
  const [activeId, setActiveId] = useState<string | null>(null)
  // Touch drags only after a press-and-hold: a plain swipe has to scroll the columns
  // (and the cards), which a pointer sensor would grab as a drag after 5px.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )
  const activeTask = activeId != null ? (tasks.find((t) => boardTaskKey(t) === activeId) ?? null) : null

  const handleDragEnd = (e: DragEndEvent) => {
    setActiveId(null)
    const id = String(e.active.id)
    const overKey = e.over?.id != null ? String(e.over.id) : undefined
    if (!overKey) return
    const task = tasks.find((t) => boardTaskKey(t) === id)
    if (!task || groupKeyOf(task) === overKey) return
    onDrop(task, overKey)
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(e: DragStartEvent) => setActiveId(String(e.active.id))}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
      {/* Phone: a column nearly fills the screen and a swipe settles on the next one. */}
      <div className="h-full flex gap-3 overflow-x-auto py-4 pr-4 pl-[var(--rail-page-gutter,1rem)] bg-background snap-x snap-mandatory scroll-px-4 md:snap-none">
        {groups.map((group) => (
          <Column
            key={group.key}
            group={group}
            tasks={tasks.filter((t) => groupKeyOf(t) === group.key)}
            onOpen={onOpen}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{activeTask ? <CardBody task={activeTask} dragging /> : null}</DragOverlay>
    </DndContext>
  )
}

interface ColumnProps {
  group: TaskGroup
  tasks: BoardTask[]
  onOpen: (task: BoardTask) => void
}

function Column({ group, tasks, onOpen }: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: group.key })
  return (
    <div
      data-testid={`board-column-${group.key}`}
      className="flex flex-col w-[85vw] md:w-72 snap-start shrink-0 rounded-xl border border-border/50 bg-muted/20 p-2 dark:border-border/35 dark:bg-muted/15"
    >
      <div className="flex items-center gap-2 px-1.5 pb-2 text-xs">
        {group.accent}
        <span className="font-semibold text-foreground/80">{group.label}</span>
        <span className="text-muted-foreground tabular-nums">{tasks.length}</span>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          'flex-1 min-h-[120px] rounded-lg border border-transparent space-y-2 overflow-y-auto transition-colors',
          isOver && 'border-border/50 bg-muted/30',
        )}
      >
        {tasks.length === 0 ? (
          <p className="flex h-20 items-center justify-center text-xs text-muted-foreground">
            <FormattedMessage id="task.board.emptyColumn" defaultMessage="No tasks" />
          </p>
        ) : (
          tasks.map((task) => <DraggableCard key={boardTaskKey(task)} task={task} onOpen={onOpen} />)
        )}
      </div>
    </div>
  )
}

interface DraggableCardProps {
  task: BoardTask
  onOpen: (task: BoardTask) => void
}

function DraggableCard({ task, onOpen }: DraggableCardProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: boardTaskKey(task),
    disabled: !task.source.online,
  })
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={() => onOpen(task)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && task.source.online) onOpen(task)
      }}
      // The press-and-hold that starts a touch drag must not select text or open the callout.
      className={cn(
        'touch-manipulation select-none [-webkit-touch-callout:none]',
        task.source.online ? 'cursor-grab active:cursor-grabbing' : 'cursor-default opacity-60',
        isDragging && 'opacity-30',
      )}
    >
      <CardBody task={task} />
    </div>
  )
}

interface CardBodyProps {
  task: BoardTask
  dragging?: boolean
}

function CardBody({ task, dragging }: CardBodyProps) {
  const intl = useIntl()
  const archived = task.archivedAt != null
  const tasks = useStore(task.source.store, (s) => s.tasks)
  const parent = task.parentTaskId != null ? tasks.find((t) => t.id === task.parentTaskId) : undefined
  const openBlockers = (task.blockedBy ?? [])
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is TaskListItem => t != null && t.status !== 'done' && t.status !== 'cancelled')
  // Spelled out for the title tooltip and screen readers; the card shows only the numbers.
  const subtaskOf =
    parent &&
    intl.formatMessage(
      { id: 'task.card.subtaskOf', defaultMessage: 'Sub-task of #{number}' },
      { number: parent.number },
    )
  const blockedBy = intl.formatMessage(
    { id: 'task.card.blockedBy', defaultMessage: 'Blocked by {tasks}' },
    { tasks: openBlockers.map((b) => `#${b.number}`).join(', ') },
  )
  return (
    <div
      className={cn(
        'rounded-lg border border-border/60 bg-popover/95 p-2.5 space-y-1.5 shadow-card transition-[border-color,background-color,box-shadow] dark:border-border/35 dark:bg-popover/80',
        !dragging && 'hover:border-border hover:bg-popover dark:hover:border-border/50',
        dragging && 'shadow-float rotate-2 cursor-grabbing',
        archived && 'opacity-55',
      )}
    >
      {/* One fixed-height row for everything but the title, so a state never makes its card taller than the rest. */}
      <div className="flex h-6 items-center gap-2">
        <PriorityIcon priority={task.priority} />
        <TaskRef
          source={task.source}
          projectId={task.projectId}
          number={task.number}
          className="text-[11px] text-muted-foreground"
        />
        {parent && (
          <span
            className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums"
            title={subtaskOf}
          >
            <CornerDownRight className="w-3 h-3" aria-hidden />
            <span aria-hidden>#{parent.number}</span>
            <span className="sr-only">{subtaskOf}</span>
          </span>
        )}
        {openBlockers.length > 0 && (
          <span
            className="inline-flex items-center gap-0.5 text-[11px] text-status-warn tabular-nums"
            title={blockedBy}
          >
            <Ban className="w-3 h-3" aria-hidden />
            <span aria-hidden>{openBlockers.map((b) => `#${b.number}`).join(' ')}</span>
            <span className="sr-only">{blockedBy}</span>
          </span>
        )}
        {task.pullRequest && <PullRequestBadge pr={task.pullRequest} />}
        {archived && <Archive className="w-3 h-3 text-muted-foreground/70" />}
        <span className="ml-auto flex max-w-[55%] shrink-0 items-center gap-1.5">
          {/* A Spec task's stage takes the place of Running. */}
          {specCardBadgeShown(task) ? (
            <SpecCardBadge task={task} bare />
          ) : (
            task.source.online && <TaskExecutionIndicator task={task} bare />
          )}
          <TaskAssigneeAvatar task={task} agents={task.source.agents} showRunning={false} />
        </span>
      </div>
      {/* anywhere: a path or file name in the title has no spaces to break at, and would run out of the card. */}
      <div
        className={cn(
          'text-sm text-foreground/90 leading-snug line-clamp-3 [overflow-wrap:anywhere]',
          task.titlePending && 'shimmer motion-reduce:shimmer-none',
        )}
      >
        {task.title}
      </div>
      {task.labels.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {task.labels.slice(0, 2).map((l) => (
            <LabelChip key={l.id} label={l} />
          ))}
        </div>
      )}
    </div>
  )
}

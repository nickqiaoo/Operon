import { useMemo, useState } from 'react'
import { Tag, Check, Ban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIntl, FormattedMessage } from 'react-intl'
import { useScopedTaskStore as useTaskStore } from '@/stores/task-store'
import { StatusIcon, LabelChip } from './task-meta'
import type { TaskDetail, TaskListItem } from '@/types/task'
import { cn } from '@/lib/utils'
import { toastTaskError } from './task-error-toast'

/** One property under a phone's task title; it opens the sheet where every property is edited. */
export function PropertyPill({
  label,
  value,
  icon,
  disabled,
  onOpen,
}: {
  label: string
  value: string
  icon: React.ReactNode
  disabled?: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`${label}: ${value}`}
      disabled={disabled}
      onClick={onOpen}
      className="flex h-9 min-w-0 max-w-full items-center gap-2 rounded-full border border-border/50 px-3 text-sm text-foreground/85 active:bg-row-hover dark:border-border/35"
    >
      {icon}
      <span className="min-w-0 truncate">{value}</span>
    </button>
  )
}

/**
 * Every value in the properties column has this one shape: a full-width 32px
 * row whose text lines up with its label. Hover brightens the text and icons
 * instead of filling a box — any fill has a width, and with short values it
 * either leaves an empty slab beside the word (full width) or makes the rows
 * ragged (content width). Keyboard focus still gets the fill.
 */
export const FIELD =
  'group flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm text-foreground/85 transition-colors'

export const FIELD_BUTTON =
  `${FIELD} cursor-pointer outline-none hover:text-foreground focus-visible:bg-row-hover ` +
  '[&_.text-muted-foreground]:transition-colors hover:[&_.text-muted-foreground]:text-foreground'

/** A ghost Select trigger in that shape, its chevron only on hover. */
export const FIELD_TRIGGER =
  `${FIELD_BUTTON} justify-start py-0 hover:bg-transparent data-[state=open]:bg-transparent disabled:opacity-100 ` +
  '[&>svg:last-child]:ml-auto [&>svg:last-child]:opacity-0 [&>svg:last-child]:transition-opacity hover:[&>svg:last-child]:opacity-50 ' +
  'focus-visible:[&>svg:last-child]:opacity-50 data-[state=open]:[&>svg:last-child]:opacity-50'

/** The actions under the properties: the same rows, quieter until hovered. */
export const ACTION_BUTTON = `${FIELD_BUTTON} text-muted-foreground`

/** What the assignee's session in the task worktree is doing, under the picker. */
const EXECUTION_STATUS_MESSAGES = {
  active: { id: 'task.detail.session.active', defaultMessage: 'Working' },
  waiting: { id: 'task.detail.session.waiting', defaultMessage: 'Waiting for you' },
  idle: { id: 'task.detail.session.idle', defaultMessage: 'Session idle' },
  offline: { id: 'task.detail.session.offline', defaultMessage: 'Session offline' },
  completed: { id: 'task.detail.session.completed', defaultMessage: 'Session finished' },
} as const

export function ExecutionStatusLine({
  status,
  className,
}: {
  status: keyof typeof EXECUTION_STATUS_MESSAGES
  className?: string
}) {
  const intl = useIntl()
  return (
    <span className={cn('flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
      <span
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          status === 'active' && 'bg-status-info animate-pulse',
          status === 'waiting' && 'bg-status-warn',
          status === 'idle' && 'bg-accent-green',
          status === 'offline' && 'bg-muted-foreground/40',
        )}
      />
      {intl.formatMessage(EXECUTION_STATUS_MESSAGES[status])}
    </span>
  )
}

/** The siblings a sub-task still waits for, in the parent's list. Nothing once they are done. */
export function WaitingOn({ task, siblings }: { task: TaskListItem; siblings: TaskListItem[] }) {
  const intl = useIntl()
  if (task.status === 'done' || task.status === 'cancelled') return null
  const open = (task.blockedBy ?? [])
    .map((id) => siblings.find((s) => s.id === id))
    .filter((s): s is TaskListItem => s != null && s.status !== 'done' && s.status !== 'cancelled')
  if (open.length === 0) return null
  const label = intl.formatMessage(
    { id: 'task.card.blockedBy', defaultMessage: 'Blocked by {tasks}' },
    { tasks: open.map((b) => `#${b.number}`).join(', ') },
  )
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-status-warn tabular-nums" title={label}>
      <Ban className="w-3 h-3" aria-hidden />
      <span aria-hidden>{open.map((b) => `#${b.number}`).join(' ')}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

/** Where this task sits: the task it belongs to and the ones it waits for. */
export function RelationRows({ detail }: { detail: TaskDetail }) {
  const intl = useIntl()
  const tasks = useTaskStore((s) => s.tasks)
  const openDetail = useTaskStore((s) => s.openDetail)
  const parent = detail.parentTaskId != null ? tasks.find((t) => t.id === detail.parentTaskId) : undefined
  const blockers = (detail.blockedBy ?? [])
    .map((id) => tasks.find((t) => t.id === id))
    .filter((t): t is TaskListItem => t != null)
  const blocking = tasks.filter((t) => t.blockedBy?.includes(detail.id))
  const row = (t: TaskListItem) => (
    <button
      key={t.id}
      onClick={() => void openDetail(t.id)}
      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-row-hover text-left transition-colors"
    >
      <StatusIcon status={t.status} />
      <span className="text-xs text-muted-foreground tabular-nums">#{t.number}</span>
      <span className="flex-1 text-sm truncate text-foreground/90">{t.title}</span>
    </button>
  )
  return (
    <>
      {parent && (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.parentLabel', defaultMessage: 'Parent' })}>
          {row(parent)}
        </PropertyRow>
      )}
      {blockers.length > 0 && (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.blockedByLabel', defaultMessage: 'Blocked by' })}>
          <div className="space-y-0.5">{blockers.map(row)}</div>
        </PropertyRow>
      )}
      {blocking.length > 0 && (
        <PropertyRow label={intl.formatMessage({ id: 'task.detail.blockingLabel', defaultMessage: 'Blocking' })}>
          <div className="space-y-0.5">{blocking.map(row)}</div>
        </PropertyRow>
      )}
    </>
  )
}

export function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="heading-section px-2">{label}</div>
      {children}
    </div>
  )
}

export function LabelPicker({ detail }: { detail: TaskDetail }) {
  const intl = useIntl()
  // The store holds every project's labels on the global board; a task takes its own project's.
  const allLabels = useTaskStore((s) => s.labels)
  const labels = useMemo(() => allLabels.filter((l) => l.projectId === detail.projectId), [allLabels, detail.projectId])
  const update = useTaskStore((s) => s.update)
  const createLabel = useTaskStore((s) => s.createLabel)
  const selected = new Set(detail.labels.map((l) => l.id))
  const [newName, setNewName] = useState('')

  const toggle = (labelId: number) => {
    const next = new Set(selected)
    if (next.has(labelId)) next.delete(labelId)
    else next.add(labelId)
    void update(detail.id, { labelIds: Array.from(next) }).catch((error) => toastTaskError(error, 'Task update failed'))
  }

  const handleCreate = async () => {
    const name = newName.trim()
    if (!name) return
    try {
      const label = await createLabel({ projectId: detail.projectId, name })
      setNewName('')
      // Auto-apply the freshly created label to this task.
      await update(detail.id, { labelIds: [...Array.from(selected), label.id] })
    } catch (error) {
      toastTaskError(error, 'Label update failed')
    }
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className={cn(FIELD_BUTTON, 'h-auto min-h-8 flex-wrap gap-1 py-1')}>
          {detail.labels.length > 0 ? (
            detail.labels.map((l) => <LabelChip key={l.id} label={l} />)
          ) : (
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Tag className="w-3.5 h-3.5" />
              <FormattedMessage id="task.detail.addLabels" defaultMessage="Add labels" />
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-60 overflow-hidden p-0">
        {labels.length === 0 ? (
          <p className="px-3 py-2 text-center text-xs text-muted-foreground">
            <FormattedMessage id="task.detail.noLabels" defaultMessage="No labels yet" />
          </p>
        ) : (
          <div className="max-h-52 overflow-y-auto p-1">
            {labels.map((l) => (
              <button
                key={l.id}
                onClick={() => toggle(l.id)}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-row-hover text-sm transition-colors"
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: l.color }} />
                <span className="flex-1 text-left truncate">{l.name}</span>
                {selected.has(l.id) && <Check className="w-3.5 h-3.5 text-primary" />}
              </button>
            ))}
          </div>
        )}

        {/* Create a new label inline */}
        <div className="flex items-center gap-1.5 border-t border-border/40 p-1.5">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreate()
            }}
            placeholder={intl.formatMessage({ id: 'task.detail.newLabelPlaceholder', defaultMessage: 'New label…' })}
            className="h-8 flex-1 px-2.5"
          />
          <Button
            size="sm"
            variant="secondary"
            className="h-8"
            disabled={!newName.trim()}
            onClick={() => void handleCreate()}
          >
            <FormattedMessage id="common.add" defaultMessage="Add" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

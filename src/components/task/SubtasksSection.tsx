import { TaskAssigneeAvatar, TaskExecutionIndicator } from './TaskExecutionIndicator'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useIntl, FormattedMessage } from 'react-intl'
import { useScopedTaskStore as useTaskStore } from '@/stores/task-store'
import { StatusIcon } from './task-meta'
import type { TaskDetail } from '@/types/task'
import type { Agent } from '@/types/channel'
import { toastTaskError } from './task-error-toast'
import { WaitingOn } from './TaskProperties'
import { useMutation } from '@tanstack/react-query'

export function SubtasksSection({ detail, agents }: { detail: TaskDetail; agents: Agent[] }) {
  const intl = useIntl()
  const createSubtask = useTaskStore((s) => s.createSubtask)
  const openDetail = useTaskStore((s) => s.openDetail)
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const children = detail.children
  const done = children.filter((c) => c.status === 'done').length

  const { mutate: create, isPending: saving } = useMutation({
    mutationFn: (name: string) => createSubtask(detail.id, name),
    onSuccess: () => setTitle(''),
    onError: (error) => toastTaskError(error, 'Sub-task failed'),
  })
  const add = () => {
    if (title.trim() && !saving) create(title.trim())
  }

  // Nothing to list yet: one quiet button, not a heading over an empty box.
  if (children.length === 0 && !adding) {
    return (
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2.5 h-8 gap-1.5 text-muted-foreground phone:min-h-11"
        onClick={() => setAdding(true)}
      >
        <Plus className="size-3.5" />
        <FormattedMessage id="task.detail.addSubtaskButton" defaultMessage="Add sub-task" />
      </Button>
    )
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <div className="heading-section">
          <FormattedMessage id="task.detail.subtasks" defaultMessage="Sub-tasks" />
          {children.length > 0 && (
            <span className="ml-1.5 text-muted-foreground tabular-nums">
              {done}/{children.length}
            </span>
          )}
        </div>
        <button
          onClick={() => setAdding((v) => !v)}
          aria-label={intl.formatMessage({ id: 'task.detail.addSubtaskButton', defaultMessage: 'Add sub-task' })}
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground phone:-mr-2 phone:size-11 phone:[&_svg]:size-5"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="space-y-0.5">
        {children.map((c) => (
          <button
            key={c.id}
            onClick={() => void openDetail(c.id)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-row-hover text-left transition-colors phone:min-h-11"
          >
            <StatusIcon status={c.status} />
            <span className="min-w-7 text-xs text-muted-foreground tabular-nums">#{c.number}</span>
            <span className="flex-1 text-sm truncate text-foreground/90">{c.title}</span>
            <WaitingOn task={c} siblings={children} />
            <TaskExecutionIndicator task={c} />
            {(c.conversation || c.assignedAgentId != null) && (
              <TaskAssigneeAvatar task={c} agents={agents} showRunning={false} />
            )}
          </button>
        ))}
        {adding && (
          <Input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add()
              if (e.key === 'Escape') {
                setAdding(false)
                setTitle('')
              }
            }}
            onBlur={() => {
              if (!title.trim()) setAdding(false)
            }}
            placeholder={intl.formatMessage({
              id: 'task.detail.subtaskPlaceholder',
              defaultMessage: 'Sub-task title…',
            })}
            className="h-8 px-2.5"
          />
        )}
      </div>
    </div>
  )
}

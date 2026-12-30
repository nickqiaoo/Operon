import { useRef, useState } from 'react'
import { useIntl, FormattedMessage } from 'react-intl'
import { CircleUser, Folder, Zap } from 'lucide-react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useScopedTaskStore as useTaskStore } from '@/stores/task-store'
import { useChatNodeId } from '@/lib/chat-api-context'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { AssigneeOptions, agentOfChoice } from './AssigneeOptions'
import { PriorityIcon } from './task-meta'
import { PendingImageStrip, useImageUploads } from './task-attachments'
import { TaskWorkspaceSelect } from './TaskWorkspaceSelect'
import { TASK_PILL, TaskBodyField, TaskTitleField } from './writing-fields'
import { toastTaskError } from './task-error-toast'
import { confirmDialog } from '@/lib/confirm-dialog'
import { priorityMessage } from './task-i18n'
import { TASK_PRIORITIES } from '@/types/task'
import type { TaskDetail, TaskPriority, TaskWorkspaceMode } from '@/types/task'
import type { Agent } from '@/types/channel'
import { useMutation } from '@tanstack/react-query'

interface NewTaskDialogProps {
  machine?: string
  online?: boolean
  agents: Agent[]
  /** The board's project filter; null (every project) leaves the choice to the user. */
  defaultProjectId: number | null
  onClose: () => void
  /** `andDispatch`: go on to the dispatch form, with who was picked here filled in. */
  onCreated: (task: TaskDetail, andDispatch: boolean, providerId?: string) => void
}

export function NewTaskDialog({
  online = true,
  machine,
  agents,
  defaultProjectId,
  onClose,
  onCreated,
}: NewTaskDialogProps) {
  const intl = useIntl()
  const create = useTaskStore((s) => s.create)
  const nodeId = useChatNodeId()
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  // A task is dispatched into a worktree of its project's repo, so it needs one.
  const [projectId, setProjectId] = useState<string>(defaultProjectId != null ? String(defaultProjectId) : '')
  const savingRef = useRef(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<TaskPriority>(0)
  const [assignee, setAssignee] = useState<string>('unassigned')
  const [workspaceMode, setWorkspaceMode] = useState<TaskWorkspaceMode>('new')
  const images = useImageUploads()
  const repositoryLabel = intl.formatMessage({ id: 'task.new.repository', defaultMessage: 'Repository' })
  const priorityLabel = intl.formatMessage({ id: 'task.detail.priorityLabel', defaultMessage: 'Priority' })
  const assigneeLabel = intl.formatMessage({ id: 'task.assignee', defaultMessage: 'Assignee' })

  // An agent takes a card by being dispatched, so picking one leaves only that way to create it.
  const providerId = agentOfChoice(assignee)
  const assignedAgentId = assignee === 'unassigned' || providerId ? null : Number(assignee)
  // A blank title is generated from the description by the server.
  const hasContent = title.trim().length > 0 || description.trim().length > 0

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: (_choice: { andDispatch: boolean }) =>
      create({
        projectId: Number(projectId),
        title: title.trim(),
        description: description.trim() || undefined,
        attachments: images.attachments.length > 0 ? images.attachments : undefined,
        priority,
        assignedAgentId,
        workspaceMode,
      }),
    onSuccess: (task, { andDispatch }) => onCreated(task, andDispatch, providerId),
    onError: (error) => toastTaskError(error, 'Could not create task'),
    onSettled: () => {
      savingRef.current = false
    },
  })
  const canSubmit = online && hasContent && !!projectId && !saving && !images.uploading
  const submit = (andDispatch = !!providerId) => {
    if (!canSubmit || savingRef.current) return
    savingRef.current = true
    save({ andDispatch })
  }

  // Escape and a click outside are easy to hit by accident. Cancel is not: it closes at once.
  const dismiss = async () => {
    const written = hasContent || images.attachments.length > 0 || images.uploading
    if (saving) return
    if (
      written &&
      !(await confirmDialog({
        title: intl.formatMessage({ id: 'task.new.discardTitle', defaultMessage: 'Discard this task?' }),
        description: intl.formatMessage({ id: 'task.new.discardHint', defaultMessage: 'What you wrote will be lost.' }),
        confirmLabel: intl.formatMessage({ id: 'common.discard', defaultMessage: 'Discard' }),
        cancelLabel: intl.formatMessage({ id: 'common.keepEditing', defaultMessage: 'Keep editing' }),
        destructive: true,
      }))
    )
      return
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) void dismiss()
      }}
    >
      <DialogContent aria-describedby={undefined} className="max-w-lg">
        {/* The title field says what this is; the heading only shows to name another machine. */}
        <DialogHeader className={machine ? undefined : 'sr-only'}>
          <DialogTitle className="text-xs font-medium text-muted-foreground">
            <FormattedMessage id="task.new.title" defaultMessage="New task" />
            {machine && <span className="ml-2 font-normal">{machine}</span>}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div className="space-y-2">
            <TaskTitleField
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
              }}
              placeholder={intl.formatMessage({
                id: 'task.new.titlePlaceholder',
                defaultMessage: 'Title (optional — generated from description)',
              })}
              className={machine ? undefined : 'pr-8'}
            />
            <TaskBodyField
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                // The title is optional, so the description is where a quick task ends.
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
              }}
              {...images.inputProps}
              placeholder={intl.formatMessage({
                id: 'task.new.descriptionPlaceholder',
                defaultMessage: 'Add a description… (markdown supported, paste or drop images)',
              })}
            />
            <PendingImageStrip uploads={images} />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger className={TASK_PILL} aria-label={repositoryLabel}>
                <Folder className="size-3.5" />
                <SelectValue placeholder={repositoryLabel} />
              </SelectTrigger>
              <SelectContent position="popper" align="start" sideOffset={6}>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={String(priority)} onValueChange={(v) => setPriority(Number(v) as TaskPriority)}>
              {/* The picked item's own content (icon + label) is what SelectValue shows. */}
              <SelectTrigger className={TASK_PILL} aria-label={priorityLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start" sideOffset={6}>
                {TASK_PRIORITIES.map((p) => (
                  <SelectItem key={p} value={String(p)}>
                    <span className="flex items-center gap-2">
                      <PriorityIcon priority={p} />
                      {intl.formatMessage(priorityMessage(p))}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={assignee} onValueChange={setAssignee}>
              <SelectTrigger className={TASK_PILL} aria-label={assigneeLabel}>
                {assignee === 'unassigned' && <CircleUser className="size-3.5" />}
                <SelectValue placeholder={assigneeLabel} />
              </SelectTrigger>
              <SelectContent position="popper" align="start" sideOffset={6}>
                <SelectItem value="unassigned">
                  <FormattedMessage id="task.unassigned" defaultMessage="Unassigned" />
                </SelectItem>
                <AssigneeOptions bots={agents} />
              </SelectContent>
            </Select>

            <TaskWorkspaceSelect value={workspaceMode} onChange={setWorkspaceMode} className={TASK_PILL} />
          </div>
        </div>

        <DialogFooter>
          {hasContent && !projectId && (
            <p className="mr-auto self-center whitespace-nowrap text-xs text-muted-foreground">
              <FormattedMessage id="task.new.needsRepository" defaultMessage="Choose a repository" />
            </p>
          )}
          <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          {!providerId && (
            <Button size="sm" variant="ghost" className="h-8" disabled={!canSubmit} onClick={() => submit(false)}>
              {saving
                ? intl.formatMessage({ id: 'task.new.creating', defaultMessage: 'Creating…' })
                : intl.formatMessage({ id: 'task.new.create', defaultMessage: 'Create task' })}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            className="h-8 gap-1.5"
            disabled={!canSubmit}
            onClick={() => submit(true)}
          >
            <Zap className="h-3.5 w-3.5" />
            {intl.formatMessage({ id: 'task.new.createAndDispatch', defaultMessage: 'Create & dispatch' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

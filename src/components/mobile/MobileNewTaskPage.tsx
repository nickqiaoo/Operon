import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Check, CircleUser, Folder, FolderGit2, GitBranchPlus, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useTaskStore } from '@/stores/task-store'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import { PriorityIcon } from '@/components/task/task-meta'
import { priorityMessage } from '@/components/task/task-i18n'
import { toastTaskError } from '@/components/task/task-error-toast'
import { TaskBodyField, TaskTitleField } from '@/components/task/writing-fields'
import { FIELD_SURFACE } from '@/components/ui/form-styles'
import { TASK_PRIORITIES, type TaskPriority, type TaskWorkspaceMode } from '@/types/task'
import type { Agent } from '@/types/channel'
import { MobileSheet } from './MobileSheet'
import { useMobileTopInset } from './MobileHeader'
import { useMutation } from '@tanstack/react-query'

type Picker = 'repository' | 'priority' | 'assignee' | 'workspace' | null

/** This machine's board. By another name inside the page, where a hook may only be called. */
const LOCAL_STORE = useTaskStore

/**
 * New task on a phone: a full-screen compose page rather than the desktop dialog.
 * The dialog floated under the native top bar, put its title on a form-field
 * ground, and lost its Create button under the keyboard. Here Create sits in the
 * header, and the rest is written like the dialog: title and description bare on
 * the page, the properties a row of pills, here above the keyboard and each
 * opening a sheet.
 */
export function MobileNewTaskPage({
  agents,
  nodeId,
  taskStore = LOCAL_STORE,
  defaultProjectId,
  keyboardOpen,
  onCancel,
  onCreated,
}: {
  agents: Agent[]
  nodeId?: string
  taskStore?: typeof LOCAL_STORE
  /** The tab's project filter; null (every project) leaves the choice to the user. */
  defaultProjectId: number | null
  keyboardOpen: boolean
  onCancel: () => void
  onCreated: (taskId: number) => void
}) {
  const intl = useIntl()
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  const create = taskStore.getState().create
  const [projectId, setProjectId] = useState<number | null>(defaultProjectId)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<TaskPriority>(0)
  const [assigneeId, setAssigneeId] = useState<number | null>(null)
  const [workspaceMode, setWorkspaceMode] = useState<TaskWorkspaceMode>('new')
  const [picker, setPicker] = useState<Picker>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const topInset = useMobileTopInset()

  // Fallback for WebViews without field-sizing.
  useEffect(() => {
    if (CSS.supports('field-sizing', 'content')) return
    const el = descriptionRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [description])

  const project = projects.find((p) => p.id === projectId) ?? null
  const assignee = agents.find((a) => a.id === assigneeId) ?? null
  const workspaces = [
    {
      mode: 'new',
      Icon: GitBranchPlus,
      label: intl.formatMessage({ id: 'task.workspace.new', defaultMessage: 'New worktree' }),
    },
    {
      mode: 'shared',
      Icon: FolderGit2,
      label: intl.formatMessage({ id: 'task.workspace.shared', defaultMessage: 'Shared workspace' }),
    },
  ] as const
  const workspace = workspaces.find((w) => w.mode === workspaceMode) ?? workspaces[0]
  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: (projectId: number) =>
      create({
        projectId,
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        assignedAgentId: assigneeId,
        workspaceMode,
      }),
    onSuccess: (task) => onCreated(task.id),
    onError: (error) => toastTaskError(error, 'Task create failed'),
  })
  // A blank title is generated from the description by the server.
  const canCreate = (title.trim().length > 0 || description.trim().length > 0) && projectId != null && !saving

  return (
    <div
      className="flex h-full flex-col bg-background"
      style={{
        paddingTop: topInset,
        // The pills ride on the keyboard; without it they keep clear of the home indicator.
        paddingBottom: keyboardOpen ? 'var(--keyboard-height)' : 'env(safe-area-inset-bottom)',
      }}
    >
      <div className="grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-border/40 px-2">
        <button
          type="button"
          onClick={onCancel}
          className="justify-self-start rounded-lg px-2 py-1.5 text-base text-muted-foreground active:bg-row-hover"
        >
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </button>
        <span className="text-base font-semibold text-foreground/90">
          <FormattedMessage id="task.new.title" defaultMessage="New task" />
        </span>
        <button
          type="button"
          onClick={() => projectId != null && save(projectId)}
          disabled={!canCreate}
          className="flex items-center gap-1.5 justify-self-end rounded-lg px-2 py-1.5 text-base font-semibold text-brand disabled:text-muted-foreground/70"
        >
          {saving && <Loader2 className="size-4 animate-spin" />}
          <FormattedMessage id="common.create" defaultMessage="Create" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4">
        <TaskTitleField
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          enterKeyHint="next"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              descriptionRef.current?.focus()
            }
          }}
          placeholder={intl.formatMessage({
            id: 'task.new.titlePlaceholder',
            defaultMessage: 'Title (optional — generated from description)',
          })}
          className="text-lg"
        />
        <TaskBodyField
          ref={descriptionRef}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          placeholder={intl.formatMessage({
            id: 'task.descriptionPlaceholder',
            defaultMessage: 'Add a description… (markdown supported)',
          })}
          // The page scrolls, not the field. Under 16px iOS zooms in on focus.
          className="mt-2 max-h-none text-base"
        />
      </div>

      <div className="flex shrink-0 flex-wrap gap-2 px-4 py-3">
        <Pill
          onClick={() => setPicker('repository')}
          icon={<Folder className="size-4" />}
          label={project?.name ?? intl.formatMessage({ id: 'task.new.repository', defaultMessage: 'Repository' })}
          missing={project == null}
        />
        <Pill
          onClick={() => setPicker('priority')}
          icon={<PriorityIcon priority={priority} className="size-4" />}
          label={intl.formatMessage(priorityMessage(priority))}
        />
        <Pill
          onClick={() => setPicker('assignee')}
          icon={assignee ? <AgentAvatar provider={assignee.provider} size="sm" /> : <CircleUser className="size-4" />}
          label={assignee?.name ?? intl.formatMessage({ id: 'task.unassigned', defaultMessage: 'Unassigned' })}
        />
        <Pill
          onClick={() => setPicker('workspace')}
          icon={<workspace.Icon className="size-4" />}
          label={workspace.label}
        />
      </div>

      <MobileSheet
        open={picker === 'repository'}
        onClose={() => setPicker(null)}
        title={intl.formatMessage({ id: 'task.new.repository', defaultMessage: 'Repository' })}
      >
        {projects.map((p) => (
          <OptionRow
            key={p.id}
            selected={p.id === projectId}
            icon={<Folder className="size-4 text-muted-foreground" />}
            label={p.name}
            onClick={() => {
              setProjectId(p.id)
              setPicker(null)
            }}
          />
        ))}
      </MobileSheet>

      <MobileSheet
        open={picker === 'priority'}
        onClose={() => setPicker(null)}
        title={intl.formatMessage({ id: 'task.groupBy.priority', defaultMessage: 'Priority' })}
      >
        {[...TASK_PRIORITIES].reverse().map((p) => (
          <OptionRow
            key={p}
            selected={p === priority}
            icon={<PriorityIcon priority={p} className="size-4" />}
            label={intl.formatMessage(priorityMessage(p))}
            onClick={() => {
              setPriority(p)
              setPicker(null)
            }}
          />
        ))}
      </MobileSheet>

      <MobileSheet
        open={picker === 'assignee'}
        onClose={() => setPicker(null)}
        title={intl.formatMessage({ id: 'task.assignee', defaultMessage: 'Assignee' })}
      >
        <OptionRow
          selected={assigneeId == null}
          icon={<CircleUser className="size-4 text-muted-foreground" />}
          label={intl.formatMessage({ id: 'task.unassigned', defaultMessage: 'Unassigned' })}
          onClick={() => {
            setAssigneeId(null)
            setPicker(null)
          }}
        />
        {agents.map((a) => (
          <OptionRow
            key={a.id}
            selected={a.id === assigneeId}
            icon={<AgentAvatar provider={a.provider} size="sm" />}
            label={a.name}
            onClick={() => {
              setAssigneeId(a.id)
              setPicker(null)
            }}
          />
        ))}
      </MobileSheet>

      <MobileSheet
        open={picker === 'workspace'}
        onClose={() => setPicker(null)}
        title={intl.formatMessage({ id: 'thread.new.where', defaultMessage: 'Works in' })}
      >
        {workspaces.map(({ mode, Icon, label }) => (
          <OptionRow
            key={mode}
            selected={mode === workspaceMode}
            icon={<Icon className="size-4 text-muted-foreground" />}
            label={label}
            onClick={() => {
              setWorkspaceMode(mode)
              setPicker(null)
            }}
          />
        ))}
      </MobileSheet>
    </div>
  )
}

function Pill({
  icon,
  label,
  onClick,
  missing = false,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  missing?: boolean
}) {
  return (
    <button
      type="button"
      // Keep the keyboard up: a tap on a pill must not blur the field being typed in.
      onPointerDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        FIELD_SURFACE,
        'flex h-9 min-w-0 max-w-full items-center gap-1.5 px-3 text-sm active:bg-row-hover',
        missing && 'text-muted-foreground',
      )}
    >
      <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  )
}

function OptionRow({
  icon,
  label,
  selected,
  onClick,
}: {
  icon: ReactNode
  label: string
  selected: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-base',
        selected ? 'bg-row-selected text-foreground' : 'text-foreground/85 active:bg-row-hover',
      )}
    >
      <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected && <Check className="size-4 shrink-0 text-brand" />}
    </button>
  )
}

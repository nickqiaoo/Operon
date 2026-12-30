import { useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ArrowUpRight, ChevronRight, Folder, Loader2, PanelsTopLeft } from 'lucide-react'
import { toast } from 'sonner'
import type { CreateProjectTask, LogicalProject, ProjectTaskSummary, WorkItem } from '@shared/coordinators'
import { StatusIcon } from '@/components/task/task-meta'
import { STATUS_MESSAGES } from '@/components/task/task-i18n'
import { TASK_PILL, TaskBodyField, TaskTitleField } from '@/components/task/writing-fields'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { apiOn } from '@/lib/chat-api-context'
import {
  coordinatorErrorMessage,
  invalidateCoordinatorWork,
  invalidateLogicalProjects,
  newOperationId,
} from '@/lib/coordinator-queries'
import { projectHas } from '@/lib/coordinator-machines'
import { requestProjectBoard } from '@/lib/task-navigation'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { ContextAction } from '@/components/coordinator/ContextAction'
import { workTitle } from '@/components/coordinator/WorkList'
import { cn } from '@/lib/utils'
import { useMutation } from '@tanstack/react-query'

export function ViewProjectBoard({
  project,
  remoteHost,
  row,
}: {
  remoteHost?: string
  project: LogicalProject
  row?: boolean
}) {
  const open = () => requestProjectBoard(project.logicalProjectId, undefined, remoteHost)
  const label = <FormattedMessage id="project.tasks.viewBoard" defaultMessage="View project tasks on board" />
  if (row)
    return (
      <ContextAction icon={PanelsTopLeft} onClick={open}>
        {label}
      </ContextAction>
    )
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      onClick={open}
    >
      {label}
      <ArrowUpRight className="size-3.5" />
    </button>
  )
}

const CLOSED = new Set<ProjectTaskSummary['status']>(['done', 'cancelled'])

/**
 * The Project's Board cards, each with the thread working on it in the same
 * row: opening the row opens the thread, or the card while it has none.
 * Sub-tasks sit under their parent. Finished cards fold away while others are open.
 */
export function ProjectTasks({
  project,
  tasks,
  threads,
  renderThread,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  tasks: ProjectTaskSummary[]
  /** Threads on the Project's host by chat id. */
  threads: ReadonlyMap<number, WorkItem>
  renderThread: (item: WorkItem, task: ProjectTaskSummary, openTask: () => void) => ReactNode
}) {
  const intl = useIntl()
  const repositories = useProjectStore((s) => projectsOn(s, remoteHost))
  const [showDone, setShowDone] = useState(false)
  const ids = new Set(tasks.map((t) => t.id))
  const childrenOf = (id: number) => tasks.filter((t) => t.parentTaskId === id)
  const roots = tasks.filter((t) => t.parentTaskId == null || !ids.has(t.parentTaskId))
  const isClosed = (task: ProjectTaskSummary) =>
    CLOSED.has(task.status) && childrenOf(task.id).every((t) => CLOSED.has(t.status))
  const open = roots.filter((t) => !isClosed(t))
  const done = roots.filter(isClosed)

  const row = (task: ProjectTaskSummary) => {
    const openTask = () => requestProjectBoard(project.logicalProjectId, task.id, remoteHost)
    const thread = task.chatId != null ? threads.get(task.chatId) : undefined
    if (thread) return renderThread(thread, task, openTask)
    return (
      <button
        type="button"
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2.5 text-left hover:bg-row-hover"
        onClick={openTask}
        data-testid={`project-task-${task.id}`}
      >
        <StatusIcon status={task.status} className="mx-px mt-[3px]" />
        <span className="min-w-0">
          <span className="line-clamp-2 break-words text-[13px] font-medium leading-5">
            <span className="mr-1.5 font-normal tabular-nums text-muted-foreground">#{task.number}</span>
            {task.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {intl.formatMessage(STATUS_MESSAGES[task.status])}
            {' · '}
            {repositories.find((repo) => repo.id === task.repositoryId)?.name ?? '#' + task.repositoryId}
          </span>
        </span>
      </button>
    )
  }
  const tree = (task: ProjectTaskSummary) => {
    const children = childrenOf(task.id)
    return (
      <div key={task.id}>
        {row(task)}
        {children.length > 0 && (
          <div className="ml-4 border-l border-border/40 pl-1" data-testid={`project-subtasks-${task.id}`}>
            {children.map((child) => (
              <div key={child.id}>{row(child)}</div>
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <section className="mb-3" data-testid="project-tasks">
      <div className="mx-4 flex h-8 items-center gap-2">
        <h2 className="text-sm font-semibold">
          <FormattedMessage id="project.tasks" defaultMessage="Tasks" />
        </h2>
        <span className="flex-1 text-xs tabular-nums text-muted-foreground">{tasks.length}</span>
        <ViewProjectBoard remoteHost={remoteHost} project={project} />
      </div>
      <div className="px-2">
        {(open.length > 0 ? open : done).map(tree)}
        {open.length > 0 && done.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={showDone}
              onClick={() => setShowDone(!showDone)}
              className="flex h-7 w-full items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronRight className={cn('size-3.5 transition-transform', showDone && 'rotate-90')} />
              <FormattedMessage id="project.tasks.done" defaultMessage="Done" />
              <span className="tabular-nums">{done.length}</span>
            </button>
            {showDone && done.map(tree)}
          </>
        )}
      </div>
    </section>
  )
}

/** The body of the dialog a thread's header opens (`ProjectThread`). */
export function ThreadTaskForm({
  project,
  item,
  onClose,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  item: WorkItem
  onClose: () => void
}) {
  const intl = useIntl()
  const phone = useIsMobileShell()
  const host = project.coordinatorRef.nodeId
  const local = item.chat.nodeId === host
  const repositories = useProjectStore((s) => projectsOn(s, remoteHost)).filter((r) =>
    projectHas(project, { kind: 'repository', nodeId: host, id: r.id }),
  )
  const [selected, setSelected] = useState<number>()
  const repositoryId =
    selected ??
    (local ? repositories.find((r) => r.workspaces.some((w) => w.id === item.workspaceId))?.id : undefined) ??
    repositories[0]?.id
  const sourceLinkId = local
    ? project.links.find(
        (l) => l.target.kind === 'chat' && l.target.nodeId === host && l.target.id === item.chat.chatId,
      )?.linkId
    : undefined
  const [title, setTitle] = useState(() => workTitle(intl, item).slice(0, 250))
  const [description, setDescription] = useState(item.summary ?? '')
  const attempt = useRef<{ key: string; input: CreateProjectTask } | null>(null)

  const { mutate: create, isPending: saving } = useMutation({
    mutationFn: (input: CreateProjectTask) => apiOn(remoteHost).createProjectTask(project.logicalProjectId, input),
    onSuccess: (task) => {
      void invalidateCoordinatorWork(project.coordinatorRef.chatId, remoteHost)
      void invalidateLogicalProjects(project.logicalProjectId, remoteHost)
      onClose()
      requestProjectBoard(project.logicalProjectId, task.taskId, remoteHost)
    },
    onError: (error) => toast.error(coordinatorErrorMessage(intl, error)),
  })
  const valid = title.trim() && repositories.some((r) => r.id === repositoryId) && !saving && !project.archived

  const submit = () => {
    if (!valid || !repositoryId) return
    const fields = { repositoryId, title: title.trim(), description: description.trim() || undefined, sourceLinkId }
    const key = JSON.stringify(fields)
    if (attempt.current?.key !== key) attempt.current = { key, input: { ...fields, operationId: newOperationId() } }
    create(attempt.current.input)
  }

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className={repositories.length ? 'text-xs font-medium text-muted-foreground' : undefined}>
          <FormattedMessage id="task.new.title" defaultMessage="New task" />
        </DialogTitle>
        <DialogDescription>
          {!repositories.length ? (
            <FormattedMessage
              id="project.tasks.noRepository"
              defaultMessage="Link a repository on the project host in Context to create a task."
            />
          ) : sourceLinkId ? (
            <FormattedMessage id="project.tasks.source" defaultMessage="The task will link back to this thread." />
          ) : (
            <FormattedMessage
              id="project.tasks.copy"
              defaultMessage="Only the title and summary are copied. The original chat will not be linked."
            />
          )}
        </DialogDescription>
      </DialogHeader>
      {!!repositories.length && (
        <>
          <TaskTitleField
            autoFocus={!phone}
            maxLength={250}
            value={title}
            aria-label={intl.formatMessage({ id: 'project.tasks.title', defaultMessage: 'Task title' })}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={intl.formatMessage({ id: 'project.tasks.title', defaultMessage: 'Task title' })}
          />
          <TaskBodyField
            value={description}
            maxLength={100000}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={intl.formatMessage({ id: 'task.detail.addDescription', defaultMessage: 'Add a description…' })}
          />
          <Select value={String(repositoryId)} onValueChange={(id) => setSelected(Number(id))}>
            <SelectTrigger
              className={TASK_PILL}
              aria-label={intl.formatMessage({ id: 'task.new.repository', defaultMessage: 'Repository' })}
            >
              <Folder className="size-3.5" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {repositories.map((r) => (
                <SelectItem key={r.id} value={String(r.id)}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      )}
      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          disabled={!valid}
          onClick={submit}
          data-testid="thread-task-submit"
        >
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="task.new.create" defaultMessage="Create task" />
        </Button>
      </DialogFooter>
    </>
  )
}

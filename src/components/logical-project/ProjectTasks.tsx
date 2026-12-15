import { FIELD_SELECT, FIELD_SURFACE, FIELD_TEXTAREA } from "@/components/ui/form-styles"
import { useRef, useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { ArrowUpRight, ListPlus, Loader2, PanelsTopLeft } from "lucide-react"
import { toast } from "sonner"
import type { CreateProjectTask, LogicalProject, ProjectTaskSummary, WorkItem } from "@shared/coordinators"
import { StatusIcon } from "@/components/task/task-meta"
import { STATUS_MESSAGES } from "@/components/task/task-i18n"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { apiOn } from "@/lib/chat-api-context"
import { coordinatorErrorMessage, invalidateCoordinatorWork, invalidateLogicalProjects, newOperationId } from "@/lib/coordinator-queries"
import { projectHas } from "@/lib/coordinator-machines"
import { requestProjectBoard } from "@/lib/task-navigation"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { ContextAction } from "@/components/coordinator/ContextAction"
import { workTitle } from "@/components/coordinator/WorkList"

export function ViewProjectBoard({ project, remoteHost, row }: { remoteHost?: string; project: LogicalProject; row?: boolean }) {
  const open = () => requestProjectBoard(project.logicalProjectId, undefined, remoteHost)
  const label = <FormattedMessage id="project.tasks.viewBoard" defaultMessage="View project tasks on board" />
  if (row) return <ContextAction icon={PanelsTopLeft} onClick={open}>{label}</ContextAction>
  return (
    <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={open}>
      {label}
      <ArrowUpRight className="size-3.5" />
    </button>
  )
}

export function ProjectTasks({ project, tasks, remoteHost }: { remoteHost?: string; project: LogicalProject; tasks: ProjectTaskSummary[] }) {
  const intl = useIntl()
  const repositories = useProjectStore(s => projectsOn(s, remoteHost))
  return (
    <section className="mx-4 mt-4 border-t border-border/40 pt-3" data-testid="project-tasks">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="text-sm font-semibold"><FormattedMessage id="project.tasks" defaultMessage="Tasks" /></h2>
        <span className="flex-1 text-xs tabular-nums text-muted-foreground">{tasks.length}</span>
        <ViewProjectBoard remoteHost={remoteHost} project={project} />
      </div>
      {tasks.map(task => (
        <button key={task.id} type="button" className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-row-hover"
          onClick={() => requestProjectBoard(project.logicalProjectId, task.id, remoteHost)}>
          <StatusIcon status={task.status} />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{task.title}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {repositories.find(repo => repo.id === task.repositoryId)?.name ?? "#" + task.repositoryId} #{task.number}
              {" · "}{intl.formatMessage(STATUS_MESSAGES[task.status])}
            </span>
          </span>
        </button>
      ))}
    </section>
  )
}

export function ThreadTask({ project, item, remoteHost }: { remoteHost?: string; project: LogicalProject; item: WorkItem }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const create = intl.formatMessage({ id: "task.new.create", defaultMessage: "Create task" })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7 shrink-0 rounded-lg text-muted-foreground" title={create}
          aria-label={create} data-testid="thread-create-task">
          <ListPlus className="size-4" />
        </Button>
      </DialogTrigger>
      {open && <TaskForm remoteHost={remoteHost} project={project} item={item} onClose={() => setOpen(false)} />}
    </Dialog>
  )
}

function TaskForm({ project, item, onClose, remoteHost }: { remoteHost?: string; project: LogicalProject; item: WorkItem; onClose: () => void }) {
  const intl = useIntl()
  const host = project.coordinatorRef.nodeId
  const local = item.chat.nodeId === host
  const repositories = useProjectStore(s => projectsOn(s, remoteHost)).filter(r => projectHas(project, { kind: "repository", nodeId: host, id: r.id }))
  const [selected, setSelected] = useState<number>()
  const repositoryId = selected ?? (local ? repositories.find(r => r.workspaces.some(w => w.id === item.workspaceId))?.id : undefined) ?? repositories[0]?.id
  const sourceLinkId = local ? project.links.find(l => l.target.kind === "chat" && l.target.nodeId === host && l.target.id === item.chat.chatId)?.linkId : undefined
  const [title, setTitle] = useState(() => workTitle(intl, item).slice(0, 250))
  const [description, setDescription] = useState(item.summary ?? "")
  const [saving, setSaving] = useState(false)
  const attempt = useRef<{ key: string; input: CreateProjectTask } | null>(null)
  const valid = title.trim() && repositories.some(r => r.id === repositoryId) && !saving && !project.archived

  const submit = async () => {
    if (!valid || !repositoryId) return
    setSaving(true)
    const fields = { repositoryId, title: title.trim(), description: description.trim() || undefined, sourceLinkId }
    const key = JSON.stringify(fields)
    if (attempt.current?.key !== key) attempt.current = { key, input: { ...fields, operationId: newOperationId() } }
    try {
      const task = await apiOn(remoteHost).createProjectTask(project.logicalProjectId, attempt.current.input)
      void invalidateCoordinatorWork(project.coordinatorRef.chatId, remoteHost)
      void invalidateLogicalProjects(project.logicalProjectId, remoteHost)
      onClose()
      requestProjectBoard(project.logicalProjectId, task.taskId, remoteHost)
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogContent className="sm:max-w-[460px]" data-testid="thread-task-dialog">
      <DialogHeader>
        <DialogTitle><FormattedMessage id="task.new.title" defaultMessage="New task" /></DialogTitle>
        <DialogDescription>
          {!repositories.length ? <FormattedMessage id="project.tasks.noRepository" defaultMessage="Link a repository on the project host in Context to create a task." />
            : sourceLinkId ? <FormattedMessage id="project.tasks.source" defaultMessage="The task will link back to this thread." />
            : <FormattedMessage id="project.tasks.copy" defaultMessage="Only the title and summary are copied. The original chat will not be linked." />}
        </DialogDescription>
      </DialogHeader>
      {!!repositories.length && <>
        <Input autoFocus maxLength={250} value={title} aria-label={intl.formatMessage({ id: "project.tasks.title", defaultMessage: "Task title" })}
          onChange={event => setTitle(event.target.value)} className={FIELD_SURFACE} />
        <Textarea value={description} maxLength={100000} onChange={event => setDescription(event.target.value)}
          className={`${FIELD_TEXTAREA} min-h-24`}
          placeholder={intl.formatMessage({ id: "task.detail.addDescription", defaultMessage: "Add a description…" })} />
        <Select value={String(repositoryId)} onValueChange={id => setSelected(Number(id))}>
          <SelectTrigger size="sm" className={FIELD_SELECT} aria-label={intl.formatMessage({ id: "task.new.repository", defaultMessage: "Repository" })}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {repositories.map(r => <SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </>}
      <DialogFooter>
        <Button size="sm" variant="ghost" onClick={onClose}><FormattedMessage id="common.cancel" defaultMessage="Cancel" /></Button>
        <Button size="sm" disabled={!valid} onClick={() => void submit()} data-testid="thread-task-submit">
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="task.new.create" defaultMessage="Create task" />
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

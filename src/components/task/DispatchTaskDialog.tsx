import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { FolderGit2, GitBranchPlus, Loader2, Zap } from 'lucide-react'
import { AgentModelPicker, defaultAgentModel, type AgentModelValue } from '@/components/coordinator/AgentModelPicker'
import { ProjectMark } from '@/components/coordinator/Identity'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FieldPanel, SelectRow } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useLogicalProjects } from '@/lib/coordinator-queries'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useScopedTaskStore as useTaskStore } from '@/stores/task-store'
import type { LogicalProject } from '@shared/coordinators'
import type { Agent } from '@/types/channel'
import type { Task } from '@/types/task'
import { toastTaskError } from './task-error-toast'

const AGENT = 'agent'
const NEW_WORKTREE = 'new'
const NO_PROJECT = 'none'

/**
 * The one way a card starts being worked on: who runs it and where, confirmed
 * every time. What the card already names is only filled in. Render it inside
 * the card's TaskStoreContext and ChatApiProvider: both decide the machine.
 */
export function DispatchTaskDialog({
  task,
  agents,
  providerId,
  onClose,
  onDispatched,
}: {
  task: Pick<
    Task,
    | 'id'
    | 'number'
    | 'title'
    | 'titlePending'
    | 'projectId'
    | 'assignedAgentId'
    | 'workspaceId'
    | 'workspaceMode'
    | 'executionChatId'
    | 'conversation'
    | 'project'
  >
  /** Bots on the card's machine. Not offered for a card on a Project. */
  agents: Agent[]
  /** Preselects this agent (picked as the assignee, or the board column it was dropped on). */
  providerId?: string
  onClose: () => void
  onDispatched?: () => void
}) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const dispatch = useTaskStore((s) => s.dispatch)
  const repository = useProjectStore((s) => projectsOn(s, nodeId).find((p) => p.id === task.projectId))
  // A worktree another card owns is not a place to share.
  const workspaces = (repository?.workspaces ?? []).filter((w) => !w.missing && !w.task && w.originChatId == null)
  const main = workspaces.find((w) => w.worktreePath === repository?.rootPath) ?? workspaces[0]
  // Projects that already work in this repository come first. Picking any other puts just this card on it.
  const works = (p: LogicalProject) =>
    p.links.some(
      ({ target }) =>
        target.kind === 'repository' && target.id === task.projectId && target.nodeId === p.coordinatorRef.nodeId,
    )
  const joinable = useLogicalProjects(nodeId)
    .projects.filter((p) => !p.archived)
    .sort((a, b) => Number(works(b)) - Number(works(a)))
  const [joining, setJoining] = useState(NO_PROJECT)
  const joined = joinable.find((p) => p.logicalProjectId === joining)
  const project = task.project ?? joined
  const bots = project ? [] : agents

  const [choice, setRunner] = useState(() =>
    !providerId && bots.some((b) => b.id === task.assignedAgentId) ? String(task.assignedAgentId) : AGENT,
  )
  // Bots do no project work: choosing a Project leaves the agent.
  const runner = project ? AGENT : choice
  const [agent, setAgent] = useState<AgentModelValue>(() => {
    const last = task.conversation
    if (last && (!providerId || providerId === last.providerId)) {
      return { providerId: last.providerId, model: last.model ?? '', effort: last.effort, modeId: last.modeId }
    }
    if (providerId) return { providerId, model: '' }
    return nodeId ? { providerId: '', model: '' } : defaultAgentModel()
  })
  const [selectedPlace, setPlace] = useState<string>()
  const current =
    task.workspaceMode === 'shared'
      ? String((workspaces.find((w) => w.id === task.workspaceId) ?? main)?.id ?? NEW_WORKTREE)
      : NEW_WORKTREE
  const place = selectedPlace ?? current
  const [saving, setSaving] = useState(false)
  const canSubmit = !saving && (runner !== AGENT || (!!agent.providerId && !!agent.model))
  // Its worktree is kept from one dispatch to the next: Done merges the card's one branch.
  const ownWorktree = task.executionChatId != null && task.workspaceMode === 'new'

  const submit = async () => {
    if (!canSubmit) return
    setSaving(true)
    try {
      await dispatch(task.id, {
        ...(runner === AGENT ? agent : { assignedAgentId: Number(runner) }),
        ...(place === NEW_WORKTREE
          ? { workspaceMode: 'new' as const }
          : { workspaceMode: 'shared' as const, workspaceId: Number(place) }),
        ...(!task.project && joined && { logicalProjectId: joined.logicalProjectId }),
      })
      onDispatched?.()
      onClose()
    } catch (error) {
      toastTaskError(error, 'Dispatch failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ResponsiveDialog open onClose={onClose} closeButton className="sm:max-w-[440px]" testId="dispatch-task-dialog">
      <DialogHeader className="text-left">
        <DialogTitle className="break-words pr-6 leading-snug phone:pr-0">
          <FormattedMessage
            id="task.dispatch.title"
            defaultMessage="Dispatch #{number}"
            values={{ number: task.number }}
          />
        </DialogTitle>
        <DialogDescription className="break-words">
          {!task.titlePending && <span className="block text-foreground/85">{task.title}</span>}
          {project ? (
            <FormattedMessage
              id="task.dispatch.projectHint"
              defaultMessage="Starts a thread in {project}. The project chat follows it."
              values={{ project: project.name }}
            />
          ) : (
            <FormattedMessage
              id="task.dispatch.hint"
              defaultMessage="Starts a conversation for this task. The task follows it."
            />
          )}
        </DialogDescription>
      </DialogHeader>

      <FieldPanel>
        {!task.project && joinable.length > 0 && (
          <SelectRow label={<FormattedMessage id="task.detail.projectLabel" defaultMessage="Project" />}>
            <Select value={joined ? joining : NO_PROJECT} onValueChange={setJoining}>
              <SelectTrigger
                variant="row"
                aria-label={intl.formatMessage({ id: 'task.detail.projectLabel', defaultMessage: 'Project' })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" sideOffset={6}>
                <SelectItem value={NO_PROJECT}>
                  <FormattedMessage id="task.dispatch.noProject" defaultMessage="No project" />
                </SelectItem>
                {joinable.map((p) => (
                  <SelectItem key={p.logicalProjectId} value={p.logicalProjectId}>
                    <ProjectMark id={p.logicalProjectId} className="size-4" />
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SelectRow>
        )}
        {bots.length > 0 && (
          <SelectRow label={<FormattedMessage id="thread.new.who" defaultMessage="Runs with" />}>
            <Select value={runner} onValueChange={setRunner}>
              <SelectTrigger
                variant="row"
                aria-label={intl.formatMessage({ id: 'thread.new.who', defaultMessage: 'Runs with' })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" sideOffset={6}>
                <SelectItem value={AGENT}>
                  <FormattedMessage id="thread.new.anAgent" defaultMessage="An agent and model" />
                </SelectItem>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={String(bot.id)}>
                    <BotAvatar bot={bot} className="size-5" />
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SelectRow>
        )}
        {runner === AGENT && <AgentModelPicker value={agent} onChange={setAgent} withEffort withMode />}
        <SelectRow label={<FormattedMessage id="thread.new.where" defaultMessage="Works in" />}>
          <Select value={place} onValueChange={setPlace}>
            <SelectTrigger
              variant="row"
              aria-label={intl.formatMessage({ id: 'thread.new.where', defaultMessage: 'Works in' })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value={NEW_WORKTREE}>
                <GitBranchPlus className="size-4" />
                {ownWorktree ? (
                  <FormattedMessage id="task.dispatch.sameWorktree" defaultMessage="This task's worktree" />
                ) : (
                  <FormattedMessage id="task.workspace.new" defaultMessage="New worktree" />
                )}
              </SelectItem>
              {workspaces.map((w) => (
                <SelectItem key={w.id} value={String(w.id)}>
                  <FolderGit2 className="size-4" />
                  {repository?.name} / {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SelectRow>
      </FieldPanel>

      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          disabled={!canSubmit}
          onClick={() => void submit()}
          data-testid="dispatch-task-submit"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
          {saving ? (
            <FormattedMessage id="task.detail.dispatching" defaultMessage="Dispatching…" />
          ) : (
            <FormattedMessage id="task.detail.dispatch" defaultMessage="Dispatch" />
          )}
        </Button>
      </DialogFooter>
    </ResponsiveDialog>
  )
}

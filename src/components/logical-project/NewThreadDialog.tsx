import { FieldPanel, FieldRow, SelectRow } from '@/components/ui/field'
import { FIELD_LABEL } from '@/components/ui/form-styles'
import { Loading } from '@/components/ui/load-state'
import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { FolderGit2, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { DispatchInput, LogicalProject } from '@shared/coordinators'
import { ProjectMark } from '@/components/coordinator/Identity'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AgentModelPicker, defaultAgentModel, type AgentModelValue } from '@/components/coordinator/AgentModelPicker'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { dispatchThread } from '@/lib/coordinator-dispatch'
import { projectHas, useProjectMachines, useProjectResources } from '@/lib/coordinator-machines'
import { coordinatorErrorMessage } from '@/lib/coordinator-queries'
import { ProjectMachineSelect } from './ProjectMachineSelect'
import { useMutation } from '@tanstack/react-query'

const ROOT = 'root'
const SEPARATE = 'separate'

/**
 * Overview → New thread: a piece of work the Project starts by itself, in its
 * own conversation. Where it runs is the Project's folder or a workspace of a
 * linked repository; who runs it is an agent and model. Bots do not take
 * part in a Project.
 */
export function NewThreadDialog({
  project,
  open,
  onClose,
  onStarted,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  open: boolean
  onClose: () => void
  onStarted: (chatId?: number, nodeId?: string) => void
}) {
  return (
    <ResponsiveDialog
      open={open}
      onClose={onClose}
      closeButton
      testId="new-thread-dialog"
      className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-[480px]"
    >
      <NewThreadForm remoteHost={remoteHost} project={project} onClose={onClose} onStarted={onStarted} />
    </ResponsiveDialog>
  )
}

function NewThreadForm({
  project,
  onClose,
  onStarted,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  onClose: () => void
  onStarted: (chatId?: number, nodeId?: string) => void
}) {
  const intl = useIntl()
  const phone = useIsMobileShell()
  const host = project.coordinatorRef.nodeId
  const [nodeId, setNodeId] = useState(host)
  const machines = useProjectMachines(host, remoteHost)
  const hostOnline = !!machines.find((m) => m.nodeId === host)?.online
  const machine = useProjectResources(
    machines.filter((m) => m.nodeId === nodeId),
    false,
  )[0]
  const places = machine?.repositoriesAvailable
    ? machine.repositories
        .filter((repo) => projectHas(project, { kind: 'repository', nodeId, id: repo.id }))
        .flatMap((repo) =>
          repo.workspaces
            .filter((w) => !w.missing && (w.originChatId == null || (nodeId === host && w.id === project.workspaceId)))
            .map((w) => ({ id: String(w.id), label: repo.name + ' / ' + w.name })),
        )
    : []

  const [prompt, setPrompt] = useState('')
  const [selectedPlace, setPlace] = useState<string>()
  const homePlace = project.workspaceId == null ? ROOT : String(project.workspaceId)
  const place = selectedPlace ?? (nodeId === host ? homePlace : (places[0]?.id ?? ''))
  const [newWorktree, setNewWorktree] = useState(false)
  const [agent, setAgent] = useState<AgentModelValue>(() =>
    remoteHost ? { providerId: '', model: '' } : defaultAgentModel(),
  )
  const inWorkspace = places.some((p) => p.id === place)
  const whereLabel = intl.formatMessage({ id: 'thread.new.where', defaultMessage: 'Works in' })
  // What to pick from is known: the machine answers and has a place to work in.
  const ready =
    hostOnline &&
    !!machine?.online &&
    machine.repositoriesAvailable &&
    !machine.repositoriesPending &&
    (nodeId === host || places.length > 0)
  const changeMachine = (next: string) => {
    setNodeId(next)
    setPlace(undefined)
    setNewWorktree(false)
    setAgent(machines.find((m) => m.nodeId === next)?.remoteId ? { providerId: '', model: '' } : defaultAgentModel())
  }
  const { mutate: start, isPending: saving } = useMutation({
    mutationFn: ({ body, remoteId }: { body: Omit<DispatchInput, 'operationId'>; remoteId?: string }) =>
      dispatchThread(project, body, remoteHost, remoteId),
    onSuccess: (chat) => {
      onClose()
      onStarted(chat?.chatId, chat?.nodeId)
      if (!chat)
        toast.message(
          intl.formatMessage({
            id: 'thread.new.pending',
            defaultMessage: 'Starting the thread. It shows in Overview once it runs.',
          }),
        )
    },
    onError: (error) => toast.error(coordinatorErrorMessage(intl, error)),
  })
  const canSubmit =
    prompt.trim().length > 0 &&
    !saving &&
    hostOnline &&
    !!machine?.repositoriesAvailable &&
    !machine.repositoriesPending &&
    (inWorkspace || (nodeId === host && (place === ROOT || place === SEPARATE))) &&
    !!agent.providerId &&
    !!agent.model

  const submit = () => {
    if (!canSubmit || !machine) return
    const body: Omit<DispatchInput, 'operationId'> = {
      prompt: prompt.trim(),
      place: inWorkspace
        ? { kind: 'workspace', nodeId, workspaceId: Number(place) }
        : { kind: 'root', nodeId, coordinatorChatId: project.coordinatorRef.chatId },
      worktree: inWorkspace && newWorktree ? 'new' : 'shared',
      ...(place === SEPARATE && { directory: 'new' }),
      assignee: { kind: 'provider', ...agent },
    }
    start({ body, remoteId: machine.remoteId })
  }

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className="flex items-center gap-2.5">
          <ProjectMark id={project.logicalProjectId} className="size-7" />
          <FormattedMessage id="thread.new.title" defaultMessage="New thread" />
        </DialogTitle>
        <DialogDescription className="break-words">
          <FormattedMessage
            id="thread.new.description"
            defaultMessage="Work in a separate chat and track progress in {project}."
            values={{ project: project.name }}
          />
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-1">
        <div className="space-y-1.5">
          <label htmlFor="new-thread-prompt" className={FIELD_LABEL}>
            <FormattedMessage id="thread.new.prompt" defaultMessage="Task" />
          </label>
          <Textarea
            id="new-thread-prompt"
            autoFocus={!phone}
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
            }}
            className="min-h-24"
            placeholder={intl.formatMessage({
              id: 'thread.new.promptPlaceholder',
              defaultMessage: 'Describe what this thread should do.',
            })}
          />
        </div>
        <FieldPanel>
          <ProjectMachineSelect
            machines={machines}
            nodeId={nodeId}
            onChange={changeMachine}
            disabled={saving}
            label={intl.formatMessage({ id: 'thread.new.runOn', defaultMessage: 'Run on' })}
          />
          {ready && (
            <>
              <SelectRow label={whereLabel}>
                <Select
                  key={nodeId}
                  value={place}
                  onValueChange={(value) => {
                    setPlace(value)
                    setNewWorktree(false)
                  }}
                >
                  <SelectTrigger aria-label={whereLabel} variant="row">
                    <SelectValue
                      placeholder={intl.formatMessage({ id: 'workspace.choose', defaultMessage: 'Choose a workspace' })}
                    />
                  </SelectTrigger>
                  <SelectContent position="popper" sideOffset={6}>
                    {nodeId === host && (
                      <SelectItem value={ROOT}>
                        <ProjectMark id={project.logicalProjectId} className="size-4" />
                        <FormattedMessage id="thread.new.projectFolder" defaultMessage="The project's own folder" />
                      </SelectItem>
                    )}
                    {nodeId === host && (
                      <SelectItem value={SEPARATE}>
                        <FormattedMessage id="thread.new.emptyFolder" defaultMessage="New empty folder" />
                      </SelectItem>
                    )}
                    {places.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        <FolderGit2 className="size-4" />
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SelectRow>
              {inWorkspace && (
                <FieldRow
                  htmlFor="new-thread-worktree"
                  label={<FormattedMessage id="thread.new.newWorktree" defaultMessage="In a new worktree" />}
                >
                  <Switch id="new-thread-worktree" checked={newWorktree} onCheckedChange={setNewWorktree} />
                </FieldRow>
              )}
              <ChatApiProvider key={nodeId} nodeId={machine?.remoteId}>
                <AgentModelPicker value={agent} onChange={setAgent} withEffort withMode />
              </ChatApiProvider>
            </>
          )}
        </FieldPanel>
        {!hostOnline || !machine?.online || !machine.repositoriesAvailable ? (
          <p className="text-xs text-status-warn">
            <FormattedMessage id="coordinator.error.offline" defaultMessage="The machine can't be reached right now." />
          </p>
        ) : machine.repositoriesPending ? (
          <Loading />
        ) : (
          !ready && (
            <p className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'thread.new.noWorkspace',
                defaultMessage: 'Link a repository with an available workspace on this machine in Context.',
              })}
            </p>
          )
        )}
      </div>
      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          disabled={!canSubmit}
          onClick={submit}
          data-testid="new-thread-submit"
        >
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="thread.new.submit" defaultMessage="Start thread" />
        </Button>
      </DialogFooter>
    </>
  )
}

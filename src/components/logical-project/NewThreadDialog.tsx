import { FIELD_LABEL, FIELD_SELECT, FIELD_TEXTAREA } from "@/components/ui/form-styles"
import { Loading } from "@/components/ui/load-state"
import { BotAvatar } from "@/components/icons/BotAvatar"
import { useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { FolderGit2, Loader2 } from "lucide-react"
import { toast } from "sonner"
import type { DispatchInput, LogicalProject } from "@shared/coordinators"
import { ProjectMark } from "@/components/coordinator/Identity"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { AgentModelPicker, defaultAgentModel, type AgentModelValue } from "@/components/coordinator/AgentModelPicker"
import { ChatApiProvider } from "@/lib/chat-api-context"
import { dispatchThread } from "@/lib/coordinator-dispatch"
import { projectHas, useProjectMachines, useProjectResources } from "@/lib/coordinator-machines"
import { coordinatorErrorMessage } from "@/lib/coordinator-queries"
import { ProjectMachineSelect } from "./ProjectMachineSelect"
import { cn } from "@/lib/utils"

const ROOT = "root"
const SEPARATE = "separate"
const AGENT = "agent"

/**
 * Overview → New thread: a piece of work the Project starts by itself, in its
 * own conversation. Where it runs is the Project's folder or a workspace of a
 * linked repository; who runs it is an agent and model, or a Bot of the Project.
 */
export function NewThreadDialog({ project, open, onClose, onStarted, remoteHost }: {
  remoteHost?: string
  project: LogicalProject
  open: boolean
  onClose: () => void
  onStarted: (chatId?: number, nodeId?: string) => void
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      {open && <NewThreadForm remoteHost={remoteHost} project={project} onClose={onClose} onStarted={onStarted} />}
    </Dialog>
  )
}

function NewThreadForm({ project, onClose, onStarted, remoteHost }: { remoteHost?: string; project: LogicalProject; onClose: () => void; onStarted: (chatId?: number, nodeId?: string) => void }) {
  const intl = useIntl()
  const host = project.coordinatorRef.nodeId
  const [nodeId, setNodeId] = useState(host)
  const machines = useProjectMachines(host, remoteHost)
  const hostOnline = !!machines.find(m => m.nodeId === host)?.online
  const machine = useProjectResources(machines.filter(m => m.nodeId === nodeId))[0]
  const linkedBots = machine?.botsAvailable ? machine.bots.filter(b => projectHas(project, { kind: "bot", nodeId, id: b.id })) : []
  const places = machine?.repositoriesAvailable ? machine.repositories
    .filter(repo => projectHas(project, { kind: "repository", nodeId, id: repo.id }))
    .flatMap(repo => repo.workspaces
      .filter(w => !w.missing && (w.originChatId == null || (nodeId === host && w.id === project.workspaceId)))
      .map(w => ({ id: String(w.id), label: repo.name + " / " + w.name }))) : []

  const [prompt, setPrompt] = useState("")
  const [selectedPlace, setPlace] = useState<string>()
  const homePlace = project.workspaceId == null ? ROOT : String(project.workspaceId)
  const place = selectedPlace ?? (nodeId === host ? homePlace : places[0]?.id ?? "")
  const [newWorktree, setNewWorktree] = useState(false)
  const [assignee, setAssignee] = useState<string>(AGENT)
  const [agent, setAgent] = useState<AgentModelValue>(() => remoteHost ? { providerId: "", model: "" } : defaultAgentModel())
  const [saving, setSaving] = useState(false)
  const inWorkspace = places.some(p => p.id === place)
  const changeMachine = (next: string) => {
    setNodeId(next)
    setPlace(undefined)
    setNewWorktree(false)
    setAssignee(AGENT)
    setAgent(machines.find(m => m.nodeId === next)?.remoteId ? { providerId: "", model: "" } : defaultAgentModel())
  }
  const canSubmit = prompt.trim().length > 0 && !saving && hostOnline && !!machine?.repositoriesAvailable && !machine.repositoriesPending &&
    (inWorkspace || (nodeId === host && (place === ROOT || place === SEPARATE))) &&
    (assignee === AGENT ? !!agent.providerId && !!agent.model : linkedBots.some(bot => String(bot.id) === assignee))

  const submit = async () => {
    if (!canSubmit || !machine) return
    setSaving(true)
    const body: Omit<DispatchInput, "operationId"> = {
      prompt: prompt.trim(),
      place: inWorkspace
        ? { kind: "workspace", nodeId, workspaceId: Number(place) }
        : { kind: "root", nodeId, coordinatorChatId: project.coordinatorRef.chatId },
      worktree: inWorkspace && newWorktree ? "new" : "shared",
      ...(place === SEPARATE && { directory: "new" }),
      assignee: assignee === AGENT
        ? { kind: "provider", providerId: agent.providerId, model: agent.model }
        : { kind: "bot", nodeId, botId: Number(assignee) },
    }
    try {
      const chat = await dispatchThread(project, body, remoteHost, machine.remoteId)
      onClose()
      onStarted(chat?.chatId, chat?.nodeId)
      if (!chat) toast.message(intl.formatMessage({ id: "thread.new.pending", defaultMessage: "Starting the thread. It shows in Overview once it runs." }))
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-[480px]" data-testid="new-thread-dialog">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2.5">
          <ProjectMark id={project.logicalProjectId} className="size-7" />
          <FormattedMessage id="thread.new.title" defaultMessage="New thread" />
        </DialogTitle>
        <DialogDescription className="break-words">
          <FormattedMessage id="thread.new.description" defaultMessage="Work in a separate chat and track progress in {project}." values={{ project: project.name }} />
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-1">
        <div className="space-y-1.5">
          <label htmlFor="new-thread-prompt" className={FIELD_LABEL}><FormattedMessage id="thread.new.prompt" defaultMessage="Task" /></label>
          <Textarea id="new-thread-prompt" autoFocus rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit() }}
            className={cn(FIELD_TEXTAREA, "min-h-24")}
            placeholder={intl.formatMessage({ id: "thread.new.promptPlaceholder", defaultMessage: "Describe what this thread should do." })} />
        </div>
        <ProjectMachineSelect machines={machines} nodeId={nodeId} onChange={changeMachine} disabled={saving}
          label={intl.formatMessage({ id: "thread.new.runOn", defaultMessage: "Run on" })} />
        {!hostOnline || !machine?.online || !machine.repositoriesAvailable ? (
          <p className="text-xs text-status-warn"><FormattedMessage id="coordinator.error.offline" defaultMessage="The machine can't be reached right now." /></p>
        ) : machine.repositoriesPending ? <Loading /> : nodeId !== host && !places.length ? (
          <p className="text-xs text-muted-foreground">{intl.formatMessage({ id: "thread.new.noWorkspace", defaultMessage: "Link a repository with an available workspace on this machine in Context." })}</p>
        ) : (<>
          <div className="space-y-1.5">
            <span className={FIELD_LABEL}><FormattedMessage id="thread.new.where" defaultMessage="Works in" /></span>
            <Select key={nodeId} value={place} onValueChange={value => { setPlace(value); setNewWorktree(false) }}>
              <SelectTrigger aria-label={intl.formatMessage({ id: "thread.new.where", defaultMessage: "Works in" })} size="sm" className={FIELD_SELECT}><SelectValue placeholder="Choose a workspace" /></SelectTrigger>
              <SelectContent position="popper" sideOffset={6}>
                {nodeId === host && <SelectItem value={ROOT}><ProjectMark id={project.logicalProjectId} className="size-4" /><FormattedMessage id="thread.new.projectFolder" defaultMessage="The project's own folder" /></SelectItem>}
                {nodeId === host && <SelectItem value={SEPARATE}><FormattedMessage id="thread.new.emptyFolder" defaultMessage="New empty folder" /></SelectItem>}
                {places.map((p) => <SelectItem key={p.id} value={String(p.id)}><FolderGit2 className="size-4" />{p.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {inWorkspace && (
              <label className="flex items-center justify-between gap-3 pt-1 text-sm text-foreground/85">
                <span><FormattedMessage id="thread.new.newWorktree" defaultMessage="In a new worktree" /></span>
                <Switch checked={newWorktree} onCheckedChange={setNewWorktree} />
              </label>
            )}
          </div>
          <div className="space-y-1.5">
            <span className={FIELD_LABEL}><FormattedMessage id="thread.new.who" defaultMessage="Runs with" /></span>
            {machine.botsPending && project.links.some(l => l.target.kind === "bot" && l.target.nodeId === nodeId) && <Loading className="justify-start py-1 text-xs" />}
            {(linkedBots.length > 0 || assignee !== AGENT) && (
              <Select value={assignee} onValueChange={setAssignee}>
                <SelectTrigger size="sm" className={FIELD_SELECT}><SelectValue /></SelectTrigger>
                <SelectContent position="popper" sideOffset={6}>
                  <SelectItem value={AGENT}><FormattedMessage id="thread.new.anAgent" defaultMessage="An agent and model" /></SelectItem>
                  {linkedBots.map((b) => <SelectItem key={b.id} value={String(b.id)}><BotAvatar bot={b} className="size-5" />{b.name}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            {assignee === AGENT && <ChatApiProvider key={nodeId} nodeId={machine.remoteId}>
              <AgentModelPicker value={agent} onChange={setAgent} />
            </ChatApiProvider>}
          </div>
        </>)}
      </div>
      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}><FormattedMessage id="common.cancel" defaultMessage="Cancel" /></Button>
        <Button size="sm" className="h-8 gap-1.5 rounded-full px-4" disabled={!canSubmit} onClick={() => void submit()} data-testid="new-thread-submit">
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="thread.new.submit" defaultMessage="Start thread" />
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

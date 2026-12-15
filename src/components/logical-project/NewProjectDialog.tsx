import { FIELD_LABEL, FIELD_SELECT, FIELD_SURFACE, FIELD_TEXTAREA } from "@/components/ui/form-styles"
import { useCallback, useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { ChevronRight, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { ProjectMark } from "@/components/coordinator/Identity"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { AgentModelPicker, defaultAgentModel, type AgentModelValue } from "@/components/coordinator/AgentModelPicker"
import { ChatApiProvider, useChatApi, useChatNodeId } from "@/lib/chat-api-context"
import { CreateOnMachine } from "@/components/coordinator/MachineTarget"
import { coordinatorErrorMessage, storeLogicalProject } from "@/lib/coordinator-queries"
import { moveChatOutOfWorkbench } from "@/lib/coordinator-navigation"
import { useNavigationStore } from "@/stores/navigation-store"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { cn } from "@/lib/utils"
import type { ResourceRef } from "@shared/coordinators"
import { RepositoryPicker } from "./RepositoryPicker"

/** Radix Select can't hold '' as a value. */
const PROJECT_FOLDER = "__project_folder__"

/**
 * New project, from the Projects page or the sidebar's +, or (with `fromChat`)
 * an ordinary chat that becomes the new Project's main chat: its history
 * carries over and its agent stays, so only the name is asked.
 */
type FromChat = { chatId: number; title: string; nodeId?: string }

export function NewProjectDialog({ open, onClose, fromChat, initial }: {
  open: boolean
  initial?: string
  onClose: () => void
  fromChat?: FromChat
}) {
  if (!open) return null
  const render = (nodeId?: string, machine?: string) => (
    <ChatApiProvider nodeId={nodeId}>
      <Dialog open onOpenChange={next => { if (!next) onClose() }}>
        <NewProjectForm onClose={onClose} fromChat={fromChat} machine={machine} />
      </Dialog>
    </ChatApiProvider>
  )
  if (fromChat) return render(fromChat.nodeId)
  return <CreateOnMachine initial={initial} onClose={onClose}>{render}</CreateOnMachine>
}

function NewProjectForm({ onClose, fromChat, machine }: { onClose: () => void; fromChat?: FromChat; machine?: string }) {
  const nodeId = useChatNodeId()
  const api = useChatApi()
  const intl = useIntl()
  const [logicalProjectId] = useState(() => crypto.randomUUID())
  const [name, setName] = useState(fromChat?.title ?? "")
  const [instructions, setInstructions] = useState("")
  const [repositories, setRepositories] = useState<ResourceRef[]>([])
  const [agent, setAgent] = useState<AgentModelValue>(() => nodeId ? { providerId: "", model: "" } : defaultAgentModel())
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const allRepositories = useProjectStore((s) => projectsOn(s, nodeId))
  const workspaces = allRepositories
    .filter((repo) => repositories.some(ref => ref.nodeId === (nodeId ?? "local") && ref.id === repo.id))
    .flatMap((repo) => repo.workspaces.filter((w) => w.originChatId == null).map((w) => ({ ...w, repoName: repo.name })))
  const onAgentChange = useCallback((value: AgentModelValue) => setAgent(value), [])

  const canSubmit = name.trim().length > 0 && (fromChat != null || (agent.providerId !== "" && agent.model !== "")) && !saving

  const submit = async () => {
    if (!canSubmit) return
    setSaving(true)
    try {
      const project = fromChat
        ? await api.logicalProjectFromChat({
          logicalProjectId, chatId: fromChat.chatId, name: name.trim(),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        })
        : await api.logicalProjectCreate({
          logicalProjectId, name: name.trim(), providerId: agent.providerId, model: agent.model,
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          ...(workspaceId != null && workspaces.some((w) => w.id === workspaceId) ? { workspaceId } : {}),
          // 'local': this machine resolves its own repository ids.
          repositories,
        })
      storeLogicalProject(project, nodeId)
      if (fromChat) moveChatOutOfWorkbench(fromChat.chatId, nodeId)
      useNavigationStore.getState().showMain({ kind: "project", nodeId, logicalProjectId: project.logicalProjectId })
      onClose()
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-[480px]" data-testid="new-project-dialog">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2.5">
          <ProjectMark id={logicalProjectId} className="size-7" />
          {fromChat
            ? <FormattedMessage id="project.fromChat.title" defaultMessage="Create project from chat" />
            : <FormattedMessage id="project.new.title" defaultMessage="New project" />}
          {machine && <span className="max-w-[45%] truncate text-xs font-normal text-muted-foreground">{machine}</span>}
        </DialogTitle>
        <DialogDescription>
          {fromChat
            ? <FormattedMessage id="project.fromChat.description" defaultMessage="This chat becomes the project's main chat. Its history and agent stay as they are." />
            : <FormattedMessage id="project.new.description" defaultMessage="Plan work in one chat and follow each thread in the overview." />}
        </DialogDescription>
      </DialogHeader>

      <form className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-1" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="space-y-1.5">
          <label htmlFor="new-project-name" className={FIELD_LABEL}><FormattedMessage id="project.form.name" defaultMessage="Name" /></label>
          <Input id="new-project-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} className={cn(FIELD_SURFACE, "h-8")}
            placeholder={intl.formatMessage({ id: "project.form.namePlaceholder", defaultMessage: "e.g. Operon" })} />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between">
            <label htmlFor="new-project-instructions" className={FIELD_LABEL}><FormattedMessage id="project.form.instructions" defaultMessage="Instructions" /></label>
            <span className="text-[11px] text-muted-foreground/70"><FormattedMessage id="common.optional" defaultMessage="Optional" /></span>
          </div>
          <Textarea id="new-project-instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={3}
            className={cn(FIELD_TEXTAREA, "min-h-20")}
            placeholder={intl.formatMessage({ id: "project.form.instructionsPlaceholder", defaultMessage: "What this project is about and how work should be done." })} />
        </div>
        {!fromChat && (
          <>
            <div className="space-y-1.5">
              <span className={FIELD_LABEL}><FormattedMessage id="project.form.repositories" defaultMessage="Repositories" /></span>
              <RepositoryPicker value={repositories} onChange={setRepositories} />
            </div>
            <div className="space-y-1.5">
              <span className={FIELD_LABEL}><FormattedMessage id="project.form.agentModel" defaultMessage="Agent / Model" /></span>
              <AgentModelPicker value={agent} onChange={onAgentChange} />
            </div>
            {workspaces.length > 0 && (
              <div>
                <button type="button" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen(!advancedOpen)}
                  className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  <ChevronRight className={cn("size-3.5 transition-transform", advancedOpen && "rotate-90")} />
                  <FormattedMessage id="project.form.advanced" defaultMessage="Advanced" />
                </button>
                {advancedOpen && (
                  <div className="mt-2 space-y-1.5">
                    <span className={FIELD_LABEL}><FormattedMessage id="project.form.workingDirectory" defaultMessage="Main chat works in" /></span>
                    <Select value={workspaceId == null ? PROJECT_FOLDER : String(workspaceId)}
                      onValueChange={(v) => setWorkspaceId(v === PROJECT_FOLDER ? null : Number(v))}>
                      <SelectTrigger size="sm" className={FIELD_SELECT}><SelectValue /></SelectTrigger>
                      <SelectContent position="popper" sideOffset={6}>
                        <SelectItem value={PROJECT_FOLDER}>
                          <FormattedMessage id="project.form.projectFolder" defaultMessage="The project's own folder" />
                        </SelectItem>
                        {workspaces.map((w) => (
                          <SelectItem key={w.id} value={String(w.id)}>{w.repoName} / {w.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <button type="submit" hidden />
      </form>

      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onClose}><FormattedMessage id="common.cancel" defaultMessage="Cancel" /></Button>
        <Button size="sm" variant="secondary" className="h-8 gap-1.5" disabled={!canSubmit} onClick={() => void submit()} data-testid="new-project-submit">
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="project.new.submit" defaultMessage="Create project" />
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

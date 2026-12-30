import { FieldPanel } from '@/components/ui/field'
import { FIELD_LABEL } from '@/components/ui/form-styles'
import { useCallback, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { ProjectMark } from '@/components/coordinator/Identity'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AgentModelPicker, defaultAgentModel, type AgentModelValue } from '@/components/coordinator/AgentModelPicker'
import { ChatApiProvider, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { CreateOnMachine } from '@/components/coordinator/MachineTarget'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { chatHistoryKeys } from '@/lib/chat-queries'
import { coordinatorErrorMessage, storeLogicalProject } from '@/lib/coordinator-queries'
import { queryClient } from '@/lib/query-client'
import { moveChatOutOfWorkbench } from '@/lib/coordinator-navigation'
import type { ProjectSourceChat } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import type { ResourceRef } from '@shared/coordinators'
import { RepositoryPicker } from './RepositoryPicker'

/**
 * New project, from the Projects page or the sidebar's +, or (with `fromChat`)
 * an ordinary chat that becomes the new Project's main chat: its history
 * carries over and its agent stays, so only the name is asked.
 */
export function NewProjectDialog({
  open,
  onClose,
  fromChat,
  initial,
}: {
  open: boolean
  initial?: string
  onClose: () => void
  fromChat?: ProjectSourceChat
}) {
  if (!open) return null
  const render = (nodeId?: string, machine?: string) => (
    <ChatApiProvider nodeId={nodeId}>
      <ResponsiveDialog
        open
        onClose={onClose}
        closeButton
        testId="new-project-dialog"
        className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-[480px]"
      >
        <NewProjectForm onClose={onClose} fromChat={fromChat} machine={machine} />
      </ResponsiveDialog>
    </ChatApiProvider>
  )
  if (fromChat) return render(fromChat.nodeId)
  return (
    <CreateOnMachine initial={initial} onClose={onClose}>
      {render}
    </CreateOnMachine>
  )
}

function NewProjectForm({
  onClose,
  fromChat,
  machine,
}: {
  onClose: () => void
  fromChat?: ProjectSourceChat
  machine?: string
}) {
  const nodeId = useChatNodeId()
  const api = useChatApi()
  const intl = useIntl()
  const phone = useIsMobileShell()
  const [logicalProjectId] = useState(() => crypto.randomUUID())
  const [name, setName] = useState(fromChat?.title ?? '')
  const [instructions, setInstructions] = useState('')
  const [repositories, setRepositories] = useState<ResourceRef[]>([])
  const [agent, setAgent] = useState<AgentModelValue>(() =>
    nodeId ? { providerId: '', model: '' } : defaultAgentModel(),
  )
  const [saving, setSaving] = useState(false)
  const onAgentChange = useCallback((value: AgentModelValue) => setAgent(value), [])

  const canSubmit =
    name.trim().length > 0 && (fromChat != null || (agent.providerId !== '' && agent.model !== '')) && !saving

  const submit = async () => {
    if (!canSubmit) return
    setSaving(true)
    try {
      const project = fromChat
        ? await api.logicalProjectFromChat({
            logicalProjectId,
            chatId: fromChat.chatId,
            name: name.trim(),
            ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          })
        : await api.logicalProjectCreate({
            logicalProjectId,
            name: name.trim(),
            providerId: agent.providerId,
            model: agent.model,
            ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
            // 'local': this machine resolves its own repository ids.
            repositories,
          })
      storeLogicalProject(project, nodeId)
      if (fromChat) {
        moveChatOutOfWorkbench(fromChat.chatId, nodeId)
        // It left its workspace: drop its row there and in Recent now, not at their next poll.
        void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.allLists() })
        void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.recent() })
      }
      useNavigationStore.getState().showMain({ kind: 'project', nodeId, logicalProjectId: project.logicalProjectId })
      onClose()
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className="flex items-center gap-2.5">
          <ProjectMark id={logicalProjectId} className="size-7" />
          {fromChat ? (
            <FormattedMessage id="project.fromChat.title" defaultMessage="Create project from chat" />
          ) : (
            <FormattedMessage id="project.new.title" defaultMessage="New project" />
          )}
          {machine && <span className="max-w-[45%] truncate text-xs font-normal text-muted-foreground">{machine}</span>}
        </DialogTitle>
        <DialogDescription>
          {fromChat ? (
            <FormattedMessage
              id="project.fromChat.description"
              defaultMessage="Keep this chat’s history and agent in a new project folder. Its repository stays linked."
            />
          ) : (
            <FormattedMessage
              id="project.new.description"
              defaultMessage="Plan work in one chat and follow each thread in the overview."
            />
          )}
        </DialogDescription>
      </DialogHeader>

      <form
        className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-1"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="space-y-1.5">
          <label htmlFor="new-project-name" className={FIELD_LABEL}>
            <FormattedMessage id="project.form.name" defaultMessage="Name" />
          </label>
          <Input
            id="new-project-name"
            autoFocus={!phone}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={intl.formatMessage({ id: 'project.form.namePlaceholder', defaultMessage: 'e.g. Operon' })}
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between">
            <label htmlFor="new-project-instructions" className={FIELD_LABEL}>
              <FormattedMessage id="project.form.instructions" defaultMessage="Instructions" />
            </label>
            <span className="text-[11px] text-muted-foreground">
              <FormattedMessage id="common.optional" defaultMessage="Optional" />
            </span>
          </div>
          <Textarea
            id="new-project-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={3}
            className="min-h-20"
            placeholder={intl.formatMessage({
              id: 'project.form.instructionsPlaceholder',
              defaultMessage: 'What this project is about and how the project chat should run it.',
            })}
          />
        </div>
        {!fromChat && (
          <>
            <div className="space-y-1.5">
              <span className={FIELD_LABEL}>
                <FormattedMessage id="project.form.repositories" defaultMessage="Repositories" />
              </span>
              <RepositoryPicker value={repositories} onChange={setRepositories} />
            </div>
            <FieldPanel>
              <AgentModelPicker value={agent} onChange={onAgentChange} />
            </FieldPanel>
          </>
        )}
        <button type="submit" hidden />
      </form>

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
          data-testid="new-project-submit"
        >
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          <FormattedMessage id="project.new.submit" defaultMessage="Create project" />
        </Button>
      </DialogFooter>
    </>
  )
}

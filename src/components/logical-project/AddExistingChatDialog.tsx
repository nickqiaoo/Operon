import { FieldPanel } from '@/components/ui/field'
import { useMemo, useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { LogicalProject } from '@shared/coordinators'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { AgentIcon } from '@/components/active/ActiveConversations'
import { useQuery } from '@tanstack/react-query'
import { apiOn } from '@/lib/chat-api-context'
import { useProjectMachines } from '@/lib/coordinator-machines'
import { ProjectMachineSelect } from './ProjectMachineSelect'
import { useChatHistoryList } from '@/lib/chat-queries'
import {
  coordinatorKeys,
  coordinatorErrorMessage,
  invalidateCoordinatorWork,
  storeLogicalProject,
  useLogicalProjects,
} from '@/lib/coordinator-queries'
import { fileCitationsToText } from '@/lib/file-citation'
import { useRelativeTime } from '@/hooks/useRelativeTime'

/**
 * Overview → Add existing chat: an ordinary chat on a paired machine joins the
 * Project. It stays where it is; the Project follows it from Overview. Chats
 * already in a Project, and every Project's main chat, are not offered.
 */
export function AddExistingChatDialog({
  project,
  open,
  onClose,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  open: boolean
  onClose: () => void
}) {
  return (
    <ResponsiveDialog
      open={open}
      onClose={onClose}
      closeButton
      flush
      testId="add-existing-chat-dialog"
      className="gap-3 p-0 sm:max-w-[480px]"
    >
      <AddExistingChat remoteHost={remoteHost} project={project} onClose={onClose} />
    </ResponsiveDialog>
  )
}

function AddExistingChat({
  project,
  onClose,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  onClose: () => void
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const machines = useProjectMachines(project.coordinatorRef.nodeId, remoteHost)
  const api = apiOn(remoteHost)
  const [nodeId, setNodeId] = useState(project.coordinatorRef.nodeId)
  const machine = machines.find((m) => m.nodeId === nodeId)
  const available = !!machine?.online && !!machines.find((m) => m.nodeId === project.coordinatorRef.nodeId)?.online
  const remoteId = machine ? machine.remoteId : nodeId
  const {
    items,
    isInitialLoading: isLoading,
    hasMore,
    loadMore,
    isLoadingMore,
  } = useChatHistoryList({
    nodeId: remoteId,
    workspaceId: undefined,
    tp: 'chat',
    pageSize: 100,
    staleTime: 0,
    enabled: available,
  })
  const remoteProjects = useQuery({
    queryKey: coordinatorKeys.projects(remoteId),
    queryFn: async () => (await apiOn(remoteId).logicalProjectList()).items,
    enabled: remoteId !== remoteHost && available,
    retry: false,
    staleTime: 10_000,
  })
  const attempts = useRef(new Map<string, string>())
  const { projects } = useLogicalProjects(remoteHost)
  const [adding, setAdding] = useState<number | null>(null)
  const taken = useMemo(() => {
    const ids = new Set<number>()
    for (const p of [...projects, project, ...(remoteId !== remoteHost ? (remoteProjects.data ?? []) : [])]) {
      if (p.coordinatorRef.nodeId === nodeId) ids.add(p.coordinatorRef.chatId)
      for (const link of p.links)
        if (link.target.kind === 'chat' && link.target.nodeId === nodeId) ids.add(link.target.id)
    }
    return ids
  }, [project, projects, remoteProjects.data, remoteId, remoteHost, nodeId])
  const candidates = items.filter((chat) => !taken.has(chat.id) && !chat.metadata?.workflowId && !chat.metadata?.runId)

  const add = async (chatId: number) => {
    if (!available || adding != null) return
    const key = nodeId + ':' + chatId
    const linkId = attempts.current.get(key) ?? crypto.randomUUID()
    attempts.current.set(key, linkId)
    setAdding(chatId)
    try {
      await api.logicalProjectLink(project.logicalProjectId, {
        linkId,
        target: { nodeId, kind: 'chat', id: chatId },
      })
      storeLogicalProject(await api.logicalProjectGet(project.logicalProjectId), remoteHost)
      void invalidateCoordinatorWork(project.coordinatorRef.chatId, remoteHost)
      onClose()
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    } finally {
      setAdding(null)
    }
  }

  return (
    <>
      <DialogHeader className="px-6 pt-6 text-left phone:pb-3 phone:pt-3">
        <DialogTitle>
          <FormattedMessage id="project.addChat.title" defaultMessage="Add existing chat" />
        </DialogTitle>
        <DialogDescription>
          <FormattedMessage
            id="project.addChat.description"
            defaultMessage="The chat stays where it is. {project} can follow it and pick up its results."
            values={{ project: project.name }}
          />
        </DialogDescription>
      </DialogHeader>
      {(machines.length > 1 || !machine) && (
        <div className="px-6">
          <FieldPanel>
            <ProjectMachineSelect
              machines={machines}
              nodeId={nodeId}
              onChange={setNodeId}
              disabled={adding != null}
              label={intl.formatMessage({ id: 'projects.column.machine', defaultMessage: 'Machine' })}
            />
          </FieldPanel>
        </div>
      )}
      {/* A fixed height on the phone, so the sheet doesn't jump as a search narrows the list. */}
      <Command key={nodeId} className="border-t border-border/40 bg-transparent phone:h-[65dvh] phone:shrink">
        <CommandInput
          placeholder={intl.formatMessage({ id: 'project.addChat.search', defaultMessage: 'Search chats…' })}
        />
        <CommandList className="max-h-80 phone:max-h-none phone:flex-1">
          <CommandEmpty>
            {!available
              ? intl.formatMessage({
                  id: 'coordinator.error.offline',
                  defaultMessage: "The machine can't be reached right now.",
                })
              : isLoading
                ? intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })
                : intl.formatMessage({ id: 'project.addChat.empty', defaultMessage: 'No chats to add.' })}
          </CommandEmpty>
          {candidates.map((chat) => {
            const title =
              fileCitationsToText(chat.title) ||
              intl.formatMessage({ id: 'sidebar.newChat', defaultMessage: 'New chat' })
            return (
              <CommandItem
                key={chat.id}
                value={`${title} ${chat.id}`}
                disabled={!available || adding != null}
                onSelect={() => void add(chat.id)}
              >
                <AgentIcon providerId={chat.providerId} group={null} ringClassName="ring-popover" />
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {relativeTime(chat.updatedAt, { compact: true })}
                </span>
              </CommandItem>
            )
          })}
        </CommandList>
      </Command>
      {hasMore && available && (
        <button
          type="button"
          disabled={isLoadingMore}
          className="pb-3 text-xs text-muted-foreground hover:text-foreground"
          onClick={loadMore}
        >
          <FormattedMessage id="inbox.loadMore" defaultMessage="Load more" />
        </button>
      )}
    </>
  )
}

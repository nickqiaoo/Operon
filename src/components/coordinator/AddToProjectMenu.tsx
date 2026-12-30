import { FolderKanban } from 'lucide-react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { apiOn } from '@/lib/chat-api-context'
import { coordinatorErrorMessage, storeLogicalProject, useLogicalProjects } from '@/lib/coordinator-queries'
import { useNavigationStore } from '@/stores/navigation-store'

/** "Add to project ▸", for a menu about one conversation. Nothing while its machine has no project. */
export function AddToProjectMenu({ chatId, nodeId }: { chatId: number; nodeId?: string }) {
  const intl = useIntl()
  const api = apiOn(nodeId)
  const { projects } = useLogicalProjects(nodeId)
  const live = projects.filter((p) => !p.archived)
  if (live.length === 0) return null

  const addTo = async (logicalProjectId: string) => {
    const project = live.find((p) => p.logicalProjectId === logicalProjectId)
    if (!project) return
    try {
      await api.logicalProjectLink(logicalProjectId, {
        linkId: crypto.randomUUID(),
        target: { nodeId: project.coordinatorRef.nodeId, kind: 'chat', id: chatId },
      })
      storeLogicalProject(await api.logicalProjectGet(logicalProjectId), nodeId)
      toast.success(
        intl.formatMessage({ id: 'project.addChat.done', defaultMessage: 'Added to {name}' }, { name: project.name }),
        {
          action: {
            label: intl.formatMessage({ id: 'project.open', defaultMessage: 'Open project' }),
            onClick: () => useNavigationStore.getState().showMain({ kind: 'project', nodeId, logicalProjectId }),
          },
        },
      )
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    }
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="chat-add-to-project">
        <FolderKanban className="size-4" />
        {intl.formatMessage({ id: 'project.addToProject', defaultMessage: 'Add to project' })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-56 overflow-y-auto">
        {live.map((p) => (
          <DropdownMenuItem key={p.logicalProjectId} onSelect={() => void addTo(p.logicalProjectId)}>
            <span className="truncate">{p.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

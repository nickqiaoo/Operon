import { useIntl } from 'react-intl'
import { CornerUpLeft, FolderKanban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { chatKey } from '@/lib/chat-ref'
import { useLogicalProjects } from '@/lib/coordinator-queries'
import { projectOfChat } from '@/lib/coordinator-navigation'
import { useCoordinatorUiStore, type ThreadOrigin } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'

const headerButton = 'h-7 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground'

function goTo(origin: ThreadOrigin): void {
  const nav = useNavigationStore.getState()
  if (origin.kind === 'project')
    nav.showMain({ kind: 'project', logicalProjectId: origin.logicalProjectId, nodeId: origin.nodeId })
  else nav.showMain({ kind: 'bot', botId: origin.botId, nodeId: origin.nodeId })
}

/**
 * Where a workbench chat belongs, in its header. A thread entered from a
 * Project or a Bot leads back there; a chat of a Project leads to it. Nothing
 * for a standalone chat: turning it into a Project is in its sidebar row's menu.
 */
export function ChatProjectControls({ chatId, nodeId }: { nodeId?: string; chatId: number }) {
  const intl = useIntl()
  const origin = useCoordinatorUiStore((s) => s.threadOrigins[chatKey({ chatId, nodeId })])
  const { projects } = useLogicalProjects(nodeId)
  const membership = projectOfChat(projects, chatId, nodeId)
  const back: ThreadOrigin | undefined =
    origin ??
    (membership
      ? {
          kind: 'project',
          nodeId,
          logicalProjectId: membership.project.logicalProjectId,
          title: membership.project.name,
        }
      : undefined)

  if (back) {
    const label = intl.formatMessage({ id: 'thread.backTo', defaultMessage: 'Back to {name}' }, { name: back.title })
    return (
      <Button
        variant="ghost"
        size="sm"
        data-testid="header-coordinator-origin"
        title={label}
        aria-label={label}
        className={headerButton}
        onClick={() => goTo(back)}
      >
        <CornerUpLeft className="size-3.5" />
        <span className="hidden max-w-40 truncate sm:inline">{back.title}</span>
      </Button>
    )
  }
  // A Project's own main chat opened here (from search): it lives on the Project's page.
  const owner = projects.find((p) => p.coordinatorRef.chatId === chatId)
  if (owner) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className={headerButton}
        data-testid="header-open-project"
        onClick={() =>
          useNavigationStore.getState().showMain({ kind: 'project', nodeId, logicalProjectId: owner.logicalProjectId })
        }
      >
        <FolderKanban className="size-3.5" />
        <span className="hidden sm:inline">
          {intl.formatMessage({ id: 'project.open', defaultMessage: 'Open project' })}
        </span>
      </Button>
    )
  }
  return null
}

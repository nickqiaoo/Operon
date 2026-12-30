import {
  Check,
  Copy,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  MessageSquare,
  Pin,
  PinOff,
  Settings,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { chatTabIndex } from '@/lib/active-conversations'
import { chatKey } from '@/lib/chat-ref'
import { projectOfChat } from '@/lib/coordinator-navigation'
import { useLogicalProjects } from '@/lib/coordinator-queries'
import { useInboxUnread } from '@/lib/inbox-queries'
import { openSettingsTab } from '@/lib/open-settings'
import { isMacPlatform } from '@/lib/shortcuts/accelerator'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useEditorStore } from '@/stores/editor-store'
import { useInboxStore } from '@/stores/inbox-store'
import { useNavigationStore } from '@/stores/navigation-store'
import type { Project } from '@/stores/project-store'
import { useStreamingStore } from '@/stores/streaming-store'

/** The right-click menus of the sidebar's rows (DESIGN.md X5). Each is mounted only while open. */

function PathItems({ path, local }: { path: string; local: boolean }) {
  const intl = useIntl()
  // Another machine's folder is not on this disk, and a browser cannot open one.
  const openInIde = local && __APP_TARGET__ !== 'web' ? window.electronAPI?.openInIde : undefined
  return (
    <>
      {openInIde && (
        <DropdownMenuItem onSelect={() => void openInIde({ app: 'finder', targetPath: path })}>
          <FolderOpen />
          {isMacPlatform()
            ? intl.formatMessage({ id: 'assistant.files.reveal', defaultMessage: 'Show in Finder' })
            : intl.formatMessage({ id: 'common.showInFolder', defaultMessage: 'Show in folder' })}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem
        onSelect={() => {
          navigator.clipboard.writeText(path).catch(() => {
            toast.error(intl.formatMessage({ id: 'common.copyFailed', defaultMessage: 'Could not copy' }))
          })
        }}
      >
        <Copy />
        {intl.formatMessage({ id: 'sidebar.menu.copyPath', defaultMessage: 'Copy path' })}
      </DropdownMenuItem>
    </>
  )
}

function NewChatItem({ onSelect }: { onSelect: () => void }) {
  const intl = useIntl()
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <SquarePen />
      {intl.formatMessage({ id: 'sidebar.newChat', defaultMessage: 'New chat' })}
    </DropdownMenuItem>
  )
}

export function RepositoryMenu({
  project,
  onNewChat,
  onTogglePin,
}: {
  project: Project
  onNewChat?: () => void
  onTogglePin: () => void
}) {
  const intl = useIntl()
  return (
    <>
      {onNewChat && <NewChatItem onSelect={onNewChat} />}
      <DropdownMenuItem onSelect={onTogglePin}>
        {project.pinnedAt != null ? <PinOff /> : <Pin />}
        {project.pinnedAt != null
          ? intl.formatMessage({ id: 'sidebar.menu.unpin', defaultMessage: 'Unpin' })
          : intl.formatMessage({ id: 'sidebar.menu.pinToTop', defaultMessage: 'Pin to top' })}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <PathItems path={project.rootPath} local />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => openSettingsTab(`repo:${project.id}`)}>
        <Settings />
        {intl.formatMessage({ id: 'sidebar.menu.repositorySettings', defaultMessage: 'Repository settings' })}
      </DropdownMenuItem>
    </>
  )
}

export function WorkspaceMenu({
  path,
  nodeId,
  onNewChat,
  onDelete,
}: {
  path: string
  nodeId?: string
  onNewChat?: () => void
  /** Absent for the repository's own checkout and on another machine. */
  onDelete?: () => void
}) {
  const intl = useIntl()
  return (
    <>
      {onNewChat && (
        <>
          <NewChatItem onSelect={onNewChat} />
          <DropdownMenuSeparator />
        </>
      )}
      <PathItems path={path} local={nodeId == null} />
      {onDelete && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            {intl.formatMessage({ id: 'workspace.deleteWorktree.confirm', defaultMessage: 'Delete worktree' })}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}

export function ChatMenu({
  chatId,
  nodeId,
  title,
  canStartProject,
  unread,
  onOpen,
}: {
  chatId: number
  nodeId?: string
  title: string
  /** An ordinary chat of the user's: a Bot's or an agent's own can't become a Project. */
  canStartProject: boolean
  unread: boolean
  onOpen: () => void
}) {
  const intl = useIntl()
  const { projects } = useLogicalProjects(nodeId)
  const project = projectOfChat(projects, chatId, nodeId)?.project
  const { data: notifications } = useInboxUnread()
  const markRead = () => {
    const tabId = chatTabIndex(useEditorStore.getState()).get(chatKey({ chatId, nodeId }))
    if (tabId) useStreamingStore.getState().clearUnseen([tabId])
    // The inbox is this machine's.
    const ids = nodeId ? [] : (notifications ?? []).filter((n) => n.chatId === chatId).map((n) => n.id)
    if (ids.length > 0) void useInboxStore.getState().markRead(ids)
  }
  return (
    <>
      <DropdownMenuItem onSelect={onOpen}>
        <MessageSquare />
        {intl.formatMessage({ id: 'sidebar.menu.openChat', defaultMessage: 'Open chat' })}
      </DropdownMenuItem>
      {unread && (
        <DropdownMenuItem onSelect={markRead}>
          <Check />
          {intl.formatMessage({ id: 'sidebar.menu.markRead', defaultMessage: 'Mark as read' })}
        </DropdownMenuItem>
      )}
      {project ? (
        <DropdownMenuItem
          onSelect={() =>
            useNavigationStore
              .getState()
              .showMain({ kind: 'project', nodeId, logicalProjectId: project.logicalProjectId })
          }
        >
          <FolderKanban />
          {intl.formatMessage({ id: 'project.open', defaultMessage: 'Open project' })}
        </DropdownMenuItem>
      ) : (
        canStartProject && (
          <DropdownMenuItem
            data-testid="chat-create-project"
            onSelect={() => useCoordinatorUiStore.getState().setProjectSourceChat({ chatId, nodeId, title })}
          >
            <FolderPlus />
            {intl.formatMessage({ id: 'project.fromChat.title', defaultMessage: 'Create project from chat' })}
          </DropdownMenuItem>
        )
      )}
    </>
  )
}

import { FolderPlus, SquarePen } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { toast } from 'sonner'
import { CommandKeys } from '@/components/app-shell/tabs/ShortcutBadge'
import { LogoImage } from '@/components/icons/LogoImage'
import { Button } from '@/components/ui/button'
import { useActiveWorkspace } from '@/hooks/useActiveWorkspace'
import { addRepositoryFromDisk, CAN_ADD_REPOSITORY } from '@/lib/add-repository'
import { useChatHistoryList, type ChatHistoryListItem } from '@/lib/chat-queries'
import { chatTabId } from '@/lib/chat-ref'
import { fileCitationsToText } from '@/lib/file-citation'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { startNewChat, startNewChatInWorkspace } from '@/lib/new-chat'
import { endpointLogo, providerLogo } from '@/lib/provider-logos'
import { mainWorkspaceOf } from '@/lib/workspace-actions'
import { useEditorStore } from '@/stores/editor-store'
import { useProjectStore } from '@/stores/project-store'
import { EmptyState } from '@/components/ui/empty-state'

const RECENT_CHATS = 5

/** What to call the place a chat runs in: the repository, or the worktree's own name. */
function usePlace() {
  const active = useActiveWorkspace()
  if (!active) return null
  const isMain = mainWorkspaceOf(active.project)?.id === active.workspace.id
  return { ...active, isMain, name: isMain ? active.project.name : active.workspace.name }
}

/** The workbench with no tab open: the ways on from here, and nothing that only says it is empty. */
export function WorkbenchEmpty() {
  const place = usePlace()
  const nodeId = useProjectStore((s) => s.activeNodeId ?? undefined)
  const projectsLoaded = useProjectStore((s) => s.projectsLoaded)
  const hasRepository = useProjectStore((s) => s.projects.length > 0) || place !== null

  // Not "no repository" yet: the list is still on its way.
  if (!projectsLoaded && !hasRepository) return <div className="h-full bg-background" />

  return (
    <div
      data-testid="workbench-empty"
      className="flex h-full flex-col items-center overflow-auto bg-background px-6 pb-6"
    >
      {/* Hung from a fixed point rather than centred, so the chats arriving below move nothing. */}
      <div className="min-h-6 shrink basis-1/4" aria-hidden />
      <div className="flex w-full max-w-sm shrink-0 flex-col items-center">
        {hasRepository ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              onClick={() =>
                void (place ? startNewChatInWorkspace(place.workspace.id, place.project.id, nodeId) : startNewChat())
              }
            >
              <SquarePen className="size-3.5" />
              <FormattedMessage id="sidebar.newChat" defaultMessage="New chat" />
              {/* The shortcut starts on the main checkout, so on a worktree it is not this button's. */}
              {(!place || place.isMain) && (
                <CommandKeys commandId="newChat" className="-mr-1 bg-transparent px-0.5 py-0" />
              )}
            </Button>
            {place && <RecentChats workspaceId={place.workspace.id} nodeId={nodeId} />}
          </>
        ) : (
          <EmptyState
            icon={FolderPlus}
            title={
              CAN_ADD_REPOSITORY ? (
                <FormattedMessage
                  id="workbench.empty.addRepository"
                  defaultMessage="Add a repository to start working with your agents"
                />
              ) : (
                <FormattedMessage
                  id="workbench.empty.addRepositoryWeb"
                  defaultMessage="Add a repository in Operon on your computer to start"
                />
              )
            }
            action={
              CAN_ADD_REPOSITORY && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-8 gap-1.5"
                  onClick={() => {
                    addRepositoryFromDisk().catch((error: unknown) => {
                      toast.error(error instanceof Error ? error.message : String(error))
                    })
                  }}
                >
                  <FolderPlus className="size-3.5" />
                  <FormattedMessage id="sidebar.addRepository" defaultMessage="Add repository" />
                </Button>
              )
            }
          />
        )}
      </div>
    </div>
  )
}

function RecentChats({ workspaceId, nodeId }: { workspaceId: number; nodeId?: string }) {
  const { items } = useChatHistoryList({ workspaceId, nodeId, tp: 'chat', pageSize: RECENT_CHATS })
  if (items.length === 0) return null
  return (
    <section className="mt-10 w-full animate-in fade-in duration-150">
      <h2 className="heading-section px-2 pb-1">
        <FormattedMessage id="workbench.empty.recent" defaultMessage="Recent" />
      </h2>
      {items.slice(0, RECENT_CHATS).map((chat) => (
        <RecentChatRow key={chat.id} chat={chat} nodeId={nodeId} />
      ))}
    </section>
  )
}

function RecentChatRow({ chat, nodeId }: { chat: ChatHistoryListItem; nodeId?: string }) {
  const relativeTime = useRelativeTime()
  const openChatTab = useEditorStore((s) => s.openChatTab)
  const title = fileCitationsToText(chat.title)
  return (
    <button
      type="button"
      title={title}
      onClick={() => openChatTab(chatTabId({ nodeId, chatId: chat.id }), chat.title, undefined, chat.providerId)}
      className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors hover:bg-row-hover"
    >
      <LogoImage logo={providerLogo(chat.providerId) ?? endpointLogo} className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {relativeTime(chat.updatedAt, { compact: true })}
      </span>
    </button>
  )
}

/** Above the composer of a chat not sent yet. */
export function DraftGreeting() {
  const place = usePlace()
  return (
    <div className="flex h-full items-center justify-center px-6">
      <h1 className="max-w-lg text-center text-xl font-semibold tracking-tight break-words">
        {place ? (
          <FormattedMessage
            id="workbench.draft.inPlace"
            defaultMessage="What should we work on in {name}?"
            values={{ name: place.name }}
          />
        ) : (
          <FormattedMessage id="workbench.draft.noPlace" defaultMessage="What should we work on?" />
        )}
      </h1>
    </div>
  )
}

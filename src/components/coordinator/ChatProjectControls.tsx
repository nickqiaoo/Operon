import { useState } from "react"
import { useIntl } from "react-intl"
import { CornerUpLeft, FolderKanban, FolderPlus, Plus } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NewProjectDialog } from "@/components/logical-project/NewProjectDialog"
import { apiOn } from "@/lib/chat-api-context"
import { chatKey } from "@/lib/chat-ref"
import { coordinatorErrorMessage, storeLogicalProject, useLogicalProjects } from "@/lib/coordinator-queries"
import { projectOfChat } from "@/lib/coordinator-navigation"
import { useCoordinatorUiStore, type ThreadOrigin } from "@/stores/coordinator-ui-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { useEditorStore } from "@/stores/editor-store"
import { chatIdOfTab } from "@/lib/active-conversations"
import { fileCitationsToText } from "@/lib/file-citation"

const headerButton = "h-7 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"

function goTo(origin: ThreadOrigin): void {
  const nav = useNavigationStore.getState()
  if (origin.kind === "project") nav.showMain({ kind: "project", logicalProjectId: origin.logicalProjectId, nodeId: origin.nodeId })
  else nav.showMain({ kind: "bot", botId: origin.botId, nodeId: origin.nodeId })
}

/**
 * Where a workbench chat belongs, in its header. A thread entered from a
 * Project or a Bot leads back there; a chat of a Project (a thread or one added
 * by hand) leads to it; a standalone chat offers to become a Project or join one.
 */
export function ChatProjectControls({ chatId, nodeId, isAgentChat }: {
  nodeId?: string
  chatId: number
  /** An agent's own conversation (tp 'subagent'): it can't start or join a Project. */
  isAgentChat: boolean
}) {
  const intl = useIntl()
  const origin = useCoordinatorUiStore((s) => s.threadOrigins[chatKey({ chatId, nodeId })])
  const api = apiOn(nodeId)
  const { projects } = useLogicalProjects(nodeId)
  const membership = projectOfChat(projects, chatId, nodeId)
  const [creating, setCreating] = useState(false)
  const title = useChatTitle(chatId, nodeId)
  const back: ThreadOrigin | undefined = origin
    ?? (membership ? { kind: "project", nodeId, logicalProjectId: membership.project.logicalProjectId, title: membership.project.name } : undefined)

  if (back) {
    const label = intl.formatMessage({ id: "thread.backTo", defaultMessage: "Back to {name}" }, { name: back.title })
    return (
      <Button variant="ghost" size="sm" data-testid="header-coordinator-origin" title={label} aria-label={label}
        className={headerButton} onClick={() => goTo(back)}>
        <CornerUpLeft className="size-3.5" />
        <span className="hidden max-w-40 truncate sm:inline">{back.title}</span>
      </Button>
    )
  }
  // A Project's own main chat opened here (from search): it lives on the Project's page.
  const owner = projects.find((p) => p.coordinatorRef.chatId === chatId)
  if (owner) {
    return (
      <Button variant="ghost" size="sm" className={headerButton} data-testid="header-open-project"
        onClick={() => useNavigationStore.getState().showMain({ kind: "project", nodeId, logicalProjectId: owner.logicalProjectId })}>
        <FolderKanban className="size-3.5" />
        <span className="hidden sm:inline">{intl.formatMessage({ id: "project.open", defaultMessage: "Open project" })}</span>
      </Button>
    )
  }
  if (isAgentChat) return null

  const live = projects.filter((p) => !p.archived)
  const addTo = async (logicalProjectId: string) => {
    const project = live.find((p) => p.logicalProjectId === logicalProjectId)
    if (!project) return
    try {
      await api.logicalProjectLink(logicalProjectId, {
        linkId: crypto.randomUUID(),
        target: { nodeId: project.coordinatorRef.nodeId, kind: "chat", id: chatId },
      })
      storeLogicalProject(await api.logicalProjectGet(logicalProjectId), nodeId)
      toast.success(intl.formatMessage({ id: "project.addChat.done", defaultMessage: "Added to {name}" }, { name: project.name }), {
        action: {
          label: intl.formatMessage({ id: "project.open", defaultMessage: "Open project" }),
          onClick: () => useNavigationStore.getState().showMain({ kind: "project", nodeId, logicalProjectId }),
        },
      })
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    }
  }
  const menuLabel = intl.formatMessage({ id: "project.chatMenu", defaultMessage: "Project" })
  return (
    <>
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} fromChat={{ chatId, title, nodeId }} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className={headerButton} data-testid="header-project-menu" title={menuLabel} aria-label={menuLabel}>
            <FolderPlus className="size-3.5" />
            <span className="hidden sm:inline">{menuLabel}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onSelect={() => setCreating(true)} data-testid="chat-create-project">
            <Plus className="size-4" />
            {intl.formatMessage({ id: "project.fromChat.title", defaultMessage: "Create project from chat" })}
          </DropdownMenuItem>
          {live.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid="chat-add-to-project">
                  <FolderKanban className="size-4" />
                  {intl.formatMessage({ id: "project.addToProject", defaultMessage: "Add to project" })}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-72 w-56 overflow-y-auto">
                  {live.map((p) => (
                    <DropdownMenuItem key={p.logicalProjectId} onSelect={() => void addTo(p.logicalProjectId)}>
                      <span className="truncate">{p.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/** The chat's title as its tab shows it. */
function useChatTitle(chatId: number, nodeId?: string): string {
  return useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.type === "chat" && t.nodeId === nodeId && chatIdOfTab(t) === chatId)
    return fileCitationsToText(tab?.title ?? "")
  })
}

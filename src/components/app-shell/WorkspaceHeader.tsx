import { memo, useCallback, useMemo, useState } from 'react'
import { CornerUpLeft, Trash2 } from 'lucide-react'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { SessionPanelToggle } from '@/components/app-shell/TopBarControls'
import { TopBarControlsReserve } from '@/components/app-shell/TopBarControlsReserve'
import { ChatHistoryButton, EditorTabs } from '@/components/editor/EditorTabs'
import { WorkspaceTaskButton } from '@/components/editor/WorkspaceTaskButton'
import { DeleteWorktreeDialog } from '@/components/project/DeleteWorktreeDialog'
import { Button } from '@/components/ui/button'
import { useActiveWorkspace } from '@/hooks/useActiveWorkspace'
import { openParentChat, useChatParent } from '@/hooks/useChatChildren'
import { chatIdOfTab } from '@/lib/active-conversations'
import { fileCitationsToText } from '@/lib/file-citation'
import { TERMINAL_CLI_LAUNCH } from '@/lib/terminal-clis'
import { rememberChatProvider } from '@/lib/new-chat'
import { useEditorStore } from '@/stores/editor-store'
import { useProjectStore } from '@/stores/project-store'
import { ChatProjectControls } from '@/components/coordinator/ChatProjectControls'
import { chatKey } from '@/lib/chat-ref'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useLogicalProjects } from '@/lib/coordinator-queries'
import { projectOfChat } from '@/lib/coordinator-navigation'
import { FormattedMessage, useIntl } from 'react-intl'

/**
 * The workspace header slot of SpecPage: breadcrumbs row + editor tab strip.
 * A Spec swaps this out for its own header; see SpecPage.
 */
export const WorkspaceHeader = memo(function WorkspaceHeader() {
  // The current workspace's machine: ids repeat across machines.
  const activeNodeId = useProjectStore((state) => state.activeNodeId)
  const intl = useIntl()
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const tabs = useEditorStore((state) => state.tabs)
  const activeTabId = useEditorStore((state) => state.activeTabId)
  const setActiveTab = useEditorStore((state) => state.setActiveTab)
  const closeTab = useEditorStore((state) => state.closeTab)
  const createChatTab = useEditorStore((state) => state.createChatTab)
  const createTerminalTab = useEditorStore((state) => state.createTerminalTab)
  const openChatTab = useEditorStore((state) => state.openChatTab)

  const activeWorkspaceInfo = useActiveWorkspace()

  // The editor tab strip never shows side chats — they belong to the right-panel
  // tab that opened them.
  const editorStripTabs = useMemo(() => tabs.filter((tab) => !tab.isSideChat), [tabs])

  const handleProviderSelected = useCallback(
    (providerId: string) => {
      rememberChatProvider(providerId)
      createChatTab(providerId, 'Chat')
    },
    [createChatTab],
  )

  const worktreePath = activeWorkspaceInfo?.workspace.worktreePath
  const handleNewTerminal = useCallback(
    (providerId: string, label: string) => {
      const launch = TERMINAL_CLI_LAUNCH[providerId]
      if (!launch) return
      createTerminalTab({ providerId, launch, cwd: worktreePath, title: label })
    },
    [createTerminalTab, worktreePath],
  )

  const isDispatchedLocalWorkspace =
    activeNodeId == null && activeWorkspaceInfo != null && activeWorkspaceInfo.workspace.originChatId != null

  const activeTab = useMemo(() => tabs.find((tab) => tab.id === activeTabId), [tabs, activeTabId])
  const activeChatId = activeTab?.type === 'chat' ? chatIdOfTab(activeTab) : undefined
  const activeTabNodeId = activeTab?.nodeId ?? activeNodeId ?? undefined
  const parentChat = useChatParent(activeChatId, activeTabNodeId)
  const parentTitle = parentChat
    ? fileCitationsToText(parentChat.title) ||
      intl.formatMessage({ id: 'chat.parent.untitled', defaultMessage: 'Parent conversation' })
    : null
  // A Project origin replaces Parent, including for a thread on a paired machine.
  const { projects: logicalProjects } = useLogicalProjects()
  const hasOrigin = useCoordinatorUiStore(
    (s) => activeChatId != null && s.threadOrigins[chatKey({ chatId: activeChatId, nodeId: activeTabNodeId })] != null,
  )
  const inProject =
    hasOrigin || (activeChatId != null && projectOfChat(logicalProjects, activeChatId, activeTabNodeId) != null)

  return (
    <>
      {/* The header reserves room for the persistent panel controls at the window edge. */}
      <div className="drag-region h-10 flex items-center bg-background shrink-0">
        <TitlebarRow className="flex flex-1 min-w-0 items-center gap-2 pr-4 text-xs text-muted-foreground font-normal">
          {/* Both names truncate: without it the workspace pill wraps
              onto a second line, outgrows the h-10 row and collides with
              whatever sits to its right. The project name gives way first
              — the workspace is the more specific half of the crumb.
              The workspace pill is also capped (max-w-44): a long branch-
              style name would otherwise eat the room the usage bar needs. */}
          <span className="min-w-0 shrink truncate hover:text-tint transition-colors cursor-pointer no-drag">
            {activeWorkspaceInfo ? activeWorkspaceInfo.project.name : 'Operon'}
          </span>
          {activeWorkspaceInfo && (
            <>
              <span className="shrink-0 text-muted-foreground/70">›</span>
              <span
                className="min-w-0 max-w-44 shrink-[0.5] truncate hover:text-foreground/90 transition-colors cursor-pointer no-drag bg-muted/50 px-1.5 py-0.5 rounded-md text-xs"
                title={activeWorkspaceInfo.workspace.name}
              >
                {activeWorkspaceInfo.workspace.name}
              </span>
              {isDispatchedLocalWorkspace && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="header-delete-worktree"
                  onClick={() => setDeleteDialogOpen(true)}
                  title={intl.formatMessage({
                    id: 'workspace.deleteWorktree.action',
                    defaultMessage: 'Delete worktree',
                  })}
                  aria-label={intl.formatMessage(
                    { id: 'workspace.deleteWorktree.named', defaultMessage: 'Delete worktree {name}' },
                    { name: activeWorkspaceInfo.workspace.name },
                  )}
                  className="no-drag h-6 shrink-0 gap-1 rounded-md px-1.5 text-[11px] font-normal text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3" strokeWidth={1.75} />
                  <span className="hidden sm:inline">
                    <FormattedMessage id="workspace.deleteWorktree.action" defaultMessage="Delete worktree" />
                  </span>
                </Button>
              )}
            </>
          )}
        </TitlebarRow>
        {/* Workspace-wide, so they sit with the titlebar controls rather than
            on the tab strip (which has no buttons until a tab is open). Refresh,
            Session and the panel toggles read as one row of 24px buttons 2px
            apart (as in the right panel's strip). */}
        <div className="no-drag mr-0.5 flex shrink-0 items-center gap-0.5">
          {activeChatId != null && activeTab?.type === 'chat' && (
            <ChatProjectControls
              nodeId={activeTabNodeId}
              chatId={activeChatId}
              isAgentChat={activeTab.isSubAgent === true || parentChat != null}
            />
          )}
          {parentChat && !inProject && (
            <Button
              variant="ghost"
              size="sm"
              data-testid="header-parent-chat"
              title={intl.formatMessage(
                { id: 'chat.parent.return', defaultMessage: 'Return to parent: {title}' },
                { title: parentTitle },
              )}
              aria-label={intl.formatMessage(
                { id: 'chat.parent.return', defaultMessage: 'Return to parent: {title}' },
                { title: parentTitle },
              )}
              className="h-7 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={() => void openParentChat(parentChat, activeTabNodeId)}
            >
              <CornerUpLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                <FormattedMessage id="chat.parent.short" defaultMessage="Parent" />
              </span>
            </Button>
          )}
          <WorkspaceTaskButton />
          <ChatHistoryButton onOpenChat={openChatTab} />
        </div>
        <SessionPanelToggle className="mr-0.5" />
        <TopBarControlsReserve closed={58} open={6} />
      </div>

      <EditorTabs
        tabs={editorStripTabs}
        activeTabId={activeTabId}
        onSelectTab={setActiveTab}
        onCloseTab={closeTab}
        onNewChat={handleProviderSelected}
        onNewTerminal={handleNewTerminal}
      />
      <DeleteWorktreeDialog
        target={deleteDialogOpen && isDispatchedLocalWorkspace ? activeWorkspaceInfo : null}
        onClose={() => setDeleteDialogOpen(false)}
      />
    </>
  )
})

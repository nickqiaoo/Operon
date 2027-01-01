import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { installBrowserUseBridge } from '@/components/browser/browser-use-bridge'
import { cn } from '@/lib/utils'
import { createPortal } from 'react-dom'
import { Z_FULL_PAGE } from '@/lib/z-index'
import { AnnotationEditorHost } from '@/components/browser/AnnotationEditorHost'

import { AppSidebar } from '@/components/app-shell/AppSidebar'
import { KeepAliveView } from '@/components/app-shell/KeepAliveView'
import { DeviceRequestHost, MachineDeviceRequestHost } from '@/components/app-shell/DeviceRequestDialog'
import { ThemeHost } from '@/components/app-shell/ThemeHost'
import { TopBarControls } from '@/components/app-shell/TopBarControls'
import { WorkspaceHeader } from '@/components/app-shell/WorkspaceHeader'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { DraftGreeting, WorkbenchEmpty } from '@/components/editor/WorkbenchEmpty'
import { TerminalTab } from '@/components/app-shell/content/TerminalTab'
import { AppShell } from '@/components/app-shell/AppShell'
import { useGlobalShortcuts } from '@/lib/shortcuts/useGlobalShortcuts'
import { useAppLinks } from '@/lib/mcp-app-navigation'
import { SpecPage } from '@/components/spec/SpecPage'
import { CoordinatorPanelProvider } from '@/components/coordinator/CoordinatorPanels'
import { BotsPage } from '@/components/bot/BotsPage'
import { WorkspaceApiProvider } from '@/components/app-shell/WorkspaceApiProvider'
import { botOfHomeChat, projectOfMainChat } from '@/lib/coordinator-queries'
import { pullOfReviewChat } from '@/lib/code-review-queries'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { useOpenWorkspaceSessions } from '@/hooks/useOpenWorkspaceSessions'
import { useUpdateNotifications } from '@/hooks/useUpdateNotifications'
import { useBotInputAlerts } from '@/hooks/useBotInputAlerts'
import { openChatDestination } from '@/lib/active-focus'
import { toast } from 'sonner'
import { reviewPendingChat } from '@/lib/bot-input'
import { useTrayCommands } from '@/hooks/useTrayCommands'
import { useBackForwardNavigation } from '@/hooks/useBackForwardNavigation'
import { useInboxStream } from '@/hooks/useInboxStream'
import { useTaskStream } from '@/hooks/useTaskStream'
import { useProjectTreeStream } from '@/hooks/useProjectTreeStream'
import { useNativePushNotifications, type PushTarget } from '@/hooks/useNativePushNotifications'
import type { Notification } from '@/types/notification'
import { useEditorStore } from '@/stores/editor-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { isDraftChatTab, useOpeningChatStore } from '@/lib/new-chat'
import { useStreamingStore } from '@/stores/streaming-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore, type FullPage, type FullPageKind } from '@/stores/navigation-store'
import { DESKTOP_WORKSPACE_SYNC, useWorkspaceStoreSync } from '@/stores/workspace-sync'
import { trackEvent, syncAnalyticsIdentity, setAnalyticsScreen } from '@/lib/analytics'
import { api } from '@/lib/api'
import { lazyPage, preloadPages } from '@/lib/lazy-page'
import { useTaskNavigationHandler, type TaskNavigationRequest } from '@/lib/task-navigation'
import { observeIosKeyboard } from '@/lib/ios-keyboard'
import { nativePlatform } from '@/lib/native'
import type { SpecChatRef } from '@shared/spec'
import { localChat, workspaceBucketKey } from '@/lib/chat-ref'

// Pages you go to. The workbench itself is loaded with the app, and so is BotsPage:
// the sidebar opens its form.
const SettingsPage = lazyPage(() => import('@/components/settings/SettingsPage').then((m) => m.SettingsPage))
const CronjobPage = lazyPage(() => import('@/components/cronjob/CronjobPage').then((m) => m.CronjobPage))
const AppsView = lazyPage(() => import('@/components/mcp-apps/AppsNav').then((m) => m.AppsView))
const PluginsPage = lazyPage(() => import('@/components/plugins/PluginsPage').then((m) => m.PluginsPage))
const BoardPage = lazyPage(() => import('@/components/channel/BoardPage').then((m) => m.BoardPage))
const ProjectsPage = lazyPage(() => import('@/components/logical-project/ProjectsPage').then((m) => m.ProjectsPage))
const LogicalProjectPage = lazyPage(() =>
  import('@/components/logical-project/LogicalProjectPage').then((m) => m.LogicalProjectPage),
)
const BotHomePage = lazyPage(() => import('@/components/bot/BotHomePage').then((m) => m.BotHomePage))
const CodeReviewPage = lazyPage(() => import('@/components/code-review/CodeReviewPage').then((m) => m.CodeReviewPage))

/** One element, so passing it does not re-render every mounted chat. */
const DRAFT_GREETING = <DraftGreeting />

/** Full-screen pages in the order they are rendered; which is on top comes from the stack, by z-index. */
const FULL_PAGE_ORDER: readonly FullPageKind[] = ['settings']
/** Analytics names for overlays. */
const FULL_PAGE_ANALYTICS = { settings: 'settings' } as const satisfies Record<FullPageKind, string>

/**
 * A workspace a task dispatch just provisioned is not in the cached tree yet:
 * reload, then read the *fresh* state to locate and activate it. Resolves false
 * when the workspace does not exist.
 */
async function reloadAndActivateWorkspace(workspaceId: number, nodeId?: string): Promise<boolean> {
  const store = useProjectStore.getState()
  if (nodeId) await store.loadRemoteProjects(nodeId)
  else await store.loadProjects()
  const project = projectsOn(useProjectStore.getState(), nodeId).find((item) =>
    item.workspaces.some((workspace) => workspace.id === workspaceId),
  )
  if (!project) return false
  store.setActiveWorkspace(workspaceId, project.id, nodeId)
  return true
}

const logOpenWorkspaceError = (error: unknown) => console.error('Could not open workspace:', error)

export default function App() {
  useAppLinks()
  useTaskStream()
  useProjectTreeStream()
  useWorkspaceStoreSync(DESKTOP_WORKSPACE_SYNC)
  useEffect(preloadPages, [])
  const iosWorkbench = nativePlatform() === 'ios'

  useEffect(() => {
    if (!iosWorkbench) return
    const root = document.documentElement
    const stopObservingKeyboard = observeIosKeyboard((height) => {
      root.style.setProperty('--keyboard-height', `${height}px`)
    })
    return () => {
      stopObservingKeyboard()
      root.style.removeProperty('--keyboard-height')
    }
  }, [iosWorkbench])
  // Where the shell is: see navigation-store.ts.
  const mainView = useNavigationStore((s) => s.main)
  const pages = useNavigationStore((s) => s.pages)
  const visited = useNavigationStore((s) => s.visited)
  const lastBoardView = useNavigationStore((s) => s.lastBoardView)
  const boardTaskId = useNavigationStore((s) => s.boardTaskId)
  const showMain = useNavigationStore((s) => s.showMain)
  const showWorkbench = useNavigationStore((s) => s.showWorkbench)
  const openTask = useNavigationStore((s) => s.openTask)
  const clearBoardTask = useNavigationStore((s) => s.clearBoardTask)
  const requestChatLatest = useNavigationStore((s) => s.requestChatLatest)
  const closePage = useNavigationStore((s) => s.closePage)
  const isPageOpen = pages.length > 0
  const workbenchActive = mainView.kind === 'workbench' || mainView.kind === 'spec'

  const shellActive = workbenchActive || mainView.kind === 'project' || mainView.kind === 'bot'

  // Chats a Spec showed stay mounted across workspace switches (see allChatTabs).
  const [specChatIds, setSpecChatIds] = useState<ReadonlySet<string>>(() => new Set())
  const openSpec = useCallback(
    (taskId: number, projectId: number) => {
      const currentTabId = useEditorStore.getState().activeTabId
      if (currentTabId)
        setSpecChatIds((previous) => (previous.has(currentTabId) ? previous : new Set([...previous, currentTabId])))
      showMain({ kind: 'spec', taskId, projectId })
    },
    [showMain],
  )
  const tabs = useEditorStore((state) => state.tabs)
  const activeTabId = useEditorStore((state) => state.activeTabId)
  const openChatTab = useEditorStore((state) => state.openChatTab)
  const setTabChatId = useEditorStore((state) => state.setTabChatId)
  const workspaceStates = useEditorStore((state) => state.workspaceStates)
  const currentWorkspaceId = useEditorStore((state) => state.currentWorkspaceId)
  const currentNodeId = useEditorStore((state) => state.currentNodeId)
  // A new chat on its way here (asking another machine for its agents): say so
  // rather than flash the empty workbench before the tab opens.
  const openingChatHere = useOpeningChatStore(
    (s) => s.pending && s.workspaceId === currentWorkspaceId && s.nodeId === currentNodeId,
  )

  const loadProjects = useProjectStore((state) => state.loadProjects)
  const setActiveWorkspace = useProjectStore((state) => state.setActiveWorkspace)

  const specFocusedTabId = useRef<string | null>(null)
  const openWorkspace = useCallback(
    (workspaceId: number) => {
      void reloadAndActivateWorkspace(workspaceId)
        .then((found) => {
          if (found) showWorkbench()
        })
        .catch(logOpenWorkspaceError)
    },
    [showWorkbench],
  )
  const focusSpecWorkspace = useCallback(
    (workspaceId: number | null, projectId: number) => {
      setActiveWorkspace(workspaceId, projectId)
      specFocusedTabId.current = useEditorStore.getState().activeTabId
    },
    [setActiveWorkspace],
  )
  const focusSpecChat = useCallback(
    (chat: SpecChatRef, projectId: number) => {
      focusSpecWorkspace(chat.workspaceId, projectId)
      const tabId = openChatTab(
        `chat:${chat.chatId}`,
        chat.title,
        undefined,
        chat.providerId ?? undefined,
        chat.subAgent || undefined,
      )
      setTabChatId(tabId, chat.chatId)
      specFocusedTabId.current = tabId
      setSpecChatIds((previous) => (previous.has(tabId) ? previous : new Set([...previous, tabId])))
    },
    [focusSpecWorkspace, openChatTab, setTabChatId],
  )
  // Switching to a tab from anywhere (Inbox, a card, a shortcut) means the
  // editor is wanted back, so it replaces the Assistant / Board view.
  const lastActiveTabIdRef = useRef(activeTabId)
  useEffect(() => {
    if (lastActiveTabIdRef.current === activeTabId) return
    const previousTabId = lastActiveTabIdRef.current
    lastActiveTabIdRef.current = activeTabId
    // The tab left because its chat moved to a Project page (see
    // moveChatOutOfWorkbench), not because the user picked another one.
    if (useEditorStore.getState().tabs.some((tab) => tab.id === previousTabId && tab.isSideChat)) return
    const { main } = useNavigationStore.getState()
    if (main.kind !== 'spec' || activeTabId !== specFocusedTabId.current) showWorkbench()
  }, [activeTabId, showWorkbench])

  // Keep the global inbox stream live for the whole session so the bell badge
  // updates even when the relevant chat/task tab is unmounted.
  useInboxStream()
  useBotInputAlerts()

  /**
   * Open a conversation in its workspace's editor: from the Inbox, or a card in the assistant.
   * `subAgent`: it is an agent's conversation (tp 'subagent'), which keeps the model it was given.
   */
  const openChat = useCallback(
    (target: { chatId: number; workspaceId?: number; title?: string; subAgent?: boolean }) => {
      // A Project's or a Bot's main chat lives on its page, never in a tab.
      const project = projectOfMainChat(target.chatId)
      if (project) {
        showMain({ kind: 'project', logicalProjectId: project.logicalProjectId })
        return
      }
      const botId = botOfHomeChat(target.chatId)
      if (botId != null) {
        showMain({ kind: 'bot', botId })
        return
      }
      const pull = pullOfReviewChat(target.chatId)
      if (pull) {
        const { assistant, setAssistant } = useCodeReviewStore.getState()
        if (assistant === 'closed') setAssistant('floating')
        showMain({ kind: 'code-review', url: pull })
        return
      }
      showWorkbench()
      // A chat already open lands on that tab, wherever it is. The workspace a notification
      // or card names is the one its turn ran in, which need not be the bucket the tab sits
      // in; switching there first and opening by id made a second tab for the same chat.
      // These targets (notifications, cards) are this machine's chats.
      const existing = useEditorStore.getState().findChatTab(localChat(target.chatId))
      const workspaceId = existing ? existing.workspaceId : (target.workspaceId ?? null)
      const editor = useEditorStore.getState()
      const switchWorkspace = existing
        ? existing.workspaceId !== editor.currentWorkspaceId || editor.currentNodeId != null
        : // Not open, and no workspace named: still leave another machine's workspace,
          // whose tabs all show that machine's chats.
          workspaceId != null || editor.currentNodeId != null
      if (switchWorkspace) {
        const project =
          workspaceId == null
            ? undefined
            : useProjectStore.getState().projects.find((p) => p.workspaces.some((w) => w.id === workspaceId))
        // The editor's bucket follows synchronously (workspace-sync.ts), so the
        // tab below opens in the destination workspace.
        setActiveWorkspace(workspaceId, project?.id)
      }
      const tabId = openChatTab(
        existing?.tabId ?? `chat:${target.chatId}`,
        target.title,
        undefined,
        undefined,
        target.subAgent || undefined,
      )
      setTabChatId(tabId, target.chatId)
    },
    [setActiveWorkspace, openChatTab, setTabChatId, showWorkbench, showMain],
  )

  // Deep-link from an inbox notification to its source (task board / workspace chat).
  const handleOpenNotification = useCallback(
    (n: Notification | PushTarget) => {
      if (
        n.kind === 'chat_needs_input' &&
        n.chatId != null &&
        reviewPendingChat(n.chatId, 'nodeId' in n ? n.nodeId : undefined)
      )
        return
      if (n.kind === 'bot_message' && 'agentId' in n && n.agentId != null) {
        showMain({ kind: 'bot', botId: n.agentId })
        return
      }
      // Legacy notifications have no Bot identity. Never route them to a pinned Bot.
      if (n.kind === 'assistant_message' || n.kind === 'assistant_approval') {
        showMain({ kind: 'bots' })
        return
      }
      if (n.taskId != null) {
        openTask(n.taskId)
        return
      }
      const chatId = n.chatId
      if (chatId == null) return showWorkbench()
      const nodeId = 'nodeId' in n ? n.nodeId : undefined
      void openChatDestination(
        { chatId, nodeId, workspaceId: n.workspaceId ?? null, title: n.title ?? 'Chat' },
        (workspaceId) => {
          requestChatLatest(chatId)
          openChat({ chatId, workspaceId: workspaceId ?? undefined, title: n.title })
        },
        n.workspaceId,
      ).catch(() => toast.error('Could not open this conversation.'))
    },
    [openChat, openTask, requestChatLatest, showMain, showWorkbench],
  )
  useNativePushNotifications(handleOpenNotification)

  // Reopening the active tab does not trigger the tab-change effect.
  const openChatFromPage = useCallback(
    (chatId: number, title?: string, providerId?: string) => {
      const tabId = `chat:${chatId}`
      openChatTab(tabId, title, undefined, providerId)
      setTabChatId(tabId, chatId)
      showWorkbench()
    },
    [showWorkbench, openChatTab, setTabChatId],
  )

  // Browser Use: let the main-process IAB backend open/close browser tabs.
  // The tabs store only exists here, so main has to ask us. See
  // src/components/browser/browser-use-bridge.ts.
  useEffect(() => installBrowserUseBridge(), [])

  // Every keyboard shortcut in the app, dispatched from one command table
  // (src/lib/shortcuts/commands.ts) so Settings → Keyboard shortcuts can rebind
  // them. Panel toggles, new-tab shortcuts and ⌘W all live there.
  useGlobalShortcuts()
  // Back / Forward: the titlebar buttons, ⌘[ / ⌘] and the mouse's side buttons.
  useBackForwardNavigation()

  const activeTab = useMemo(() => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0], [tabs, activeTabId])

  // Side chats render inside their right-panel tab, not here.
  const currentChatTabs = useMemo(() => tabs.filter((t) => t.type === 'chat' && !t.isSideChat), [tabs])
  const currentChatTabIds = useMemo(() => new Set(currentChatTabs.map((t) => t.id)), [currentChatTabs])
  // Only chats streaming in *other* workspaces change what is mounted below.
  // Selecting them as a string key keeps the open chat starting or finishing a
  // turn from re-rendering the whole shell (~35ms in dev, right as the reply ends).
  const backgroundStreamingKey = useStreamingStore((s) =>
    [...s.streamingTabIds]
      .filter((id) => !currentChatTabIds.has(id))
      .sort()
      .join('\n'),
  )

  // Keep Spec conversations mounted across workspace switches so the original
  // chat, draft and live stream remain the same surface through both entrances.
  const allChatTabs = useMemo(() => {
    const currentKey = workspaceBucketKey(currentWorkspaceId, currentNodeId)
    const backgroundStreamingIds = new Set(backgroundStreamingKey.split('\n'))

    const inactiveTabs: typeof tabs = []
    for (const [key, state] of Object.entries(workspaceStates)) {
      if (key === currentKey) continue
      for (const tab of state.tabs) {
        if (
          tab.type === 'chat' &&
          !tab.isSideChat &&
          !currentChatTabIds.has(tab.id) &&
          (backgroundStreamingIds.has(tab.id) || specChatIds.has(tab.id))
        ) {
          inactiveTabs.push(tab)
        }
      }
    }

    return [...currentChatTabs, ...inactiveTabs]
  }, [
    currentChatTabs,
    currentChatTabIds,
    workspaceStates,
    currentWorkspaceId,
    currentNodeId,
    backgroundStreamingKey,
    specChatIds,
  ])

  // Only a chat already mounted here needs to hand its stream to the side panel.
  const embeddedThreadTabId = useCoordinatorUiStore((s) =>
    allChatTabs.some((tab) => tab.id === s.embeddedThreadTabId) ? s.embeddedThreadTabId : undefined,
  )

  useEffect(() => {
    void loadProjects().catch((error) => {
      console.error('Failed to load projects:', error)
    })
  }, [loadProjects])

  // Agent sessions the server started in this workspace (a dispatched task) get a tab.
  useOpenWorkspaceSessions(currentWorkspaceId)

  useUpdateNotifications()
  useTrayCommands({ openNotification: handleOpenNotification })

  // A task card in a chat transcript asked to open that task — same landing as an
  // inbox task notification: the board, detail open.
  useTaskNavigationHandler(
    useCallback(
      (request: TaskNavigationRequest) => {
        if (request.spec) openSpec(request.taskId, request.projectId)
        else openTask(request.taskId)
      },
      [openTask, openSpec],
    ),
  )

  // Bind analytics to the broker account this desktop client is signed into, so
  // its events reconcile with the same person's web and phone sessions. The web
  // build does this in WebAuthGate, where the token is local; here the token
  // lives server-side and only /saas/status can answer. Failing (server still
  // starting, not signed in) just leaves the client anonymous — SaasSettings
  // syncs again whenever the user opens it.
  useEffect(() => {
    if (__APP_TARGET__ === 'web') return
    void api
      .saasGetStatus()
      .then((s) => syncAnalyticsIdentity(s.connected ? (s.userId ?? null) : null))
      .catch(() => {})
  }, [])

  // The app navigates by state, not by URL, so analytics has no way to know
  // which screen the user is on unless it is told. The top full-screen page
  // wins over what is underneath because that is what the user is looking at.
  const topPage = pages.at(-1)
  const analyticsScreen = topPage
    ? FULL_PAGE_ANALYTICS[topPage.kind]
    : mainView.kind === 'board'
      ? mainView.view
      : mainView.kind === 'workbench'
        ? (activeTab?.type ?? 'home')
        : mainView.kind === 'schedule'
          ? 'cronjob'
          : mainView.kind
  useEffect(() => {
    setAnalyticsScreen(analyticsScreen)
  }, [analyticsScreen])

  const trackedPagesRef = useRef<ReadonlySet<FullPageKind>>(new Set())
  useEffect(() => {
    const before = trackedPagesRef.current
    const after = new Set(pages.map((page) => page.kind))
    for (const kind of after) if (!before.has(kind)) trackEvent('page_opened', { page: FULL_PAGE_ANALYTICS[kind] })
    for (const kind of before) {
      if (!after.has(kind) && kind === 'settings') trackEvent('page_closed', { page: kind })
    }
    trackedPagesRef.current = after
  }, [pages])

  const previousMain = useRef(mainView.kind)
  useEffect(() => {
    const kind = mainView.kind
    if (previousMain.current === kind) return
    if (previousMain.current === 'plugins') trackEvent('page_closed', { page: 'plugins' })
    if (kind === 'schedule' || kind === 'plugins') {
      trackEvent('page_opened', { page: kind === 'schedule' ? 'cronjob' : kind })
    }
    previousMain.current = kind
  }, [mainView.kind])

  const renderFullPage = (page: FullPage) => {
    switch (page.kind) {
      case 'settings':
        return (
          <Suspense fallback={<div className="h-full bg-background" />}>
            <SettingsPage initialTab={page.tab} onBack={() => closePage('settings')} />
          </Suspense>
        )
    }
  }

  return (
    <>
      {/* Browser annotations ride on the Electron <webview>; the web build has no
          browser tab, so its frameless editor window has nothing to drive. */}
      {__APP_TARGET__ !== 'web' && <AnnotationEditorHost />}
      {__APP_TARGET__ === 'web' ? <MachineDeviceRequestHost /> : <DeviceRequestHost />}
      {/* Full-screen pages portal to body so they become siblings of the
          browser webview container (also body-level) and cover it via normal
          z-index. Inside #root they'd render *under* the webview. Layers: lib/z-index.ts. */}
      {createPortal(
        <>
          {FULL_PAGE_ORDER.map((kind) => {
            // Rendered in a fixed order and stacked by z-index rather than reordered in the
            // DOM, so bringing a page back to the top never moves (and remounts) its nodes.
            const index = pages.findIndex((page) => page.kind === kind)
            if (index < 0) return null
            return (
              <div
                key={kind}
                className={iosWorkbench ? 'ios-workbench-frame' : 'fixed inset-0'}
                style={{ zIndex: Z_FULL_PAGE + index }}
              >
                {renderFullPage(pages[index])}
              </div>
            )
          })}

          {/* Toasts live at body level, above the full-screen pages. They used to
              sit inside the shell below, which goes `invisible` whenever a page is
              open — so every error raised from Settings / Tasks / Inbox was
              rendered and then hidden, and the action just looked like it silently
              reverted. */}
          <ThemeHost />
        </>,
        document.body,
      )}

      <div
        className={cn(
          'overflow-hidden bg-background text-foreground',
          iosWorkbench ? 'ios-workbench-shell' : 'relative h-screen w-screen',
          isPageOpen && 'invisible',
        )}
      >
        {/* Main Content */}
        <AppSidebar onOpenSpec={openSpec} onOpenNotification={handleOpenNotification} onOpenChat={openChat}>
          {/* Main Content Area (Center + Right) */}
          <div className="flex flex-1 flex-col min-h-0 min-w-0 bg-background">
            {/* List pages take over center + right. Like the editor,
              each stays mounted once opened, so switching back keeps its state; the browser
              webview hides itself once its placeholder has no size. */}
            <KeepAliveView
              mounted={visited.has('schedule')}
              active={mainView.kind === 'schedule'}
              visible={mainView.kind === 'schedule' && !isPageOpen}
            >
              <CronjobPage onOpenChat={openChatFromPage} />
            </KeepAliveView>
            <KeepAliveView
              mounted={visited.has('code-review')}
              active={mainView.kind === 'code-review'}
              visible={mainView.kind === 'code-review' && !isPageOpen}
            >
              <CodeReviewPage />
            </KeepAliveView>
            {mainView.kind === 'apps' && (
              <Suspense>
                <AppsView selection={mainView.selection} />
              </Suspense>
            )}
            <KeepAliveView
              mounted={visited.has('plugins')}
              active={mainView.kind === 'plugins'}
              visible={mainView.kind === 'plugins' && !isPageOpen}
            >
              <PluginsPage />
            </KeepAliveView>
            <KeepAliveView
              mounted={visited.has('projects')}
              active={mainView.kind === 'projects'}
              visible={mainView.kind === 'projects' && !isPageOpen}
            >
              <ProjectsPage />
            </KeepAliveView>
            <KeepAliveView
              mounted={visited.has('bots')}
              active={mainView.kind === 'bots'}
              visible={mainView.kind === 'bots' && !isPageOpen}
            >
              <BotsPage />
            </KeepAliveView>
            {/* One instance for both entries, so switching between them keeps the loaded data and filter. */}
            <KeepAliveView
              mounted={lastBoardView !== null}
              active={mainView.kind === 'board'}
              visible={mainView.kind === 'board' && !isPageOpen}
            >
              {lastBoardView && (
                <BoardPage
                  view={lastBoardView}
                  projectNode={mainView.kind === 'board' ? mainView.nodeId : undefined}
                  logicalProjectId={mainView.kind === 'board' ? mainView.logicalProjectId : undefined}
                  onViewChange={(view) => showMain({ kind: 'board', view })}
                  initialTaskId={boardTaskId}
                  onInitialTaskConsumed={clearBoardTask}
                  onOpenChat={(chat) =>
                    openChat({
                      chatId: chat.chatId,
                      workspaceId: chat.workspaceId ?? undefined,
                      title: chat.title,
                      subAgent: chat.subAgent || undefined,
                    })
                  }
                  onOpenWorkspace={(workspaceId, nodeId) => {
                    void reloadAndActivateWorkspace(workspaceId, nodeId)
                      .then((found) => {
                        if (found) showWorkbench()
                      })
                      .catch(logOpenWorkspaceError)
                  }}
                />
              )}
            </KeepAliveView>
            <KeepAliveView mounted live active={shellActive} visible={shellActive && !isPageOpen}>
              <CoordinatorPanelProvider>
                <AppShell>
                  <KeepAliveView
                    mounted={visited.has('project')}
                    active={mainView.kind === 'project'}
                    visible={mainView.kind === 'project' && !isPageOpen}
                  >
                    <LogicalProjectPage active={mainView.kind === 'project' && !isPageOpen} onOpenChat={openChat} />
                  </KeepAliveView>
                  <KeepAliveView
                    mounted={visited.has('bot')}
                    active={mainView.kind === 'bot'}
                    visible={mainView.kind === 'bot' && !isPageOpen}
                  >
                    <BotHomePage active={mainView.kind === 'bot' && !isPageOpen} onOpenChat={openChat} />
                  </KeepAliveView>
                  <KeepAliveView mounted live active={workbenchActive} visible={workbenchActive && !isPageOpen}>
                    <WorkspaceApiProvider>
                      <SpecPage
                        target={mainView.kind === 'spec' ? mainView : null}
                        onOpenWorkspace={openWorkspace}
                        onFocusWorkspace={focusSpecWorkspace}
                        onFocusChat={focusSpecChat}
                        workspaceHeader={<WorkspaceHeader />}
                      >
                        <div className="relative min-h-0 flex-1 overflow-hidden">
                          {/* Render chat tabs from ALL workspaces to keep streaming
                            alive across workspace switches */}
                          {allChatTabs.map((tab) => {
                            // One stream and one composer per chat, even when a tab is parked here.
                            if (tab.id === embeddedThreadTabId) return null
                            const isActive = activeTabId === tab.id
                            return (
                              <div
                                key={tab.id}
                                className="absolute inset-0 bg-background"
                                aria-hidden={!isActive}
                                inert={!isActive}
                                style={{
                                  opacity: isActive ? 1 : 0,
                                  zIndex: isActive ? 1 : 0,
                                  pointerEvents: isActive ? 'auto' : 'none',
                                }}
                              >
                                <ChatPanel
                                  mountRev={tab.mountRev}
                                  chatId={tab.id}
                                  providerId={tab.providerId}
                                  visible={isActive && !isPageOpen}
                                  emptyState={isDraftChatTab(tab) ? DRAFT_GREETING : undefined}
                                />
                              </div>
                            )
                          })}
                          {activeTab?.type === 'terminal' && activeTab.terminalId && (
                            <div className="absolute inset-0 z-10 bg-background pt-1.5">
                              <TerminalTab
                                terminalId={activeTab.terminalId}
                                cwd={activeTab.cwd ?? ''}
                                launch={activeTab.launch}
                                isActive={!isPageOpen && mainView.kind === 'workbench'}
                              />
                            </div>
                          )}
                          {!activeTab && openingChatHere && (
                            <div
                              data-testid="opening-chat"
                              className="flex h-full items-center justify-center gap-2 bg-background text-sm text-muted-foreground"
                            >
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <FormattedMessage id="workbench.openingChat" defaultMessage="Starting a new chat…" />
                            </div>
                          )}
                          {!activeTab && !openingChatHere && <WorkbenchEmpty />}
                        </div>
                      </SpecPage>
                    </WorkspaceApiProvider>
                  </KeepAliveView>
                </AppShell>
              </CoordinatorPanelProvider>
            </KeepAliveView>
          </div>
        </AppSidebar>
        <div
          className={cn(
            'no-drag absolute right-2 top-0 z-50 flex h-10 items-center border-b border-transparent',
            !shellActive && 'invisible',
          )}
          inert={!shellActive}
          aria-hidden={!shellActive}
        >
          <TopBarControls />
        </div>
      </div>
    </>
  )
}

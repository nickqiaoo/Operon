import { contextProjectGroups } from './context-projects'
import { Activity, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Toaster, toast } from 'sonner'
import { useIntl } from 'react-intl'
import {
  hasNativeHeaderBar,
  NativeShell,
  nativePlatform,
  nativeTopBarTakesSpace,
  type NativeMenuNode,
  type NativeTopBarHeader,
} from '@/lib/native'
import { observeIosKeyboard } from '@/lib/ios-keyboard'
import { PageVisibleContext } from '@/lib/page-visibility'
import { useNativeShellFullscreenCount, useNativeShellOverlayCount } from '@/hooks/useNativeShellOverlay'
import { dispatchBack, useBackHandler, useAndroidBackButton, useMobileSwipeBack } from '@/hooks/useAndroidBackButton'
import { useNativePushNotifications } from '@/hooks/useNativePushNotifications'
import { ArrowLeft, FolderOpen } from 'lucide-react'
import { useActiveConversations } from '@/components/active/ActiveConversations'
import { activeAttentionCounts, entryNotificationIds, type ActiveEntry } from '@/lib/active-conversations'
import { reviewPendingChat } from '@/lib/bot-input'
import { focusChatTarget, readFocusNotifications, useDesktopFocus } from '@/lib/active-focus'
import { queryClient } from '@/lib/query-client'
import { apiOn } from '@/lib/chat-api-context'
import { ensureWorkspaceKnown, findWorkspace } from '@/lib/workspace-nav'
import { onPhoneOpenPull } from '@/lib/open-pull'
import { cn } from '@/lib/utils'
import { getSelectedNodeId } from '@/lib/web-auth'
import { ProjectsPage } from '@/components/logical-project/ProjectsPage'
import { BotsPage } from '@/components/bot/BotsPage'
import { MachineDeviceRequestHost } from '@/components/app-shell/DeviceRequestDialog'
import { MobileCodeReview, type OpenPulls } from './MobileCodeReview'
import { MobileFocus } from './MobileFocus'
import { closeMobileSheets } from './MobileSheet'
import { MobileCoordinator } from './MobileCoordinator'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { useInboxStream } from '@/hooks/useInboxStream'
import { useTaskStream } from '@/hooks/useTaskStream'
import { useProjectTreeStream } from '@/hooks/useProjectTreeStream'
import type { Notification } from '@/types/notification'
import { findWorkspaceIn, projectsOn, useProjectStore } from '@/stores/project-store'
import { useEditorStore } from '@/stores/editor-store'
import { useNavigationStore, type MainView } from '@/stores/navigation-store'
import { MOBILE_WORKSPACE_SYNC, useWorkspaceStoreSync } from '@/stores/workspace-sync'
import { useTaskNavigationHandler, type TaskNavigationRequest } from '@/lib/task-navigation'
import { useThemeStore, applyTheme } from '@/stores/theme-store'
import {
  FLOATING_SWITCH_SPACE,
  hasFloatingSwitch,
  MobileHeaderContext,
  type MobileHeaderShell,
  type MobileHeaderSpec,
  type MobileMenuNode,
} from './MobileHeader'
import { MobileTabBar, readSavedTab, TAB_STORAGE_KEY, type MobileTab } from './MobileTabBar'
import { NativeFeaturesContext, useMobileTabs } from './useMobileTabs'
import { transitionPage } from './page-transition'
import { MobileContextSwitcher } from './MobileContextSwitcher'
import { useProjectFilter } from '@/components/project/ProjectFilterSelect'
import { MobileChatsScreen, requestNewChatFromOpenChat } from './MobileChatsScreen'
import { MobileSpecScreen } from './MobileSpecScreen'
import { MobileChannelScreen } from './MobileChannelScreen'
import { MobileReviewScreen } from './MobileReviewScreen'
import { MobileFilesScreen } from './MobileFilesScreen'
import { MobileMoreScreen } from './MobileMoreScreen'

import { InstallPrompt } from '@/components/web/InstallPrompt'
import { PendingInputSync } from '@/components/editor/components/PendingInputSync'
import { ExternalAgentsSync } from '@/components/editor/components/ExternalAgentsSync'
import { RemoteNodeFeeds } from '@/components/editor/components/RemoteNodeFeeds'
import { WorkspaceApiProvider } from '@/components/app-shell/WorkspaceApiProvider'
import { useThisMachineLabel } from '@/components/project/RemoteMachineTrees'
import { machineDisplayName } from '@/lib/machine-device'
import { useMobileMachineTrees } from './remote-machines'
import { setAnalyticsScreen } from '@/lib/analytics'
import { useResettableState } from '@/hooks/useResettableState'

/** The open conversation's native-bar button (`action:session`) that opens its Session panel. */
const SESSION_PANEL_ACTION = 'session'
/** Its partner to the left (`action:new-chat`): start a fresh chat with the same agent. */
const NEW_CHAT_ACTION = 'new-chat'
const PUSH_OPENING_TOAST = 'push-opening'

type NotificationTarget = Partial<Pick<Notification, 'chatId' | 'taskId' | 'projectId' | 'workspaceId' | 'title'>> & {
  nodeId?: string
  /** Set on a notification, whose workspace is the chat's own; a Focus row's may not be. */
  kind?: string
  /** An agent's conversation (tp 'subagent'), e.g. one the assistant dispatched: it keeps its model. */
  subAgent?: boolean
}

/** Whether the app was last left on Changes, back when that was a tab. */
function wasOnChanges(): boolean {
  try {
    return localStorage.getItem(TAB_STORAGE_KEY) === 'changes'
  } catch {
    return false
  }
}

/**
 * Phone shell: top context bar + single-column screen + bottom tab bar.
 * Reuses the desktop stores wholesale (project / editor / tabs / theme) and
 * only owns the layout. Mounted by {@link Root} for web on small viewports;
 * the desktop multi-pane app is left completely untouched.
 */
export function MobileApp({ resumeWorkbench = false }: { resumeWorkbench?: boolean }) {
  useTaskStream()
  useProjectTreeStream()
  const [entry] = useState<{ tab: MobileTab; chatTabId?: string }>(() => {
    if (resumeWorkbench) {
      const { main } = useNavigationStore.getState()
      if (main.kind === 'project' || main.kind === 'projects') return { tab: 'projects' }
      if (main.kind === 'bot' || main.kind === 'bots') return { tab: 'bots' }
      if (main.kind === 'board')
        return { tab: main.view === 'channels' ? 'channel' : main.logicalProjectId ? 'projects' : 'focus' }
      if (main.kind === 'workbench') {
        const { activeTabId, tabs } = useEditorStore.getState()
        const chat = tabs.find((item) => item.id === activeTabId && item.type === 'chat')
        return { tab: 'chats', chatTabId: chat?.id }
      }
    }
    return { tab: readSavedTab() }
  })
  const [tab, setTab, resetTab] = useResettableState(entry.tab)
  const [initialChatTabId, setInitialChatTabId] = useState<string>()

  useEffect(() => {
    try {
      localStorage.setItem(TAB_STORAGE_KEY, tab)
    } catch {
      // Storage blocked. Keep the tab in memory.
    }
  }, [tab])

  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [selectedSpec, setSelectedSpec, resetSelectedSpec] = useResettableState<{
    id: number
    projectId: number
    returnWorkspaceId: number | null
    returnProjectId: number | null
    returnNodeId: string | null
  } | null>(null)
  // Filtering the board never switches the active workspace.
  const [boardFilter, setBoardFilter] = useProjectFilter('operon.boardProjectFilter')

  const [keyboardOpen, setKeyboardOpen] = useState(false)
  // A screen can ask for the full viewport (chat transcript): the context bar
  // and tab bar step aside and the screen carries the safe-area insets itself.
  const [immersive, setImmersive] = useState(false)
  // Pending inbox deep-link: switch to the right tab, then the target screen
  // opens the specific chat/task and clears this via onDeepLinkConsumed.
  const [deepLink, setDeepLink, resetDeepLink] = useResettableState<NotificationTarget | null>(null)
  const [extra, setExtra] = useState<'more' | 'changes' | 'files' | null>(() =>
    !resumeWorkbench && wasOnChanges() ? 'changes' : null,
  )
  // Pull requests open over whatever is on screen, which stays as it is under them.
  const [pulls, setPulls] = useState<OpenPulls | null>(null)
  // A swipe back from them shows that page, whichever it is.
  const [previewUnderPulls, setPreviewUnderPulls] = useState(false)
  const pullsCover = !!pulls && !previewUnderPulls
  useEffect(
    () =>
      onPhoneOpenPull((url) => {
        closeMobileSheets()
        setPulls((now) =>
          now?.urls.at(-1) === url ? now : { list: now?.list ?? false, urls: [...(now?.urls ?? []), url] },
        )
      }),
    [],
  )
  const [returnTab, setReturnTab, resetReturnTab] = useResettableState<MobileTab>()
  const main = useNavigationStore((s) => s.main)
  const boardTaskId = useNavigationStore((s) => s.boardTaskId)
  const coordinator = main.kind === 'project' || main.kind === 'bot' ? main : null
  const board = main.kind === 'board' && main.view === 'board' ? main : null
  const channelRoute = main.kind === 'board' && main.view === 'channels' ? main : null
  const [boardOrigin, setBoardOrigin] = useState<MainView | null>(null)
  if (!board && boardOrigin) setBoardOrigin(null)

  // Bot details and task links can open a channel directly on another machine.
  const [followedRoute, setFollowedRoute] = useState<typeof channelRoute>(null)
  if (followedRoute !== channelRoute) {
    setFollowedRoute(channelRoute)
    if (channelRoute) {
      resetTab('channel')
      resetSelectedSpec(null)
      resetReturnTab(undefined)
      resetDeepLink(null)
    }
  }
  const focus = useDesktopFocus(useActiveConversations({ includeInfo: true }))
  const pending = activeAttentionCounts(focus.rows).needs
  const [openingChat, setOpeningChat] = useState(false)
  const request = useRef(0)
  const chooseTab = useCallback(
    (next: MobileTab) => {
      request.current++
      setOpeningChat(false)
      setReturnTab(undefined)
      setInitialChatTabId(undefined)
      setExtra(null)
      setPulls(null)
      setDeepLink(null)
      setTab(next)
      const nav = useNavigationStore.getState()
      if (next === 'projects' || next === 'bots') nav.showMain({ kind: next })
      else if (next === 'channel') nav.showMain({ kind: 'board', view: 'channels' })
      else nav.showWorkbench()
    },
    [setDeepLink, setReturnTab, setTab],
  )
  // Board is a pushed page. Keep the current tab (and any open channel) underneath.
  const openBoard = useCallback(
    (taskId?: number, nodeId?: string) => {
      const nav = useNavigationStore.getState()
      if (nav.main.kind !== 'board' || nav.main.view !== 'board') setBoardOrigin(nav.main)
      request.current++
      setOpeningChat(false)
      setExtra(null)
      setPulls(null)
      setDeepLink(null)
      nav.showMain({ kind: 'board', view: 'board', nodeId }, taskId)
    },
    [setDeepLink],
  )
  const closeBoard = () => {
    const nav = useNavigationStore.getState()
    if (board?.logicalProjectId) {
      nav.showMain({ kind: 'project', logicalProjectId: board.logicalProjectId, nodeId: board.nodeId })
    } else if (boardOrigin) nav.showMain(boardOrigin)
    else chooseTab(tab)
  }
  const openAccount = () => {
    request.current++
    setOpeningChat(false)
    setExtra('more')
  }
  const openPulls = (url?: string) => {
    request.current++
    setOpeningChat(false)
    setPulls(url ? { list: false, urls: [url] } : { list: true, urls: [] })
  }
  const startFromFocus = useRef(false)
  const newFocusChat = () => {
    setSelectedSpec(null)
    chooseTab('chats')
    startFromFocus.current = true
  }
  // The Chats screen registers its agent picker when it mounts.
  useEffect(() => {
    if (tab !== 'chats' || !startFromFocus.current) return
    startFromFocus.current = false
    requestNewChatFromOpenChat()
  }, [tab])

  const projects = useProjectStore((s) => s.projects)
  useWorkspaceStoreSync(MOBILE_WORKSPACE_SYNC)
  const activeWorkspaceId = useProjectStore((s) => s.activeWorkspaceId)
  // Set when the current workspace is on another machine of the account.
  const activeNodeId = useProjectStore((s) => s.activeNodeId)
  const activeProjects = useProjectStore((s) => projectsOn(s, s.activeNodeId))
  const { trees: machineTrees, refresh: refreshMachineTrees } = useMobileMachineTrees()
  const thisMachineLabel = useThisMachineLabel()
  const loadProjects = useProjectStore((s) => s.loadProjects)
  const setActiveWorkspace = useProjectStore((s) => s.setActiveWorkspace)
  const theme = useThemeStore((s) => s.theme)
  const lightUITheme = useThemeStore((s) => s.lightUITheme)
  const darkUITheme = useThemeStore((s) => s.darkUITheme)
  const lightCustom = useThemeStore((s) => s.lightCustom)
  const darkCustom = useThemeStore((s) => s.darkCustom)
  const intl = useIntl()

  const overlayCount = useNativeShellOverlayCount()
  const fullscreenOverlayCount = useNativeShellFullscreenCount()
  const [previewRoot, setPreviewRoot] = useState(false)
  // Whether a tab's own page is the one pull requests would open over.
  const onRoot = !coordinator && !extra && !board
  const showRoot = previewRoot || (onRoot && !pullsCover)
  const tabBarVisible = !keyboardOpen && !immersive && showRoot
  const screen = channelRoute ? 'channel' : tab
  // The chat that was open when the app loaded. Once the Chats screen has gone away
  // (e.g. backing out and changing tabs), it starts at the list again.
  const chatsMounted = screen === 'chats' && (previewRoot || onRoot || !!board) && !selectedSpec
  const [hadChats, setHadChats] = useState(chatsMounted)
  const [entryChatTabId, setEntryChatTabId] = useState(entry.chatTabId)
  if (hadChats !== chatsMounted) {
    setHadChats(chatsMounted)
    if (!chatsMounted) setEntryChatTabId(undefined)
  }
  const [previewFocus, setPreviewFocus] = useState(false)
  const fromFocus = screen === 'chats' && returnTab === 'focus' && !selectedSpec
  const showFocus = showRoot && (screen === 'focus' || (fromFocus && previewFocus))
  const activeTab = fromFocus ? 'focus' : screen
  const { nativeTabBar, nativeTabs, nativeRootHeaders, nativeTabBarHeight, nativeTopBarHeight, features } =
    useMobileTabs(activeTab, chooseTab, pending, tabBarVisible && overlayCount === 0)

  const selectWorkspace = useCallback(
    (projectId: number, workspaceId: number | null, nodeId?: string) => {
      setSelectedSpec(null)
      setActiveWorkspace(workspaceId, projectId, nodeId)
    },
    [setActiveWorkspace, setSelectedSpec],
  )

  const openWebContextSheet = useCallback(() => {
    refreshMachineTrees()
    setSwitcherOpen(true)
  }, [refreshMachineTrees])

  const selectSpec = useCallback(
    (projectId: number, specId: number) => {
      const project = useProjectStore.getState().projects.find((p) => p.id === projectId)
      const workspace = project?.workspaces.find((w) => w.task?.id === specId)
      const store = useProjectStore.getState()
      setSelectedSpec((previous) => ({
        id: specId,
        projectId,
        returnWorkspaceId: previous?.returnWorkspaceId ?? store.activeWorkspaceId,
        returnProjectId: previous?.returnProjectId ?? store.activeProjectId,
        returnNodeId: previous ? previous.returnNodeId : store.activeNodeId,
      }))
      setActiveWorkspace(workspace?.id ?? null, projectId)
      setDeepLink(null)
      setTab('chats')
    },
    [setActiveWorkspace, setDeepLink, setSelectedSpec, setTab],
  )

  // The picker only selects context; sessions load on the Chats page.
  const openNativeContextSheet = useCallback(async () => {
    // Android's current context sheet only supports workspaces. The shared
    // sheet also exposes Specs, so use it until the native picker does too.
    if (nativePlatform() === 'android') {
      openWebContextSheet()
      return
    }
    refreshMachineTrees()
    const store = useProjectStore.getState()
    // With other machines on the account, each project carries its machine:
    // the sheet groups them under the machine's name and hands it back on a pick.
    const grouped = machineTrees.length > 0
    const thisMachine = grouped
      ? {
          machine: machineDisplayName(
            thisMachineLabel ??
              intl.formatMessage({ id: 'mobile.context.thisMachine', defaultMessage: 'This machine' }),
          ),
        }
      : {}
    await NativeShell.presentContextSheet({
      title: intl.formatMessage({ id: 'mobile.context.title', defaultMessage: 'Switch project' }),
      emptyText: intl.formatMessage({ id: 'mobile.context.empty', defaultMessage: 'No projects yet.' }),
      projects: [
        ...store.projects.map((project) => {
          const groups = contextProjectGroups(project, store.hiddenSpecIds, store.shownSpecIds)
          return {
            id: project.id,
            name: project.name,
            workspaces: groups.workspaces.map(({ id, name }) => ({ id, name })),
            specs: groups.specs.map((task) => ({ id: task.id, name: task.title })),
            ...thisMachine,
          }
        }),
        ...machineTrees.flatMap(({ machine, projects: remote }) =>
          remote.map((project) => ({
            id: project.id,
            name: project.name,
            workspaces: contextProjectGroups(project, [], []).workspaces.map(({ id, name }) => ({ id, name })),
            specs: [],
            nodeId: machine.nodeId,
            machine: machineDisplayName(machine.label),
          })),
        ),
      ],
      activeNodeId: store.activeNodeId ?? undefined,
      activeProjectId: selectedSpec?.projectId ?? store.activeProjectId ?? undefined,
      activeWorkspaceId: selectedSpec ? undefined : (store.activeWorkspaceId ?? undefined),
      activeSpecId: selectedSpec?.id,
    }).catch(() => setSwitcherOpen(true))
  }, [intl, selectedSpec, machineTrees, thisMachineLabel, refreshMachineTrees, openWebContextSheet])

  useInboxStream()
  useMobileSwipeBack()
  // Only a tab's own page stays under Board: a Project, a Bot or a channel is opened again.
  const boardOverTab =
    !!board &&
    !board.logicalProjectId &&
    tab !== 'channel' &&
    boardOrigin?.kind !== 'project' &&
    boardOrigin?.kind !== 'bot'
  const focusBoard = boardOverTab && tab === 'focus'
  const backFromPage = () => {
    const close = extra ? () => setExtra(null) : closeBoard
    if (!previewRoot && (extra === 'more' || focusBoard)) void transitionPage('pop', close, features.pageTransition)
    else close()
  }
  useBackHandler(!!extra || !!board, backFromPage, {
    fallback: true,
    preview: extra || boardOverTab ? { id: extra ?? 'board', show: setPreviewRoot } : 'blank',
  })
  const pullsOverFocus = screen === 'focus' && onRoot
  const closePulls = () => {
    const close = () => setPulls(null)
    if (!previewUnderPulls && pullsOverFocus) void transitionPage('pop', close, features.pageTransition)
    else close()
  }
  // Last resorts, after every screen has had its turn: close the context
  // sheet, then fall back to Focus, and only then let back exit the app.
  useAndroidBackButton(() => {
    if (openingChat) {
      request.current++
      setOpeningChat(false)
      return true
    }
    if (switcherOpen) {
      setSwitcherOpen(false)
      return true
    }
    if (tab !== 'focus' || board) {
      chooseTab('focus')
      return true
    }
    return false
  })

  // Resolve ownership before changing the editor workspace.
  const handleOpenNotification = useCallback(
    async (n: NotificationTarget, fromHistory = false) => {
      const id = ++request.current
      setOpeningChat(tab === 'focus' && n.chatId != null && n.taskId == null)
      const nodeId = n.nodeId && n.nodeId !== getSelectedNodeId() ? n.nodeId : undefined
      const nav = useNavigationStore.getState()
      if (n.taskId != null) {
        openBoard(n.taskId, nodeId)
        return true
      }
      if (n.chatId == null) {
        chooseTab('focus')
        return false
      }
      const { chatId } = n
      const openChat = async () => {
        if (!fromHistory && reviewPendingChat(chatId, nodeId)) {
          setExtra(null)
          setPulls(null)
          return true
        }
        const target = fromHistory
          ? undefined
          : await focusChatTarget(chatId, nodeId, n.kind ? n.workspaceId : undefined)
        const owner = target?.owner
        if (id !== request.current) return false
        if (owner) {
          setExtra(null)
          setPulls(null)
          nav.requestChatLatest(chatId)
          nav.showMain({ ...owner, nodeId })
          return true
        }
        const workspaceId = fromHistory
          ? n.workspaceId
          : (target?.workspaceId ??
            n.workspaceId ??
            (await apiOn(nodeId).chatHistoryGet(chatId, { limit: 1 })).workspaceId)
        if (id !== request.current) return false
        let projectId: number | null = null
        if (workspaceId != null) {
          let target = findWorkspace(workspaceId, nodeId)
          if (!target) {
            if (nodeId) await useProjectStore.getState().loadRemoteProjects(nodeId)
            else await ensureWorkspaceKnown(workspaceId, true)
            if (id !== request.current) return false
            target = findWorkspace(workspaceId, nodeId)
          }
          if (!target) throw new Error('Workspace unavailable')
          projectId = target.projectId
        }
        setReturnTab(tab !== 'chats' ? tab : undefined)
        setSelectedSpec(null)
        setExtra(null)
        setPulls(null)
        setActiveWorkspace(workspaceId ?? null, projectId, nodeId)
        nav.showWorkbench()
        setTab('chats')
        setDeepLink({ ...n, nodeId })
        return true
      }
      return openChat()
        .catch(() => {
          if (id === request.current) toast.error('Could not open this conversation on its machine.')
          return false
        })
        .finally(() => {
          if (id === request.current) setOpeningChat(false)
        })
    },
    [chooseTab, openBoard, setActiveWorkspace, setDeepLink, setReturnTab, setSelectedSpec, setTab, tab],
  )

  const openContextChat = useCallback(
    (target: { chatId: number; workspaceId?: number; title?: string; subAgent?: boolean }) => {
      const store = useProjectStore.getState()
      const project =
        target.workspaceId != null
          ? store.projects.find((p) => p.workspaces.some((w) => w.id === target.workspaceId))
          : store.projects.find((p) => p.id === selectedSpec?.projectId)
      const workspaceId = target.workspaceId ?? null
      store.setActiveWorkspace(workspaceId, project?.id)
      setTab('chats')
      setDeepLink({ chatId: target.chatId, title: target.title, subAgent: target.subAgent })
    },
    [selectedSpec?.projectId, setDeepLink, setTab],
  )

  const handleOpenFocusEntry = async (entry: ActiveEntry) => {
    if (entry.offline) return
    if (entry.tab && entry.chatId == null && !entry.notification?.taskId) {
      const { workspaceId, tabId } = entry.tab
      setActiveWorkspace(workspaceId, entry.projectId)
      setInitialChatTabId(tabId)
      setReturnTab('focus')
      setSelectedSpec(null)
      setTab('chats')
      return
    }
    const opened = await handleOpenNotification(
      {
        nodeId: entry.nodeId,
        chatId: entry.chatId,
        workspaceId: entry.workspaceId,
        title: entry.titleFromNotification ? undefined : entry.title,
        taskId: entry.notification?.taskId,
      },
      entry.fromHistory,
    )
    if (opened)
      await readFocusNotifications(queryClient, entry.nodeId, entryNotificationIds(entry)).catch(() =>
        toast.error('Could not mark this item as read.'),
      )
  }

  // The list screen's header, as its MobileHeader describes it: the bar's taps
  // call back into it.
  const headerRef = useRef<{ owner: object; spec: MobileHeaderSpec } | null>(null)
  useEffect(() => {
    if (!nativeTabBar) return
    const handles = [
      NativeShell.addListener('topBarAction', ({ action }) => {
        // A `header` bar's contents act on the page that described them.
        const spec = headerRef.current?.spec
        if (action.startsWith('search:')) spec?.search?.onChange(action.slice('search:'.length))
        else if (action.startsWith('segment:')) spec?.segments?.onSelect(action.slice('segment:'.length))
        // An open conversation's bar (`back` mode) has the one button, no page spec behind it.
        else if (action === `action:${SESSION_PANEL_ACTION}`) useSessionPanelStore.getState().setOpen(true)
        else if (action === `action:${NEW_CHAT_ACTION}`) requestNewChatFromOpenChat()
        else if (action.startsWith('action:'))
          spec?.actions?.find((a) => a.id === action.slice('action:'.length))?.onClick()
        else if (action.startsWith('footer:'))
          spec?.footer?.actions.find((a) => a.id === action.slice('footer:'.length))?.onClick()
        else if (action.startsWith('menu:')) spec?.menu?.onSelect(action.slice('menu:'.length))
        else if (action === 'context') {
          if (spec?.navigation) spec.navigation.onTitlePress?.()
          else void openNativeContextSheet()
        } else if (action === 'inbox') chooseTab('focus')
        // Back closes whatever registered most recently (the open conversation,
        // or a sheet over it) — same stack the Android hardware button uses.
        else if (action === 'back') dispatchBack()
      }),
      // Same rules as MobileContextSwitcher: a workspace activates its project
      // too; a project with no workspaces is activated on its own.
      NativeShell.addListener('contextPicked', ({ projectId, workspaceId, specId, chatId, title, nodeId }) => {
        if (specId != null) {
          selectSpec(projectId, specId)
        } else if (chatId != null) {
          openContextChat({ chatId, workspaceId, title })
        } else selectWorkspace(projectId, workspaceId ?? null, nodeId || undefined)
      }),
    ]
    return () => {
      for (const handle of handles) void handle.then((h) => h.remove()).catch(() => {})
    }
  }, [nativeTabBar, openNativeContextSheet, chooseTab, openContextChat, selectSpec, selectWorkspace])

  // Tapping a push lands on exactly the same surface as tapping its inbox row.
  useNativePushNotifications((target) => {
    if (!target.nodeId && (focus.multiple || focus.loading)) {
      chooseTab('focus')
      return
    }
    // Outside Focus the page underneath stays put while a lookup runs: say the tap was heard.
    const slow = setTimeout(
      () =>
        toast.loading(
          intl.formatMessage({ id: 'editor.chat.loadingConversation', defaultMessage: 'Loading conversation…' }),
          { id: PUSH_OPENING_TOAST },
        ),
      400,
    )
    void handleOpenNotification(target).finally(() => {
      clearTimeout(slow)
      toast.dismiss(PUSH_OPENING_TOAST)
    })
  })

  // A task is addressed by id. Switching projects here would reset the
  // conversation underneath the board to its project's first workspace.
  useTaskNavigationHandler(
    useCallback(
      (request: TaskNavigationRequest) => {
        openBoard(request.taskId)
      },
      [openBoard],
    ),
  )

  // Same reason as the desktop shell: navigation is state, not URL, so the
  // screen has to be reported. `immersive` is the difference between a list and
  // the thing it opened, which is worth keeping separate.
  useEffect(() => {
    const page = pulls ? 'code-review' : board ? 'board' : screen
    setAnalyticsScreen((pulls ? pulls.urls.length > 0 : immersive) ? `${page}-detail` : page)
  }, [screen, board, pulls, immersive])

  // Theme must be applied here too — on mobile this component renders instead
  // of <App/>, which is where the desktop applies it.
  useEffect(() => {
    applyTheme(theme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      if (theme === 'system') applyTheme('system')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme, lightUITheme, darkUITheme, lightCustom, darkCustom])

  useEffect(() => {
    void loadProjects().catch((e) => console.error('Failed to load projects:', e))
  }, [loadProjects])

  // iOS and browsers keep the closed shell height and lift composers over the
  // keyboard. Android's native WebView already resizes, so its shell follows
  // the visible viewport without adding another keyboard offset.
  useEffect(() => {
    const root = document.documentElement
    const body = document.body
    const vv = window.visualViewport
    const setMetric = (property: '--app-height' | '--keyboard-height', pixels: number) => {
      const value = `${Math.round(pixels)}px`
      if (root.style.getPropertyValue(property) !== value) {
        root.style.setProperty(property, value)
      }
    }
    const readVisibleHeight = () => Math.max(1, vv?.height ?? window.innerHeight)
    setMetric('--app-height', readVisibleHeight())
    setMetric('--keyboard-height', 0)

    const restore = () => {
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--keyboard-height')
      setKeyboardOpen(false)
    }

    // iOS only. UIKit hands us the keyboard's exact height and animation, so
    // all of the visual-viewport inference below is unnecessary there — and
    // would in fact never fire, because `KeyboardResize.None`
    // (capacitor.config.ts) stops the web view from resizing at all, leaving
    // `visualViewport.height` constant with the keyboard up.
    //
    // Android uses viewport events below to detect keyboard visibility, but
    // lets the resized WebView position both fixed and absolute composers.
    if (nativePlatform() === 'ios') {
      const syncShellHeight = () => setMetric('--app-height', Math.max(1, window.innerHeight))
      syncShellHeight()

      const stopObservingKeyboard = observeIosKeyboard((height, visible) => {
        setMetric('--keyboard-height', height)
        setKeyboardOpen(visible)
      })
      window.addEventListener('resize', syncShellHeight)
      window.addEventListener('orientationchange', syncShellHeight)

      return () => {
        window.removeEventListener('resize', syncShellHeight)
        window.removeEventListener('orientationchange', syncShellHeight)
        stopObservingKeyboard()
        restore()
      }
    }

    let settleTimers: ReturnType<typeof setTimeout>[] = []
    let width = window.innerWidth
    let closedHeight = readVisibleHeight()
    let keyboardVisible = false
    const resizedWebView = nativePlatform() === 'android'

    const isEditableFocused = () => {
      const active = document.activeElement
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return true
      return active instanceof HTMLElement && active.isContentEditable
    }

    const setViewportMetrics = (height: number, keyboardHeight: number) => {
      // Fixed elements already use Android's shrunken layout viewport. Keeping
      // the closed shell height and lifting again would move them up twice.
      setMetric('--app-height', resizedWebView ? readVisibleHeight() : height)
      setMetric('--keyboard-height', resizedWebView ? 0 : Math.max(0, keyboardHeight))
      if (window.scrollY !== 0) window.scrollTo(0, 0)
      if (root.scrollTop !== 0) root.scrollTop = 0
      if (body.scrollTop !== 0) body.scrollTop = 0
    }

    const apply = () => {
      const visible = readVisibleHeight()
      const nextWidth = window.innerWidth
      const editableFocused = isEditableFocused()

      if (Math.abs(nextWidth - width) > 48) {
        width = nextWidth
        closedHeight = visible
        keyboardVisible = false
      }

      if (editableFocused) {
        // Before the keyboard opens, keep the baseline aligned with Safari's
        // current visual viewport (including its dynamic browser toolbars).
        if (!keyboardVisible && closedHeight - visible <= 120) {
          closedHeight = visible
        }

        const keyboardHeight = Math.max(0, closedHeight - visible)
        keyboardVisible = keyboardHeight > 120
        setKeyboardOpen(keyboardVisible)
        setViewportMetrics(keyboardVisible ? closedHeight : visible, keyboardVisible ? keyboardHeight : 0)
        return
      }

      // During the keyboard's closing animation, retain the last baseline until
      // the visual viewport has expanded again. Outside that transition, always
      // follow the current visible height so Safari's bottom toolbar cannot cover
      // the composer or tab bar.
      const remainingKeyboardHeight = Math.max(0, closedHeight - visible)
      if (keyboardVisible && remainingKeyboardHeight > 120) {
        setKeyboardOpen(true)
        setViewportMetrics(closedHeight, remainingKeyboardHeight)
        return
      }

      keyboardVisible = false
      closedHeight = visible
      setKeyboardOpen(false)
      setViewportMetrics(visible, 0)
    }

    const clearSettleTimers = () => {
      for (const timer of settleTimers) clearTimeout(timer)
      settleTimers = []
    }

    const restoreClosedHeight = () => {
      requestAnimationFrame(apply)
      clearSettleTimers()
      settleTimers = [80, 250, 700].map((delay) => setTimeout(apply, delay))
    }

    const onOrientationChange = () => {
      width = window.innerWidth
      closedHeight = readVisibleHeight()
      keyboardVisible = false
      apply()
    }

    apply()
    vv?.addEventListener('resize', apply)
    vv?.addEventListener('scroll', apply)
    window.addEventListener('resize', apply)
    window.addEventListener('orientationchange', onOrientationChange)
    document.addEventListener('focusin', apply)
    document.addEventListener('focusout', restoreClosedHeight)

    return () => {
      clearSettleTimers()
      vv?.removeEventListener('resize', apply)
      vv?.removeEventListener('scroll', apply)
      window.removeEventListener('resize', apply)
      window.removeEventListener('orientationchange', onOrientationChange)
      document.removeEventListener('focusin', apply)
      document.removeEventListener('focusout', restoreClosedHeight)
      restore()
    }
  }, [])

  useEffect(() => {
    const preventGestureZoom = (event: Event) => event.preventDefault()
    const options: AddEventListenerOptions = { passive: false }

    document.addEventListener('gesturestart', preventGestureZoom, options)
    document.addEventListener('gesturechange', preventGestureZoom, options)
    document.addEventListener('gestureend', preventGestureZoom, options)

    return () => {
      document.removeEventListener('gesturestart', preventGestureZoom, options)
      document.removeEventListener('gesturechange', preventGestureZoom, options)
      document.removeEventListener('gestureend', preventGestureZoom, options)
    }
  }, [])

  // Keep the per-workspace tab/editor buckets in sync with the active context,
  // mirroring App.tsx so chats are scoped to the selected workspace.
  const activeInfo = useMemo(
    () => findWorkspaceIn(activeProjects, activeWorkspaceId),
    [activeProjects, activeWorkspaceId],
  )

  // Changes only when what the bar shows does, which is what redraws it.
  const nativeHeader = useMemo(() => hasNativeHeaderBar(), [])
  const [headerKey, setHeaderKey] = useState<string | null>(null)
  const [headerSwitch, setHeaderSwitch] = useState(false)
  const publishHeader = useCallback((owner: object, spec: MobileHeaderSpec) => {
    headerRef.current = { owner, spec }
    setHeaderSwitch(hasFloatingSwitch(spec))
    setHeaderKey(
      JSON.stringify({
        title: spec.title,
        search: spec.search && { placeholder: spec.search.placeholder, empty: !spec.search.query },
        navigation: spec.navigation && {
          interactive: !!spec.navigation.onTitlePress,
          title: spec.navigation.title,
          subtitle: spec.navigation.subtitle,
        },
        segments: spec.segments && { items: spec.segments.items, selected: spec.segments.selected },
        menu: spec.menu && { symbol: spec.menu.symbol, label: spec.menu.label, nodes: spec.menu.nodes },
        actions: spec.actions?.map((a) => [a.id, a.symbol, a.label]) ?? [],
        footer: spec.footer && {
          caption: spec.footer.caption,
          actions: spec.footer.actions.map((a) => [a.id, a.label, a.symbol, a.badge, a.muted]),
        },
      }),
    )
  }, [])
  const clearHeader = useCallback((owner: object) => {
    if (headerRef.current?.owner !== owner) return
    headerRef.current = null
    setHeaderKey(null)
    setHeaderSwitch(false)
  }, [])
  // Keep both icons in place behind the iOS sheet. Its overlay disables taps.
  const sessionPanelOffered = useSessionPanelStore((s) => s.owner != null && (!s.open || nativePlatform() === 'ios'))
  const specProject = selectedSpec ? projects.find((p) => p.id === selectedSpec.projectId) : undefined
  const specTitle = selectedSpec
    ? (specProject?.specs?.find((s) => s.id === selectedSpec.id)?.title ??
      specProject?.workspaces.find((w) => w.task?.id === selectedSpec.id)?.task?.title)
    : undefined
  const topBarTitle = specProject?.name ?? activeInfo?.project.name ?? 'operon'
  const topBarSubtitle = specTitle ?? activeInfo?.workspace.name
  useEffect(() => {
    if (!nativeTabBar) return
    const spec = nativeHeader ? (headerRef.current?.spec ?? null) : null
    // Files can be pushed directly from Chats or from Settings.
    const webOnlyPage = (extra === 'more' || extra === 'files' || pullsCover) && !spec?.navigation
    if (fullscreenOverlayCount > 0 || (!showRoot && ((coordinator && !nativeRootHeaders) || webOnlyPage))) {
      void NativeShell.setTopBar({ mode: 'hidden', title: topBarTitle, unread: false, interactive: true }).catch(
        () => {},
      )
      return
    }
    let header: NativeTopBarHeader | undefined
    // A page with its own web toolbar must not get a second row over it.
    if (spec && (!immersive || spec.navigation)) {
      header = {
        back: spec.navigation != null,
        bell: false,
        leading: spec.title
          ? { kind: 'title', title: spec.title }
          : spec.search
            ? { kind: 'search', placeholder: spec.search.placeholder, query: spec.search.query }
            : spec.navigation
              ? {
                  kind: spec.navigation.onTitlePress ? 'context' : 'title',
                  title: spec.navigation.title,
                  subtitle: spec.navigation.subtitle,
                }
              : spec.segments
                ? {
                    kind: 'segments',
                    items: spec.segments.items.map((i) => ({ id: i.id, title: i.label })),
                    selected: spec.segments.selected,
                  }
                : { kind: 'context', title: topBarTitle, subtitle: topBarSubtitle },
        // A system pull-down, picked in place.
        menu: spec.menu && { symbol: spec.menu.symbol, label: spec.menu.label, nodes: toNativeMenu(spec.menu.nodes) },
        actions: spec.actions?.map((a) => ({ id: a.id, symbol: a.symbol, label: a.label })) ?? [],
        ...(spec.navigation && spec.segments
          ? {
              accessorySegments: {
                items: spec.segments.items.map(({ id, label, added, removed }) => ({
                  id,
                  title: label,
                  added,
                  removed,
                })),
                selected: spec.segments.selected,
              },
            }
          : {}),
        ...(spec.footer
          ? {
              footer: {
                caption: spec.footer.caption,
                actions: spec.footer.actions.map(({ id, label, symbol, badge, muted }) => ({
                  id,
                  label,
                  symbol,
                  badge,
                  muted,
                })),
              },
            }
          : {}),
      }
    }
    const mode = header ? 'header' : showRoot && immersive && screen === 'chats' ? 'back' : 'hidden'
    void NativeShell.setTopBar({
      mode,
      title: topBarTitle,
      subtitle: topBarSubtitle,
      unread: false,
      interactive: overlayCount === 0,
      header,
      // Left to right, as in ChatGPT: New chat, then the Session panel. iOS
      // groups adjacent bar items into one glass capsule.
      actions:
        mode === 'back'
          ? [
              ...(selectedSpec == null
                ? [
                    {
                      id: NEW_CHAT_ACTION,
                      symbol: 'square.and.pencil',
                      label: intl.formatMessage({ id: 'mobile.chats.newChat', defaultMessage: 'New chat' }),
                    },
                  ]
                : []),
              ...(sessionPanelOffered
                ? [
                    {
                      id: SESSION_PANEL_ACTION,
                      symbol: 'gauge.with.dots.needle.33percent',
                      label: intl.formatMessage({ id: 'editor.agentPanel.open', defaultMessage: 'Session panel' }),
                    },
                  ]
                : []),
            ]
          : [],
    }).catch(() => {})
  }, [
    nativeTabBar,
    nativeHeader,
    nativeRootHeaders,
    screen,
    coordinator,
    extra,
    pullsCover,
    showRoot,
    immersive,
    topBarTitle,
    topBarSubtitle,
    overlayCount,
    fullscreenOverlayCount,
    headerKey,
    sessionPanelOffered,
    selectedSpec,
    intl,
  ])

  // With no bar above it, a page's own top clears the status bar — except on
  // Android, whose shell already keeps the web view below it (and below its
  // header bar while that is up).
  const headerInset = nativeTabBar && nativeTopBarTakesSpace() ? '0px' : 'env(safe-area-inset-top)'

  // iOS 26's tab bar is a glass capsule over the page: lists scroll under it.
  // Android's is an opaque bar, and the page simply stops above it.
  const tabBarFloats = nativeTabs && !nativeTopBarTakesSpace() && tabBarVisible
  // Another machine's workspace says whose it is in the header.
  const activeMachineLabel = activeNodeId
    ? machineTrees.find((t) => t.machine.nodeId === activeNodeId)?.machine.label
    : undefined
  const activeMachineName = activeMachineLabel ? machineDisplayName(activeMachineLabel) : null
  const headerShell: MobileHeaderShell = {
    topInset: headerInset,
    projectName:
      specProject?.name ??
      (activeInfo && activeMachineName
        ? `${activeInfo.project.name} · ${activeMachineName}`
        : activeInfo?.project.name) ??
      null,
    workspaceName: specTitle ?? activeInfo?.workspace.name ?? null,
    openContext: () => (nativeTabBar ? void openNativeContextSheet() : openWebContextSheet()),
    bell: null,
    rootMenu:
      showRoot && screen === 'chats' && !selectedSpec && !fromFocus
        ? {
            label: 'Workspace',
            symbol: 'folder',
            icon: <FolderOpen className="size-5" />,
            nodes: [
              { kind: 'item', id: 'files', label: 'Files' },
              { kind: 'item', id: 'changes', label: 'Changes' },
            ],
            onSelect: (id) => setExtra(id === 'files' ? 'files' : 'changes'),
          }
        : undefined,
    rootActions:
      !showRoot && !board?.logicalProjectId && extra === 'changes'
        ? [
            {
              id: 'close-changes',
              label: 'Back',
              icon: <ArrowLeft className="size-5" />,
              symbol: 'chevron.left',
              onClick: () => setExtra(null),
            },
          ]
        : [],
    native: nativeHeader,
    nativeRootHeaders,
    barHeight: nativeTopBarHeight,
    tabBarOverlay: tabBarFloats ? nativeTabBarHeight : 0,
    aboveTabBar: tabBarVisible && !tabBarFloats,
    publishHeader,
    clearHeader,
  }

  return (
    <div
      className="group/mobile-shell flex w-screen max-w-[100vw] flex-col overflow-hidden bg-background text-foreground"
      data-keyboard-open={keyboardOpen ? 'true' : undefined}
      style={{ height: 'var(--app-height, 100dvh)' }}
    >
      <Toaster
        position="top-center"
        theme={theme}
        mobileOffset={{
          // The iOS bar is drawn over the web view, and would be drawn over a toast.
          top: `calc(env(safe-area-inset-top) + ${nativeTabBar && !nativeTopBarTakesSpace() ? nativeTopBarHeight + (headerSwitch ? FLOATING_SWITCH_SPACE : 0) : 0}px + 0.75rem)`,
          right: '1rem',
          bottom: 'calc(env(safe-area-inset-bottom) + 1rem)',
          left: '1rem',
        }}
      />
      {/* One watch over every conversation's turn status, as the desktop shell
          does: the lists show which chats are running with no panel mounted. */}
      <PendingInputSync />
      <ExternalAgentsSync />
      {/* The same feeds from each other machine with a chat open here. */}
      <RemoteNodeFeeds />
      <NativeFeaturesContext value={features}>
        <MobileHeaderContext.Provider value={headerShell}>
          <main
            className="relative min-h-0 flex-1 overflow-hidden"
            style={{
              paddingBottom: nativeTabs && tabBarVisible && !tabBarFloats ? nativeTabBarHeight : undefined,
            }}
          >
            {/* What is under it keeps its layout: a transcript that lost its height would come back at its end. */}
            {pulls && (
              <div className="absolute inset-0 z-30 bg-background" hidden={!pullsCover}>
                <PageVisibleContext value={pullsCover}>
                  <MobileCodeReview
                    open={pulls}
                    keyboardOpen={keyboardOpen}
                    onChange={setPulls}
                    onBack={closePulls}
                    onPreviewUnder={setPreviewUnderPulls}
                  />
                </PageVisibleContext>
              </div>
            )}
            {(extra || coordinator) && (
              <div className={cn('h-full', pullsCover && 'invisible')} inert={pullsCover} hidden={previewRoot}>
                <PageVisibleContext value={!previewRoot && !pullsCover}>
                  {extra === 'more' && (
                    <MobileMoreScreen onBack={backFromPage} onOpenChat={(chat) => void handleOpenNotification(chat)} />
                  )}
                  {extra === 'files' && <MobileFilesScreen onBack={() => setExtra(null)} />}
                  {extra === 'changes' && (
                    <WorkspaceApiProvider>
                      <MobileReviewScreen
                        key={activeNodeId ?? 'local'}
                        worktreePath={activeInfo?.workspace.worktreePath ?? null}
                        onBack={backFromPage}
                      />
                    </WorkspaceApiProvider>
                  )}
                  {coordinator && (
                    <MobileCoordinator
                      key={
                        coordinator.kind +
                        ':' +
                        coordinator.nodeId +
                        ':' +
                        (coordinator.kind === 'project' ? coordinator.logicalProjectId : coordinator.botId)
                      }
                      project={coordinator.kind === 'project'}
                      keyboardOpen={keyboardOpen}
                      onPreviewRoot={setPreviewRoot}
                      onOpenChat={handleOpenNotification}
                      onBack={() => chooseTab(tab)}
                    />
                  )}
                </PageVisibleContext>
              </div>
            )}
            <div className="h-full" hidden={!showFocus}>
              <MobileFocus
                opening={openingChat}
                active={showFocus}
                focus={focus}
                onOpen={handleOpenFocusEntry}
                onAccount={() => void transitionPage('push', openAccount, features.pageTransition)}
                onBoard={() => void transitionPage('push', openBoard, features.pageTransition)}
                onPulls={(url) => void transitionPage('push', () => openPulls(url), features.pageTransition)}
                onNewChat={newFocusChat}
              />
            </div>
            {/* Preserve the directory's search and scroll position without running its effects while covered. */}
            <Activity mode={showRoot ? 'visible' : 'hidden'}>
              {screen === 'projects' && <ProjectsPage mobile />}
              {screen === 'bots' && <BotsPage mobile />}
            </Activity>
            {screen === 'chats' && (previewRoot || onRoot || board) && (
              <Activity mode={previewRoot || onRoot ? 'visible' : 'hidden'}>
                <div className={cn('h-full', !showRoot && 'invisible')} inert={!showRoot}>
                  <PageVisibleContext value={showRoot}>
                    {selectedSpec && (
                      <MobileSpecScreen
                        key={selectedSpec.id}
                        taskId={selectedSpec.id}
                        projectId={selectedSpec.projectId}
                        keyboardOpen={keyboardOpen}
                        onImmersiveChange={setImmersive}
                        onExit={() => {
                          setActiveWorkspace(
                            selectedSpec.returnWorkspaceId,
                            selectedSpec.returnProjectId,
                            selectedSpec.returnNodeId,
                          )
                          setSelectedSpec(null)
                        }}
                        onOpenWorkspace={(workspaceId) => selectWorkspace(selectedSpec.projectId, workspaceId)}
                      />
                    )}
                    {!selectedSpec && (
                      // Bound to the current workspace's machine: its agents for New chat.
                      <WorkspaceApiProvider>
                        <MobileChatsScreen
                          onOpenSpecChat={openContextChat}
                          keyboardOpen={keyboardOpen}
                          initialChatTabId={initialChatTabId ?? entryChatTabId}
                          onPreviewFocus={fromFocus ? setPreviewFocus : undefined}
                          onChatBack={returnTab ? () => chooseTab(returnTab) : undefined}
                          openChatId={deepLink?.chatId ?? null}
                          openChatTitle={deepLink?.title}
                          openChatSubAgent={deepLink?.subAgent}
                          onDeepLinkConsumed={() => setDeepLink(null)}
                          onImmersiveChange={setImmersive}
                        />
                      </WorkspaceApiProvider>
                    )}
                  </PageVisibleContext>
                </div>
              </Activity>
            )}
            {(board || ((previewRoot || onRoot) && screen === 'channel')) && (
              <div
                className={cn('h-full', pullsCover && 'invisible')}
                inert={pullsCover}
                hidden={!!board && previewRoot}
              >
                <PageVisibleContext value={!pullsCover && (!board || !previewRoot)}>
                  <MobileChannelScreen
                    key={board ? 'tasks' : 'channels'}
                    channel={board ? undefined : (channelRoute ?? {})}
                    onBoardBack={backFromPage}
                    onChannelTask={(taskId) => openBoard(taskId, channelRoute?.nodeId)}
                    keyboardOpen={keyboardOpen}
                    logicalProjectId={board?.logicalProjectId}
                    projectNode={board?.nodeId}
                    openTaskNode={board?.nodeId}
                    projectFilter={board?.logicalProjectId ? null : boardFilter}
                    onProjectFilterChange={setBoardFilter}
                    onImmersiveChange={setImmersive}
                    openTaskId={boardTaskId}
                    onDeepLinkConsumed={() => useNavigationStore.getState().clearBoardTask()}
                    onOpenChat={(chat) =>
                      handleOpenNotification({
                        chatId: chat.chatId,
                        workspaceId: chat.workspaceId,
                        title: chat.title,
                        subAgent: chat.subAgent || undefined,
                      })
                    }
                  />
                </PageVisibleContext>
              </div>
            )}
          </main>
        </MobileHeaderContext.Provider>

        {!nativeTabs && tabBarVisible && <MobileTabBar active={activeTab} pending={pending} onChange={chooseTab} />}

        <MobileContextSwitcher
          selectedSpecId={selectedSpec?.id ?? null}
          onSelectSpec={selectSpec}
          onSelectWorkspace={selectWorkspace}
          machineTrees={machineTrees}
          thisMachineLabel={thisMachineLabel}
          open={switcherOpen}
          onClose={() => setSwitcherOpen(false)}
        />

        <InstallPrompt />
        <MachineDeviceRequestHost />
      </NativeFeaturesContext>
    </div>
  )
}

function toNativeMenu(nodes: MobileMenuNode[]): NativeMenuNode[] {
  return nodes.map((node) =>
    node.kind === 'item'
      ? { kind: 'item', id: node.id, title: node.label, selected: node.selected }
      : {
          kind: 'group',
          id: node.id,
          title: node.label,
          inline: node.inline ?? false,
          detail: node.detail,
          children: toNativeMenu(node.children),
        },
  )
}

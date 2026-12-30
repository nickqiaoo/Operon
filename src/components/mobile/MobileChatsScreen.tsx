import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useEffectEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Loader2, MessageSquarePlus, SquarePen } from 'lucide-react'
import { SessionPanelIcon } from '@/components/icons/SessionPanelIcon'
import { FormattedMessage, useIntl } from 'react-intl'
import { queryClient } from '@/lib/query-client'
import {
  modelDisplayName,
  providerKeys,
  providerModelsQuery,
  providersQueryFor,
  type ProviderModelsResponse,
  type ProviderSummary,
} from '@/lib/provider-queries'
import { cn } from '@/lib/utils'
import { useChatHistoryList, type ChatHistoryListItem } from '@/lib/chat-queries'
import { ChatsListSkeleton } from './MobileListSkeleton'
import { AgentChatNavigation } from '@/lib/agent-chat-navigation'
import { useProjectStore } from '@/stores/project-store'
import { useEditorStore } from '@/stores/editor-store'
import { useNavigationStore } from '@/stores/navigation-store'
import type { EditorTab } from '@/types/editor'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { chatKey, chatRefFromTabId, chatRefOfTab, chatTabId, type ChatRef } from '@/lib/chat-ref'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { MobileHeader, TopScrollEdge, useMobileContentBottom, useMobileContentOffset } from './MobileHeader'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { hasNativeTabBar, NativeShell, nativePlatform } from '@/lib/native'
import { ProviderIcon } from '@/components/editor/components/ModelSelectorPanel'
import { providerLogoName } from '@/lib/provider-logos'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import { MobileSheet } from './MobileSheet'
import { NativeFeaturesContext } from './useMobileTabs'
import { MobileSpecChatsList, type MobileSpecChatTarget } from './MobileSpecChatsList'
import { conversationPreview, MobileConversationRow } from './MobileConversationRow'
import { specKeys } from '@/lib/spec-queries'
import { PullToRefresh } from './PullToRefresh'
import { PageVisibleContext, usePageVisible } from '@/lib/page-visibility'
import { getChatDraft } from '@/lib/chat-drafts'
import { useLatest } from '@/hooks/useLatest'

const OPERON_PROVIDER_ID = 'custom'
const NO_PROVIDERS: never[] = []

function canStartChat(provider: ProviderSummary, operonModels?: ProviderModelsResponse) {
  // Operon itself is bundled even on a node with no model providers configured.
  return provider.available && (provider.id !== OPERON_PROVIDER_ID || !!operonModels?.models?.length)
}

/**
 * The open conversation's "New chat" button in the packaged apps lives in the
 * native top bar (MobileApp), which can't reach this screen's state; it asks
 * through here, and the mounted screen answers.
 */
const newChatListeners = new Set<() => void>()
export function requestNewChatFromOpenChat() {
  for (const listener of newChatListeners) listener()
}

type ChatHistoryItem = ChatHistoryListItem

interface MobileChatsScreenProps {
  specId?: number
  onOpenSpecChat: (target: MobileSpecChatTarget) => void
  keyboardOpen?: boolean
  /** Already-open editor tab when the iPad changes to the compact layout. */
  initialChatTabId?: string
  /** Inbox deep-link: open this DB chat directly. Cleared via onDeepLinkConsumed. */
  openChatId?: number | null
  openChatTitle?: string
  /** The deep-linked chat is an agent's conversation (tp 'subagent'), which keeps its model. */
  openChatSubAgent?: boolean
  onDeepLinkConsumed?: () => void
  onChatBack?: () => void
  /** The mounted Focus list is the destination behind a chat opened from it. */
  onPreviewFocus?: (preview: boolean) => void
  /**
   * Reports whether a conversation is open, so the shell can drop its top
   * context bar and bottom tab bar and give the transcript the full screen.
   */
  onImmersiveChange?: (immersive: boolean) => void
}

function chatPage(tabId: string) {
  const {
    currentWorkspaceId: workspaceId,
    currentProjectId: projectId,
    currentNodeId: nodeId,
  } = useEditorStore.getState()
  return { tabId, workspaceId, projectId, nodeId }
}

/** Conversations fetched per request; more load as the list scrolls. */
const CHATS_PAGE_SIZE = 30

/**
 * Per-workspace agent chats. Reuses the same editor-store tab model and
 * {@link ChatPanel} the desktop uses, so streaming, tool calls, approvals and
 * inline turn-diffs all come along unchanged — just single-column with a
 * list ⇄ conversation push instead of tabs.
 *
 * The editor store only holds the tabs opened this session (it isn't
 * persisted), so the list is seeded from the DB via `chatHistoryList` scoped to
 * the active workspace — otherwise switching workspace or reloading the web app
 * would show "No chats yet" even though past conversations exist.
 */
export function MobileChatsScreen(props: MobileChatsScreenProps) {
  // Keep the route above the keyed workspace UI. Opening an agent can switch
  // machines/worktrees before openChatTab returns the actual tab id.
  const workspaceId = useEditorStore((s) => s.currentWorkspaceId)
  const nodeId = useEditorStore((s) => s.currentNodeId)
  const [path, setPath] = useState(() => (props.initialChatTabId ? [chatPage(props.initialChatTabId)] : []))
  const current = path.at(-1)
  const previous = path.at(-2)
  const setOpenId = useCallback((id: string | null) => setPath(id ? [chatPage(id)] : []), [])
  const reveal = useCallback(
    (tabId: string) => {
      useSessionPanelStore.getState().setOpen(false)
      const page = chatPage(tabId)
      const index = path.findIndex(
        (p) => p.tabId === tabId && p.nodeId === page.nodeId && p.workspaceId === page.workspaceId,
      )
      // The explicit parent link should pop back, without creating a loop.
      setPath(index < 0 ? [...path, page] : path.slice(0, index + 1))
    },
    [path],
  )

  const backToChat =
    previous &&
    (() => {
      if (previous.workspaceId !== workspaceId || previous.nodeId !== nodeId) {
        useProjectStore.getState().setActiveWorkspace(previous.workspaceId, previous.projectId, previous.nodeId)
      }
      useEditorStore.getState().setActiveTab(previous.tabId)
      setPath(path.slice(0, -1))
    })

  return (
    <AgentChatNavigation value={reveal}>
      <WorkspaceChats
        key={`workspace:${nodeId ?? 'local'}:${workspaceId}`}
        {...props}
        openId={current?.tabId ?? null}
        setOpenId={setOpenId}
        backToChat={backToChat}
        previousId={previous?.workspaceId === workspaceId && previous.nodeId === nodeId ? previous.tabId : undefined}
      />
    </AgentChatNavigation>
  )
}

function WorkspaceChats({
  specId,
  onOpenSpecChat,
  keyboardOpen = false,
  openId,
  setOpenId,
  backToChat,
  previousId,
  openChatId,
  openChatTitle,
  openChatSubAgent,
  onDeepLinkConsumed,
  onImmersiveChange,
  onChatBack,
  onPreviewFocus,
}: MobileChatsScreenProps & {
  openId: string | null
  setOpenId: (id: string | null) => void
  backToChat?: () => void
  /** The conversation `backToChat` returns to, unless that one is in another workspace. */
  previousId?: string
}) {
  const intl = useIntl()
  const sessionPanelOffered = useSessionPanelStore((s) => s.owner != null && !s.open)
  const setSessionPanelOpen = useSessionPanelStore((s) => s.setOpen)
  const contentOffset = useMobileContentOffset()
  const contentBottom = useMobileContentBottom()
  const tabs = useEditorStore((s) => s.tabs)
  const currentWorkspaceId = useEditorStore((s) => s.currentWorkspaceId)
  // Another machine's workspace: its conversations are listed, opened and
  // started on that machine.
  const nodeId = useEditorStore((s) => s.currentNodeId ?? undefined)
  const createChatTab = useEditorStore((s) => s.createChatTab)
  const openChatTab = useEditorStore((s) => s.openChatTab)
  const setTabChatId = useEditorStore((s) => s.setTabChatId)
  const setActiveTab = useEditorStore((s) => s.setActiveTab)
  const closeTab = useEditorStore((s) => s.closeTab)
  // Server-reported turn status for every chat (the shell keeps the stream
  // open), so a row shows its turn running even with no panel mounted.
  const runningChats = useChatRunningStore((s) => s.runningChats)
  const isRunning = (chat: ChatRef) => runningChats.has(chatKey(chat))

  const [pickerOpen, setPickerOpen] = useState(false)
  // Subscribed for the whole screen, not just while the picker is open, so the
  // "New" tap finds the list already cached instead of waiting on a round trip
  // through the broker before the sheet can appear.
  const providersQuery = useQuery(providersQueryFor(nodeId))
  const needsModels =
    providersQuery.data?.some((provider) => provider.id === OPERON_PROVIDER_ID && provider.available) === true
  const operonModelsQuery = useQuery({
    ...providerModelsQuery(OPERON_PROVIDER_ID, nodeId),
    enabled: needsModels,
  })
  const providers = providersQuery.isSuccess ? providersQuery.data : NO_PROVIDERS
  const operonModels = operonModelsQuery.isSuccess ? operonModelsQuery.data : undefined
  const ios = nativePlatform() === 'ios'
  const [previewId, setPreviewId] = useState<string | null>(null)
  const nativePickerRequested = useRef(false)
  const livePicker = useContext(NativeFeaturesContext).liveAgentPicker
  const emptyPickerText = (failed: boolean) =>
    failed
      ? intl.formatMessage({ id: 'mobile.chats.agentsLoadFailed', defaultMessage: 'Could not load agents.' })
      : intl.formatMessage({ id: 'mobile.chats.noAgents', defaultMessage: 'No agents available on this machine.' })

  const chatTabs = useMemo(() => tabs.filter((t) => t.type === 'chat'), [tabs])
  const openTab = useMemo(() => chatTabs.find((t) => t.id === openId) ?? null, [chatTabs, openId])
  // Stays mounted under the open one, as it was left, for a swipe back to show.
  const previousTab = ios && openTab ? chatTabs.find((t) => t.id === previousId) : undefined
  const swiping = !!openTab && previewId === openTab.id

  // Persisted conversations for the active workspace, cached per workspace so a
  // switch can't leave the previous workspace's chats on screen while the new
  // ones load. `staleTime: 0` keeps the old refresh-on-return behaviour: coming
  // back from a conversation (openId → null) re-enables the query and refetches,
  // while the cached rows stay painted, so a chat just used shows up updated
  // without the list blanking.
  const {
    items: history,
    hasMore,
    isInitialLoading: loading,
    isLoadingMore: loadingMore,
    loadMore,
    refresh: refreshHistory,
  } = useChatHistoryList({
    workspaceId: currentWorkspaceId,
    nodeId,
    tp: currentWorkspaceId == null ? 'chat' : undefined,
    pageSize: CHATS_PAGE_SIZE,
    preview: true,
    enabled: specId == null && (openId === null || (!onPreviewFocus && !backToChat && swiping)),
    staleTime: 0,
  })

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (specId != null || !hasMore || loadingMore) return
    const el = e.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) loadMore()
  }

  // Open chats that aren't in the fetched history yet (freshly created, not yet
  // persisted, or created since the last refresh). Shown above the history so a
  // brand-new chat stays visible immediately.
  const { liveTabs, historyTabIds } = useMemo(() => {
    const historyIds = new Set(history.map((item) => item.id))
    const historyTabIds = new Map<number, string>()
    const liveTabs = chatTabs.filter((tab) => {
      if (tab.isSideChat) return false
      const ref = chatRefFromTabId(tab.id) ?? chatRefOfTab(tab)
      if (!ref || ref.nodeId !== nodeId || !historyIds.has(ref.chatId)) return true
      // A chat started here keeps its original tab id (and draft) after its first send.
      historyTabIds.set(ref.chatId, tab.id)
      return false
    })
    return { liveTabs, historyTabIds }
  }, [chatTabs, history, nodeId])

  const subtitle = (
    tabId: string,
    { title, preview, providerId, model }: Pick<ChatHistoryItem, 'title' | 'preview' | 'providerId' | 'model'>,
  ) => {
    const draft = getChatDraft(tabId).trim()
    if (draft)
      return intl.formatMessage({ id: 'mobile.chats.draft', defaultMessage: 'Draft · {text}' }, { text: draft })

    // A first message often doubles as the auto-generated title.
    const text = preview && conversationPreview(preview)
    if (text && text !== title && !(title.length === 48 && text.startsWith(title))) return text

    // Older machines don't send previews. Use the already loaded catalog.
    const provider = providers.find((p) => p.id === providerId)?.label ?? providerId
    const catalog = providerId
      ? queryClient.getQueryData<ProviderModelsResponse>(providerKeys.models(providerId, nodeId))
      : undefined
    return [provider, modelDisplayName(catalog, model)].filter(Boolean).join(' · ')
  }

  // A workspace switch parks the old tab. A pending notification replaces
  // the route in a layout effect, so don't clear its new tab on the same commit.
  useEffect(() => {
    if (openChatId == null && openId && !openTab) setOpenId(null)
  }, [openChatId, openId, openTab, setOpenId])

  // Tell the shell to go chrome-less while a conversation is open, and to come
  // back when we leave it — including via unmount (switching bottom tabs).
  const pageVisible = usePageVisible()
  const immersive = !!openTab && (!swiping || !!backToChat)
  const previewingFocus = !!onPreviewFocus && swiping && !backToChat
  useLayoutEffect(() => {
    if (!previewingFocus || !onPreviewFocus) return
    onPreviewFocus(true)
    return () => onPreviewFocus(false)
  }, [previewingFocus, onPreviewFocus])
  useLayoutEffect(() => {
    onImmersiveChange?.(immersive)
    return () => onImmersiveChange?.(false)
  }, [immersive, onImmersiveChange])

  // Leaving a chat that never got a DB id (nothing was sent) drops its tab, so
  // tapping New and backing out doesn't leave an empty "Chat" row in the list.
  // A typed-but-unsent draft keeps it, like any other draft.
  const discardIfUnused = (tabId: string) => {
    const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId)
    if (!tab || tab.type !== 'chat' || tab.chatId !== undefined) return
    if (getChatDraft(tabId).trim()) return
    closeTab(tabId)
  }
  const handleChatBack = () => {
    const panel = useSessionPanelStore.getState()
    if (panel.open && panel.owner === openId && openId != null) {
      panel.setOpen(false)
      return
    }
    leaveOpenChat()
    if (backToChat) return backToChat()
    onChatBack?.()
    setOpenId(null)
  }
  // Same when the screen goes away with the chat open (switching bottom tabs):
  // the open chat isn't restored, so the empty tab would land in the list.
  const leaveOpenChat = () => {
    if (openId) discardIfUnused(openId)
  }
  const leaveOpenChatRef = useLatest(leaveOpenChat)
  const onLeave = useEffectEvent(leaveOpenChat)
  useEffect(() => () => onLeave(), [])

  // A nested chat returns to the previous conversation, the first one to the list or Focus.
  useBackHandler(!!openTab, handleChatBack, {
    preview:
      openTab && (!backToChat || previousTab)
        ? { id: openTab.id, show: (show) => setPreviewId(show ? openTab.id : null) }
        : 'blank',
  })

  // Inbox deep-link: open the target chat's conversation directly (mirrors
  // openHistory). ChatPanel loads the transcript from the DB chat id. One-shot —
  // clears the pending link so re-tapping the same notification works again.
  useLayoutEffect(() => {
    if (openChatId == null) return
    const tabId = openChatTab(
      chatTabId({ nodeId, chatId: openChatId }),
      openChatTitle || 'Chat',
      undefined,
      undefined,
      openChatSubAgent || undefined,
    )
    setTabChatId(tabId, openChatId)
    setActiveTab(tabId)
    setOpenId(tabId)
    useNavigationStore.getState().requestChatLatest(openChatId)
    onDeepLinkConsumed?.()
  }, [
    nodeId,
    openChatId,
    openChatTitle,
    openChatSubAgent,
    openChatTab,
    setTabChatId,
    setActiveTab,
    setOpenId,
    onDeepLinkConsumed,
  ])

  const pickerTitle = intl.formatMessage({ id: 'mobile.chats.newChat', defaultMessage: 'New chat' })
  const pickerEmptyText =
    providersQuery.isPending || providersQuery.isFetching
      ? intl.formatMessage({ id: 'mobile.chats.loadingAgents', defaultMessage: 'Loading agents…' })
      : emptyPickerText(providersQuery.isError)
  const modelsLoading =
    needsModels && !operonModels?.models?.length && (operonModelsQuery.isFetching || !!operonModels?.modelsPending)
  const picker = useMemo(
    () => ({
      title: pickerTitle,
      emptyText: pickerEmptyText,
      agents: providers.map((p) => ({
        id: p.id,
        label: p.label,
        logo: providerLogoName(p.id) ?? undefined,
        enabled: canStartChat(p, operonModels),
        loading: p.id === OPERON_PROVIDER_ID && modelsLoading,
      })),
    }),
    [pickerTitle, pickerEmptyText, providers, operonModels, modelsLoading],
  )
  useEffect(() => {
    if (livePicker && nativePickerRequested.current) {
      void NativeShell.updateAgentSheet(picker).catch(() => {})
    }
  }, [livePicker, picker])

  const openPicker = async () => {
    const workspace = useEditorStore.getState()
    if (workspace.currentWorkspaceId !== currentWorkspaceId || (workspace.currentNodeId ?? undefined) !== nodeId) return
    if (livePicker && nativePickerRequested.current) return
    // Older shells can only take a snapshot. Use the web picker there
    // until the catalog is stable so a slow agent never blocks the others.
    const providersReady = providersQuery.isSuccess && !providersQuery.isStale && !providersQuery.isFetching
    const modelsReady =
      !needsModels ||
      (operonModelsQuery.isSuccess &&
        !operonModelsQuery.isStale &&
        !operonModelsQuery.isFetching &&
        !operonModels?.modelsPending)
    if (!providersReady || !modelsReady) {
      if (providersQuery.isStale) void providersQuery.refetch({ cancelRefetch: false })
      if (needsModels && operonModelsQuery.isStale) void operonModelsQuery.refetch({ cancelRefetch: false })
    }
    if (!hasNativeTabBar() || (!livePicker && (!providersReady || !modelsReady))) {
      setPickerOpen(true)
      return
    }
    nativePickerRequested.current = true
    try {
      await NativeShell.presentAgentSheet(picker)
    } catch {
      if (!nativePickerRequested.current) return
      nativePickerRequested.current = false
      setPickerOpen(true)
    }
  }

  // New chat from inside one (ChatGPT's compose button): the same agent picker
  // as the list's New. The current chat stays on screen until an agent is
  // picked (startChat leaves it), so dismissing the picker changes nothing.
  const newChatFromOpenChat = () => {
    void openPicker()
  }
  const onNewChat = useEffectEvent(newChatFromOpenChat)
  useEffect(() => {
    const listener = () => onNewChat()
    newChatListeners.add(listener)
    return () => {
      newChatListeners.delete(listener)
    }
  }, [])

  const startChat = useCallback(
    (providerId: string) => {
      const workspace = useEditorStore.getState()
      if (workspace.currentWorkspaceId !== currentWorkspaceId || (workspace.currentNodeId ?? undefined) !== nodeId)
        return
      // Recheck the machine's latest catalog before accepting a native pick.
      const providerState = queryClient.getQueryState<ProviderSummary[]>(providersQueryFor(nodeId).queryKey)
      const provider =
        providerState?.status === 'success' ? providerState.data?.find((p) => p.id === providerId) : undefined
      const modelState = queryClient.getQueryState<ProviderModelsResponse>(
        providerModelsQuery(OPERON_PROVIDER_ID, nodeId).queryKey,
      )
      if (!provider || !canStartChat(provider, modelState?.status === 'success' ? modelState.data : undefined)) return
      // Started from inside a chat: leave it the way Back would.
      leaveOpenChatRef.current()
      const id = createChatTab(providerId, 'Chat')
      setActiveTab(id)
      setOpenId(id)
      setPickerOpen(false)
    },
    [createChatTab, currentWorkspaceId, leaveOpenChatRef, nodeId, setActiveTab, setOpenId],
  )

  useEffect(() => {
    if (!hasNativeTabBar()) return
    const handle = NativeShell.addListener('agentPicked', ({ id }) => {
      if (!nativePickerRequested.current) return
      nativePickerRequested.current = false
      startChat(id)
    })
    const dismiss =
      livePicker &&
      NativeShell.addListener('agentSheetDismissed', () => {
        nativePickerRequested.current = false
      })
    return () => {
      if (livePicker && nativePickerRequested.current) void NativeShell.dismissAgentSheet().catch(() => {})
      nativePickerRequested.current = false
      void handle.then((h) => h.remove()).catch(() => {})
      if (dismiss) void dismiss.then((h) => h.remove()).catch(() => {})
    }
  }, [startChat, livePicker])

  // Opening a chat from the list shows its newest message. Only coming back to
  // one (Back from a nested chat or a page over it) returns to the reading position.
  const openChat = ({ id, chatId }: Pick<EditorTab, 'id' | 'chatId'>) => {
    if (chatId != null) useNavigationStore.getState().requestChatLatest(chatId)
    setActiveTab(id)
    setOpenId(id)
  }

  // Reopen a persisted conversation: create/focus its tab and hand the DB chat
  // id to ChatPanel, which loads the transcript via `chatHistoryGet`. Mirrors
  // the desktop chat-history dropdown (EditorTabs).
  //
  // Follow the tab id `openChatTab` hands back, not `chat:<dbId>`: a chat started
  // in this session already has a tab under a random id, and openChatTab reuses
  // it. Trusting the requested id left `openId` pointing at a tab that does not
  // exist, so tapping the conversation you had just been in did nothing while
  // every other row opened fine.
  const openHistory = (item: ChatHistoryItem) => {
    const isSubAgent = item.tp === 'subagent' || item.tp === 'workflow-agent'
    const tabId = openChatTab(
      chatTabId({ nodeId, chatId: item.id }),
      item.title,
      undefined,
      item.providerId ?? undefined,
      isSubAgent || undefined,
    )
    setTabChatId(tabId, item.id)
    openChat({ id: tabId, chatId: item.id })
  }

  // Conversation view is deliberately chrome-less: the shell's context bar and
  // tab bar are hidden (see onImmersiveChange) and there is no header row at all
  // — the back affordance floats over the transcript so it costs zero layout
  // height, leaving the whole screen to the conversation. No safe-area insets
  // here: the transcript runs from edge to edge, under the status bar and the
  // floating back button at the top and under the floating composer at the
  // bottom, which clears the home indicator (or the keyboard) itself (ChatPanel).
  // The agent picker for New: the list's button and, inside a chat, the bar's.
  const pickerSheet = (
    <MobileSheet open={pickerOpen} onClose={() => setPickerOpen(false)} title={pickerTitle}>
      {providers.length === 0 ? (
        <p className="px-2 py-6 text-center text-base text-muted-foreground">{pickerEmptyText}</p>
      ) : (
        <div className="space-y-0.5">
          {providers.map((provider) => (
            <button
              key={provider.id}
              type="button"
              disabled={!canStartChat(provider, operonModels)}
              onClick={() => startChat(provider.id)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-3 text-left text-base text-foreground/85 enabled:hover:bg-row-hover disabled:opacity-45"
            >
              <ProviderIcon id={provider.id} size={18} />
              {provider.label}
              {provider.id === OPERON_PROVIDER_ID && modelsLoading && <Loader2 className="size-4 animate-spin" />}
            </button>
          ))}
        </div>
      )}
    </MobileSheet>
  )

  const floatingButton =
    'absolute z-30 grid size-11 place-items-center rounded-full border border-border/50 bg-background/70 text-muted-foreground active:bg-accent-active'
  const conversation = (tab: EditorTab, shown: boolean) => (
    <div className={cn('absolute inset-0 flex flex-col bg-background', !shown && 'invisible')} inert={!shown}>
      {/* The transcript scrolls under the clock and the floating buttons, as every page does. */}
      <TopScrollEdge height="calc(env(safe-area-inset-top) + 4.5rem)" />
      {/* In the packaged apps the back button is the native top bar's (see
          MobileApp / NativeShell); it reaches us through the back-handler
          stack registered above. */}
      {!hasNativeTabBar() && (
        <button
          type="button"
          onClick={handleChatBack}
          aria-label={intl.formatMessage({ id: 'common.back', defaultMessage: 'Back' })}
          // Same translucent treatment as the metrics pills above the composer:
          // `bg-background/70`, no backdrop blur, so every floating control in
          // the conversation reads the same way over the transcript.
          className={cn(floatingButton, 'left-2')}
          style={{ top: 'calc(env(safe-area-inset-top) + 0.25rem)' }}
        >
          <ArrowLeft className="size-5" />
        </button>
      )}
      {/* On the right, as in ChatGPT: New chat, then the Session panel (which
          holds the context and quota read-outs too), sharing one capsule.
          The apps put both in the native bar. */}
      {!hasNativeTabBar() && (
        <div
          className="absolute right-2 z-30 flex h-11 items-center rounded-full border border-border/50 bg-background/70 text-muted-foreground"
          style={{ top: 'calc(env(safe-area-inset-top) + 0.25rem)' }}
        >
          {specId == null && (
            <button
              type="button"
              onClick={newChatFromOpenChat}
              aria-label={intl.formatMessage({ id: 'mobile.chats.newChat', defaultMessage: 'New chat' })}
              className="grid size-[42px] place-items-center rounded-full active:bg-accent-active"
            >
              <SquarePen className="size-[18px]" />
            </button>
          )}
          {sessionPanelOffered && (
            <button
              type="button"
              onClick={() => setSessionPanelOpen(true)}
              aria-label={intl.formatMessage({ id: 'editor.agentPanel.open', defaultMessage: 'Session panel' })}
              className="grid size-[42px] place-items-center rounded-full active:bg-accent-active"
            >
              <SessionPanelIcon className="size-[18px]" />
            </button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        {/* Keyed like the desktop tabs (App.tsx): starting a new chat from
            inside one (the native compose button) must mount a fresh panel.
            Reused, it kept the old chat's state and never restored the
            last-used mode / effort, which is read once, on mount. */}
        <ChatPanel
          key={tab.mountRev ? `${tab.id}#${tab.mountRev}` : tab.id}
          chatId={tab.id}
          providerId={tab.providerId}
          mobileKeyboardOpen={keyboardOpen}
        />
      </div>
    </div>
  )

  const isEmpty = specId == null && !loading && liveTabs.length === 0 && history.length === 0

  // Pull to refresh: the spec's chats come from the spec view, everything else
  // from the workspace's chat history.
  const refreshList = () =>
    specId != null ? queryClient.refetchQueries({ queryKey: specKeys.view(specId) }) : refreshHistory()

  const list = (!openTab || (ios && !onPreviewFocus)) && (
    <div className={cn('flex h-full flex-col', immersive && 'invisible')} inert={immersive}>
      <MobileHeader
        actions={
          specId != null
            ? []
            : [
                {
                  id: 'new',
                  label: intl.formatMessage({ id: 'common.new', defaultMessage: 'New' }),
                  icon: <SquarePen className="size-[18px]" />,
                  symbol: 'square.and.pencil',
                  onClick: openPicker,
                },
              ]
        }
      />

      {isEmpty ? (
        <PullToRefresh onRefresh={refreshList} indicatorTop={contentOffset}>
          <EmptyChats onNew={openPicker} topOffset={contentOffset} />
        </PullToRefresh>
      ) : (
        <PullToRefresh
          onRefresh={refreshList}
          indicatorTop={contentOffset}
          className="p-2"
          style={{ paddingTop: `calc(${contentOffset} + 0.5rem)`, paddingBottom: `calc(${contentBottom} + 0.5rem)` }}
          onScroll={handleScroll}
        >
          {specId != null ? (
            <MobileSpecChatsList key={specId} specId={specId} onOpenChat={onOpenSpecChat} />
          ) : (
            <>
              {liveTabs.map((tab) => (
                <MobileConversationRow
                  key={tab.id}
                  className="w-full px-3 hover:bg-row-hover"
                  onClick={() => openChat(tab)}
                  icon={<AgentAvatar provider={tab.providerId} size="lg" />}
                  label={tab.title}
                  subtitle={subtitle(tab.id, { ...tab, model: tab.options?.modelId })}
                  running={tab.chatId != null && isRunning({ nodeId: tab.nodeId, chatId: tab.chatId })}
                />
              ))}

              {history.map((item) => (
                <MobileConversationRow
                  key={item.id}
                  className="w-full px-3 hover:bg-row-hover"
                  onClick={() => openHistory(item)}
                  icon={<AgentAvatar provider={item.providerId} size="lg" />}
                  label={item.title}
                  subtitle={subtitle(historyTabIds.get(item.id) ?? chatTabId({ nodeId, chatId: item.id }), item)}
                  running={isRunning({ nodeId, chatId: item.id })}
                  updatedAt={item.updatedAt}
                />
              ))}

              {loadingMore && (
                <div className="flex items-center justify-center gap-2 py-4 text-[13px] text-muted-foreground/70">
                  <Loader2 className="size-3.5 animate-spin" />
                  <FormattedMessage id="mobile.chats.loading" defaultMessage="Loading…" />
                </div>
              )}

              {loading && history.length === 0 && liveTabs.length === 0 && <ChatsListSkeleton />}
            </>
          )}
        </PullToRefresh>
      )}
    </div>
  )

  return (
    <div className="relative h-full" hidden={previewingFocus}>
      {list}
      {[previousTab, openTab].map((tab) => {
        if (!tab) return null
        const shown = swiping === (tab !== openTab)
        return (
          <PageVisibleContext key={tab.id} value={pageVisible && shown}>
            {conversation(tab, shown)}
          </PageVisibleContext>
        )
      })}
      {pickerSheet}
    </div>
  )
}

function EmptyChats({ onNew, topOffset }: { onNew: () => void; topOffset: string }) {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center"
      style={{ paddingTop: topOffset }}
    >
      <div className="flex size-14 items-center justify-center rounded-xl border border-border/50 bg-muted/30">
        <MessageSquarePlus className="size-6 text-muted-foreground/70" />
      </div>
      <div className="space-y-1">
        <p className="text-base font-medium text-foreground/85">
          <FormattedMessage id="mobile.chats.emptyTitle" defaultMessage="No chats yet" />
        </p>
        <p className="text-[13px] text-muted-foreground">
          <FormattedMessage id="mobile.chats.emptyDesc" defaultMessage="Start a conversation with an agent." />
        </p>
      </div>
      <button
        type="button"
        onClick={onNew}
        className="rounded-lg border border-border/50 bg-muted/30 px-4 py-2 text-base font-medium text-foreground/85 hover:bg-row-hover"
      >
        <FormattedMessage id="mobile.chats.newChat" defaultMessage="New chat" />
      </button>
    </div>
  )
}

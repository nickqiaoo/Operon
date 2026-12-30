import { useCallback, useEffect, useLayoutEffect, useMemo, type ReactNode, type RefObject } from 'react'
import { usePromptInputActions } from '@/components/ai-elements/prompt-input'
import { useThreadAppResults } from '@/components/mcp-apps/use-thread-app-results'
import { useChatNotifications } from '@/hooks/useNotification'
import { useVisibleChatInboxRead } from '@/hooks/useVisibleChatInboxRead'
import { botsOn } from '@/lib/bot-queries'
import { isCanvasChatId } from '@/lib/canvas-utils'
import { onNode, useChatNodeId } from '@/lib/chat-api-context'
import { claimChatInput } from '@/lib/chat-drafts'
import { chatHistoryKeys, useTurnDiffs } from '@/lib/chat-queries'
import { pullsInReplies } from '@/lib/reply-pulls'
import { resolveCitationFile } from '@/lib/file-citation'
import {
  ChatDirectoryProvider,
  FileOpenProvider,
  useFileOpenHandler,
  type FileOpenHandler,
} from '@/lib/file-open-context'
import { hasNativeTabBar } from '@/lib/native'
import { hasNativeComposer } from '@/lib/native-composer'
import { isDraftChatTab } from '@/lib/new-chat'
import { queryClient } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import type { VoiceCall } from '@/lib/voice'
import { useEditorStore } from '@/stores/editor-store'
import { findWorkspaceOn, useProjectStore } from '@/stores/project-store'
import { useStreamingStore } from '@/stores/streaming-store'
import type { EditorTab } from '@/types/editor'
import { SESSION_PANEL_PAD_CLASS } from '../agent/AgentPanel'
import { CanvasChatBanner } from '../components/CanvasChatBanner'
import { ConversationLoading } from '../components/ConversationLoading'
import { ChatLoadFailed } from '../components/RemoteChatStatus'
import { extractTodosFromPart, isTodoWriteTool } from '../components/TodoWriteRenderer'
import type { LiveTranscripts, updateTranscript } from '../components/voice-messages'
import type { VoiceBinding } from '../components/VoiceChat'
import { useAgentSwitch } from '../hooks/useAgentSwitch'
import { useAttachmentLoader } from '../hooks/useAttachmentLoader'
import { useCacheExpiryNotice } from '../hooks/useCacheExpiryNotice'
import { useChatActions } from '../hooks/useChatActions'
import { useChatHistory } from '../hooks/useChatHistory'
import { useChatPanelEffects } from '../hooks/useChatPanelEffects'
import { useChatRuntime } from '../hooks/useChatRuntime'
import type { DynamicModel } from '../hooks/useModelManagement'
import { useRecentDerivedState } from '../hooks/useRecentDerivedState'
import { useRewindController } from '../hooks/useRewindController'
import { useSendToModels } from '../hooks/useSendToModels'
import { extractContextCompaction } from '../utils/chatMetadata'
import { AgentSwitchConfirm, MobileSheets, RewindDialogs } from './ChatDialogs'
import { ComposerDock } from './ComposerDock'
import type { ConnectionState } from './ComposerNotices'
import { useChatSessionStore } from './session-store'
import { SessionPanel, sessionPanelProvider, useSessionPanelPlacement } from './SessionPanel'
import { Transcript } from './Transcript'
import { useChatIdentity, type ChatIdentity, type CoordinatorScope } from './useChatIdentity'
import { useCompact } from './useCompact'
import { useComposerSubmit } from './useComposerSubmit'
import { useDraftWorktree } from './useDraftWorktree'
import { useGoalMode } from './useGoalMode'
import { useHistoryStatus, useReadOnlyReason } from './useHistoryStatus'
import { usePanelLayout } from './usePanelLayout'
import { useSessionUsage } from './useSessionUsage'
import { useSteerQueue, useTranscriptSync } from './useSteerQueue'
import { useLoadedTurnSettings, useTurnControls } from './useTurnControls'
import { useTurnSettings } from './useTurnSettings'
import { useVoiceBinding } from './useVoiceBinding'

export interface ChatSessionProps {
  chatId: string
  providerId?: string
  /** A Project's thread: it doesn't register or activate a Workbench tab. */
  embeddedThread?: EditorTab
  coordinator?: CoordinatorScope
  coordinatorTitle?: string
  emptyState?: ReactNode
  conversationHeader?: ReactNode
  composerHeader?: ReactNode
  mobileKeyboardOpen?: boolean
  floatingHeader?: boolean
  visible: boolean
  /** The voice call outlives this component (see `ChatPanel`). */
  setVoiceSlot: VoiceBinding['setSlot']
  voiceRef: RefObject<VoiceCall | null>
  transcripts: LiveTranscripts
  onTranscript: (event: Parameters<typeof updateTranscript>[1]) => void
}

/**
 * One open conversation. Runs it (every hook below) and lays out its parts:
 *
 *   Transcript     messages; the only part that gets `messages`
 *   ComposerDock   notices, what is queued, the composer
 *   SessionPanel   the cards beside the chat
 *   dialogs        rewinding, moving to another agent, the phone's sheets
 *
 * This component renders again for every piece of a streaming reply. The parts
 * are memoized and must stay out of that: hand them values that change only
 * when what they show does, never `messages` or a fresh object. State that
 * several parts share, but this component does not need, goes in the
 * conversation's store (`session-store.ts`).
 */
export function ChatSession({
  chatId,
  providerId,
  embeddedThread,
  coordinator,
  coordinatorTitle,
  emptyState,
  conversationHeader,
  composerHeader,
  mobileKeyboardOpen = false,
  floatingHeader = false,
  visible,
  setVoiceSlot,
  voiceRef,
  transcripts,
  onTranscript,
}: ChatSessionProps) {
  const chat = useChatIdentity({ chatId, providerId, embeddedThread, coordinator, coordinatorTitle })
  const { tab, dbChatId, nodeId, workspaceId, isMobile, isProjectMainChat } = chat
  const { rootRef, dockRef, pillsRef, gutter } = usePanelLayout(isMobile)
  const { setInput } = usePromptInputActions()
  const updateTabTitle = useEditorStore((state) => state.updateTabTitle)
  const updateTabProviderId = useEditorStore((state) => state.updateTabProviderId)
  const openChatTab = useEditorStore((state) => state.openChatTab)
  const setTabChatId = useSetTabChatId()
  useVisibleChatInboxRead(dbChatId, visible, nodeId)

  // --- The conversation: what a turn runs with, the turns, the saved messages ---
  const settings = useTurnSettings(chat)
  const { model, selectedModel, activeProviderId, setModel, setThinkingEffort } = settings
  const { sendToAvailableModels, loadGlobalModels } = useSendToModels({
    providerId,
    availableModels: settings.availableModels,
  })
  const runtime = useChatRuntime({
    chatId,
    refreshOnForeground: isMobile && visible,
    isSubAgent: tab?.isSubAgent,
    dbChatId,
    providerId,
    selectedModelProviderId: selectedModel?.providerId,
    selectedModelId: selectedModel?.id,
    supportsDynamicSwitch: settings.supportsDynamicSwitch,
    model,
    currentMode: settings.planArmed && !settings.separatePlan ? 'plan' : settings.currentMode,
    planMode: settings.separatePlan ? settings.planArmed : undefined,
    forcedModeId: settings.forcedPermission,
    currentServiceTier: settings.currentServiceTier,
    thinkingEffort: settings.thinkingEffort,
    thinkingEffortValues: settings.thinkingEffortValues,
    defaultThinkingEffort: selectedModel?.defaultEffort,
    currentWorkspaceId: workspaceId,
    draftLocalDir: tab?.additionalSshEnvironments?.find((env) => env.id === 'local')?.cwd,
    draftAdditionalSshEnvironmentIds: tab?.additionalSshEnvironments?.map((env) => env.id),
    draftSshEnvironmentId: tab?.sshEnvironment?.id,
    autoRun: tab?.options?.autoRun,
    setTabChatId,
  })
  const {
    historyDbChatId,
    dbChatIdRef,
    messages,
    status,
    chatError,
    reconnecting,
    reconnectFailed,
    retryReconnect,
    sendMessage,
    stop,
    setMessages,
    onHistoryLoaded,
    nodeTurnActive,
    isGenerating,
    turnSettling,
    canDynamicSwitch,
  } = runtime
  // Set the moment the first send is answered, before the tab knows.
  const liveChatId = dbChatId ?? dbChatIdRef.current
  useThreadAppResults(messages, dbChatId, nodeId)
  useStreamingFlag(chatId, isGenerating, visible)
  useTabInput(chat)
  const controls = useTurnControls(chat, settings, runtime)

  const history = useChatHistory(historyDbChatId, setMessages, tab?.options?.timestamp)
  const { historyLoaded, loadedProviderId, loadedParentChat, loadedBot } = history
  useLoadedTurnSettings(chat, settings, history)
  useChatNotifications(status, messages, {
    botWorker: loadedParentChat?.botWorker,
    botHome: chat.isBotHome,
    bot:
      loadedBot &&
      (queryClient.getQueryData(botsOn(nodeId).queryKey)?.find((bot) => bot.id === loadedBot.id) ?? loadedBot),
    botName: chat.isBotHome ? coordinatorTitle : undefined,
    providerId: activeProviderId ?? loadedProviderId,
    modelLabel: selectedModel?.label,
    providerGroup: selectedModel?.group,
  })
  // Once initial history settles the chat may attach to a turn running on the
  // node (see the attach rule in useChatRuntime).
  useEffect(() => {
    if (historyLoaded) onHistoryLoaded()
  }, [historyLoaded, historyDbChatId, onHistoryLoaded])

  // --- Where it runs ---
  // The agent works on files of another host: nothing here can open, annotate or review them.
  // Not the case for a tab showing another machine's chat: its workspace is on
  // that machine, and so are the file browser, Review and terminal beside it.
  const sshEnvironment = history.loadedSshEnvironment ?? tab?.sshEnvironment
  const runsElsewhere = !!sshEnvironment
  const workspaceDir = useProjectStore((s) => findWorkspaceOn(s, nodeId, workspaceId)?.worktreePath ?? null)
  const reviewCwd = runsElsewhere ? null : coordinator ? (coordinator.cwd ?? null) : workspaceDir
  const openFile = useOpenFile(chat, reviewCwd, runsElsewhere)
  const turnDiffs = useTurnDiffs(dbChatId, reviewCwd, status, nodeTurnActive)
  // Agent and workspace stay open to change until the first send.
  const isDraft =
    (!isMobile || (tab?.providerId ?? providerId) === 'custom') &&
    isDraftChatTab(tab) &&
    !isCanvasChatId(chatId) &&
    messages.length === 0 &&
    status === 'ready' &&
    liveChatId === undefined

  // --- What the parts show about it ---
  const historyStatus = useHistoryStatus(chat, history, historyDbChatId, messages.length === 0)
  const readOnlyReason = useReadOnlyReason(chat, history, runsElsewhere)
  const derived = useRecentDerivedState({ chatId, messages, historyLoaded, isTodoWriteTool, extractTodosFromPart })
  const usage = useSessionUsage({ chat, settings, messages, derived, visible, isGenerating })
  const { showCacheExpiredNotice, dismissCacheExpiredNotice } = useCacheExpiryNotice({
    isClaudeCode: activeProviderId === 'claude-code',
    messages,
    isGenerating,
    lastMessageAt: history.loadedUpdatedAt,
  })
  const connection = useMemo<ConnectionState>(
    () => ({
      error: status === 'error' ? chatError : undefined,
      reconnecting,
      reconnectFailed,
      retry: retryReconnect,
    }),
    [status, chatError, reconnecting, reconnectFailed, retryReconnect],
  )
  const panelProviderId = sessionPanelProvider(settings)
  const panel = useSessionPanelPlacement(chat, { rootRef, providerId: panelProviderId, visible })

  // --- What the user can do with it ---
  const botManaged = chat.isBotHome || !!loadedParentChat?.botWorker
  const handleStop = useCallback(() => {
    void stop()
  }, [stop])
  const {
    handleSubmit: submitMessage,
    handleSendTo,
    handleSendToTab,
  } = useChatActions(sendMessage, openChatTab, activeProviderId)
  const goal = useGoalMode(chat, settings, runtime, botManaged)
  const prepareWorktree = useDraftWorktree(chat)
  const submit = useComposerSubmit({
    chat,
    settings,
    goal,
    runtime,
    submitMessage,
    setTabChatId,
    runsElsewhere,
    isDraft,
    prepareWorktree,
    voiceRef,
    visible,
    compact: useCompact(chat, settings, dbChatIdRef),
    historyLoading: historyStatus.loading,
  })
  const queue = useSteerQueue(chat, runtime, runsElsewhere)
  useTranscriptSync(chat, runtime, historyLoaded)
  const voice = useVoiceBinding({
    chat,
    runtime,
    setTabChatId,
    prepareWorktree,
    setSlot: setVoiceSlot,
    allowed: !botManaged,
    isDraft: isDraft && !runsElsewhere,
  })
  const rewind = useRewindController({ dbChatId, coordinator })

  useEffect(() => {
    // Native sheets take a snapshot of the items when they open.
    if (visible && isProjectMainChat && (hasNativeTabBar() || hasNativeComposer())) loadGlobalModels()
  }, [visible, isProjectMainChat, loadGlobalModels])
  const handleAgentSwitched = useCallback(
    (next: DynamicModel) => {
      updateTabProviderId(chatId, next.providerId)
      setModel(next.id)
      setThinkingEffort(next.defaultEffort ?? 'high')
    },
    [chatId, setModel, setThinkingEffort, updateTabProviderId],
  )
  const agentSwitch = useAgentSwitch({
    enabled: isProjectMainChat,
    chatId: dbChatId,
    providerId,
    models: sendToAvailableModels,
    onSwitched: handleAgentSwitched,
  })

  useChatPanelEffects({
    chatId,
    autoRun: tab?.options?.autoRun,
    input: tab?.options?.input,
    timestamp: tab?.options?.timestamp,
    historyLoaded,
    isGenerating,
    messagesLength: messages.length,
    sendMessage,
    setInput,
    // A sub-agent tab opens as "Agent: <task>"; its first message is the
    // parent's long dispatch prompt ("Work in /path… You are the PLANNER…"),
    // which made every child tab read the same.
    firstUserTitle: tab?.isSubAgent ? null : derived.firstUserTitle,
    tabTitle: tab?.title,
    updateTabTitle,
  })

  return (
    <ChatDirectoryProvider value={reviewCwd}>
      <FileOpenProvider value={openFile}>
        <div
          ref={rootRef}
          className={cn(
            'h-full flex flex-col relative',
            // Desktop: the session cards get a column of their own and the chat (composer
            // included) slides over to make room, in step with the cards sliding in.
            // Same duration and curve as the right panel (PANEL_ANIMATION_DURATION /
            // usePanelAnimation): closing the right panel restores the Session cards, so
            // both run at once. On different curves the right panel gave its room back
            // faster than the padding took it, the column overshot its final width and
            // then visibly sprang back at the end.
            !isMobile && 'transition-[padding-right] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
            !isMobile && panel.open && panel.fits && SESSION_PANEL_PAD_CLASS,
          )}
        >
          {isCanvasChatId(chatId) && <CanvasChatBanner chatId={chatId} />}
          <Transcript
            chat={chat}
            rootRef={rootRef}
            visible={visible}
            messages={messages}
            status={status}
            isGenerating={isGenerating}
            turnSettling={turnSettling}
            onStop={handleStop}
            transcripts={transcripts}
            onTranscript={onTranscript}
            history={historyStatus}
            hasMore={history.hasMore}
            loadingMore={history.loadingMore}
            loadMore={history.loadMore}
            emptyState={emptyState}
            conversationHeader={conversationHeader}
            floatingHeader={floatingHeader}
            sessionProviderId={panelProviderId}
            runsElsewhere={runsElsewhere}
            reviewCwd={reviewCwd}
            turnDiffs={turnDiffs}
            models={sendToAvailableModels}
            onModelsOpen={loadGlobalModels}
            onSendTo={handleSendTo}
            onSendToTab={handleSendToTab}
            onPermissionDecide={controls.decidePermission}
            onAnswerQuestion={
              !isGenerating || (settings.supportsInjection && !!liveChatId) ? queue.answerQuestion : undefined
            }
            rewindedCheckpoint={rewind.rewindedCheckpoint}
            onRewind={rewind.handleRewindToCheckpoint}
            onUndoRewind={rewind.handleUndoRewind}
          />
          <ComposerDock
            chat={chat}
            liveChatId={liveChatId}
            dockRef={dockRef}
            pillsRef={pillsRef}
            gutter={gutter}
            visible={visible}
            hidden={historyStatus.loading || historyStatus.failed}
            status={status}
            isGenerating={isGenerating}
            turnSettling={turnSettling}
            canDynamicSwitch={canDynamicSwitch}
            onStop={handleStop}
            onSubmit={submit}
            queue={queue}
            settings={settings}
            controls={controls}
            goal={goal}
            usage={usage}
            usageInPanel={panelProviderId != null}
            onSwitchAgent={isProjectMainChat ? agentSwitch.requestSwitch : undefined}
            otherAgentModels={agentSwitch.otherAgentModels}
            onModelsOpen={loadGlobalModels}
            voice={voice}
            botManaged={botManaged}
            header={composerHeader}
            connection={connection}
            compactingInTurn={extractContextCompaction(messages.at(-1))?.status === 'in_progress'}
            compacted={derived.compactedInfo}
            cacheExpired={showCacheExpiredNotice}
            onDismissCacheExpired={dismissCacheExpiredNotice}
            todos={derived.latestTodos}
            isDraft={isDraft}
            savedProviderId={loadedProviderId ?? undefined}
            sshEnvironment={sshEnvironment}
            readOnlyReason={readOnlyReason}
            mobileKeyboardOpen={mobileKeyboardOpen}
          />
          {historyStatus.showLoading && <ConversationLoading />}
          {historyStatus.failed && <ChatLoadFailed nodeId={nodeId} error={history.loadError} onRetry={history.retry} />}
          <SessionPanel
            chat={chat}
            liveChatId={liveChatId}
            open={panel.open}
            fits={panel.fits}
            visible={visible}
            running={status === 'submitted' || status === 'streaming'}
            providerId={panelProviderId}
            settings={settings}
            usage={usage}
            cwd={reviewCwd}
            sshEnvironment={sshEnvironment}
            parentChat={loadedParentChat}
            pulls={pullsInReplies(messages).join(' ')}
          />
          <RewindDialogs
            chatId={dbChatId}
            target={rewind.rewindTarget}
            conflicts={rewind.pendingConflicts}
            onConfirm={rewind.confirmRewind}
            onCancel={rewind.cancelRewind}
            onConfirmConflicts={rewind.confirmConflicts}
            onDismissConflicts={rewind.dismissConflicts}
          />
          {isProjectMainChat && (
            <AgentSwitchConfirm agentSwitch={agentSwitch} fallbackName={selectedModel?.group ?? providerId ?? ''} />
          )}
          {isMobile && <MobileSheets chat={chat} reviewCwd={reviewCwd} />}
        </div>
      </FileOpenProvider>
    </ChatDirectoryProvider>
  )
}

/** Records that a tab's conversation was saved, and lets the lists of chats know there is a new one. */
function useSetTabChatId() {
  const nodeId = useChatNodeId()
  return useCallback(
    (tabId: string, id: number) => {
      useEditorStore.getState().setTabChatId(tabId, id)
      // A fast first turn can start and finish before the sidebar sees a running chat.
      void queryClient.invalidateQueries({ queryKey: onNode(chatHistoryKeys.recent(), nodeId) })
    },
    [nodeId],
  )
}

/** Tells the tab strip and the sidebar that this chat is replying. */
function useStreamingFlag(chatId: string, isGenerating: boolean, visible: boolean) {
  const setStreaming = useStreamingStore((s) => s.setStreaming)
  const clearUnseen = useStreamingStore((s) => s.clearUnseen)
  useEffect(() => {
    setStreaming(chatId, isGenerating)
    // All ChatPanels stay mounted across workspaces. Only clear the unseen
    // badge if this tab is the one the user is actually viewing.
    if (!isGenerating && visible) clearUnseen([chatId])
    return () => setStreaming(chatId, false)
  }, [chatId, isGenerating, setStreaming, clearUnseen, visible])
}

/** Puts what the tab was opened with (text, an attachment) in the composer. */
function useTabInput({ chatId, tab }: ChatIdentity) {
  const { setInput, attachments } = usePromptInputActions()
  const clearTabInputAttachment = useEditorStore((state) => state.clearTabInputAttachment)
  useAttachmentLoader(tab?.options?.inputAttachment, chatId, attachments.add, clearTabInputAttachment)
  const input = tab?.options?.input
  const timestamp = tab?.options?.timestamp
  useLayoutEffect(() => {
    if (!input) return
    if (!claimChatInput(chatId, `${chatId}:${timestamp ?? 'no-ts'}:${input}`)) return
    setInput(input)
  }, [chatId, setInput, input, timestamp])
}

/** Opens a file the chat cites. On a phone there is no side file viewer: it opens in a sheet over the chat. */
function useOpenFile({ isMobile }: ChatIdentity, cwd: string | null, runsElsewhere: boolean): FileOpenHandler | null {
  const inherited = useFileOpenHandler()
  const session = useChatSessionStore()
  const openOnMobile = useCallback<FileOpenHandler>(
    (path, options) => {
      const absolute = resolveCitationFile(cwd, path)
      if (absolute) session.setState({ mobilePreview: { path: absolute, ...options, nonce: Date.now() } })
    },
    [cwd, session],
  )
  if (runsElsewhere) return null
  return isMobile ? openOnMobile : inherited
}

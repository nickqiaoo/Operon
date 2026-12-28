'use client';

import { useChatPromptSuggestion } from '@/stores/chat-prompt-suggestion-store';
import { toast } from 'sonner';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createdPulls } from '@/lib/created-pulls';
import { reviewMode, reviewModeAllowed } from '@shared/permission-modes';
import { isTypingTarget } from '@/lib/shadcn-react/message-scroller/components';
import { FormattedMessage, useIntl } from 'react-intl';
import type { FileUIPart } from 'ai';
import type { EditorTab } from '@/types/editor';
import { ChartPie, Gauge, Loader2, Server } from 'lucide-react';
import { AgentPanel, SESSION_PANEL_PAD_CLASS, type SessionUsageCard } from './agent/AgentPanel';
import type { OperonSkillDTO } from './agent/agentControl';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  type ConversationScrollHandle,
} from '@/components/ai-elements/conversation';
import { useNavigationStore } from '@/stores/navigation-store';
import { buildChatNavigatorEntries, ChatNavigator } from './components/ChatNavigator';
import { pickEffort } from '@/lib/effort-levels';
import { hasNativeComposer } from '@/lib/native-composer';
import { registerSelectionAsk } from '@/lib/selection-ask';
import { hasNativeTabBar, nativePlatform, nativeTopBarTakesSpace } from '@/lib/native';
import { getSelectedNodeId } from '@/lib/web-auth';
import { ConversationLoading } from './components/ConversationLoading';
import { ScrollTopLoader } from './components/ScrollTopLoader';
import {
  usePromptInputActions,
} from '@/components/ai-elements/prompt-input';
import type { PromptInputFile } from '@/components/ai-elements/prompt-input-context';
import { ChatApiProvider, onNode, useChatApi, useChatNodeId, useChatRef, useChatTransport } from '@/lib/chat-api-context';
import { useEditorStore } from '@/stores/editor-store';
import { isOnNode, useExternalAgentsStore } from '@/stores/external-agents-store';
import { chatRefFromTabId, parseWorkspaceBucketKey, sameNode } from '@/lib/chat-ref';
import { useStreamingStore } from '@/stores/streaming-store';
import {
  Context,
  ContextContent,
  ContextDetailedContent,
  contextSummary,
  ContextTrigger,
} from '@/components/ai-elements/context';
import { MobileContextUsage } from './components/MobileContextUsage';
import { useIsMobileShell } from '@/hooks/useIsMobile';
import { useModelManagement, type SlashCommandItem } from './hooks/useModelManagement';
import { useChatHistory } from './hooks/useChatHistory';
import { ChatLoadFailed, RemoteMachineLabel } from './components/RemoteChatStatus';
import { normalizeHistoryMessages } from './hooks/useChatHistory';
import { mergeServerTail, TAIL_SYNC_SIZE } from './utils/merge-server-tail';
import { useAttachmentLoader } from './hooks/useAttachmentLoader';
import { AnnotationTray, annotationToFiles } from './AnnotationTray';
import { SelectionToolbar, type SelectionAction } from '@/components/ui/selection-toolbar';
import { openSideChat } from '@/lib/side-chat';
import { useProviderSupportsSideChat } from '@/lib/provider-queries';
import { useVoiceEnabled } from '@/lib/voice-queries';
import { useAnnotationsStore, annotationsForWorkspace } from '@/stores/annotations-store';
import { LineCommentTray } from './comments/LineCommentTray';
import { SelectedTextTray } from './comments/SelectedTextTray';
import { AppContextTray } from './comments/AppContextTray';
import {
  useSelectedTextStore,
  selectedTextForChat,
  selectedTextToFile,
  type SelectedTextSnippet,
} from '@/stores/selected-text-store';
import {
  useLineCommentsStore,
  lineCommentsForWorkspace,
  lineCommentToFile,
} from '@/stores/line-comments-store';
import { useAnnotationSendStore } from '@/stores/annotation-send-store';
import { prepareOutgoingMessage, restoreSteerDraft, takeSteerDraft, useChatActions } from './hooks/useChatActions';
import { useRecentDerivedState } from './hooks/useRecentDerivedState';
import { extractContextCompaction, extractContextUsage, extractDetachable, extractRetry, extractReviewing } from './utils/chatMetadata';
import { ToolReviewContext } from './components/tool-review-context';
import { ToolDetachContext } from './components/tool-detach-context';
import { useChatIndexState } from './hooks/useChatIndexState';
import { useRewindController } from './hooks/useRewindController';
import { useChatPanelEffects } from './hooks/useChatPanelEffects';
import { useSendToModels } from './hooks/useSendToModels';
import { useAgentSwitch } from './hooks/useAgentSwitch';
import type { DynamicModel } from './hooks/useModelManagement';
import { AgentSwitchDialog } from './components/AgentSwitchDialog';
import { useChatRuntime } from './hooks/useChatRuntime';
import { useClaudeUsagePolling } from './hooks/useClaudeUsagePolling';
import { useCodexUsagePolling } from './hooks/useCodexUsagePolling';
import { useCacheExpiryNotice } from './hooks/useCacheExpiryNotice';
import { useChatSessionControls } from './hooks/useChatSessionControls';
import { MessagesList } from './components/MessagesList';
import { ChatDbIdContext, ChatProviderIdContext } from './components/chat-db-id-context';
import { changedOwnFiles, chatHistoryKeys, useAntigravityUsage, useGrokUsage, useTurnDiffs } from '@/lib/chat-queries';
import { ChatComposer } from './components/ChatComposer';
import { DraftChatBar } from './components/DraftChatBar';
import { EnvironmentPicker } from './components/EnvironmentPicker';
import { isDraftChatTab, moveDraftToWorkspace } from '@/lib/new-chat';
import { draftWorktreeIntent, useDraftChatStore } from '@/stores/draft-chat-store';
import { createAutoWorkspace } from '@/lib/workspace-actions';
import { gitBranchesQuery } from '@/lib/git-queries';
import { queryClient } from '@/lib/query-client';
import { botsOn } from '@/lib/bot-queries';
import { scheduleText } from './components/schedule-messages';
import { ScheduledTray, scheduledKey } from './components/ScheduledTray';
import { quotaSendTime } from './utils/quota-send-time';
import { ApiError, requestVia } from '@/lib/api-client';
import { normalizeOutboundMessagePaths } from './utils/chatMetadata';
import { SteerTray } from './components/SteerTray';
import {
  findLatestTurnMessageId,
  getInjectedInput,
  isSteerUserMessage,
  type LiveSteerItem,
  type SteerControl,
} from './components/steer-message';
import { GoalBanner } from './components/GoalBanner';
import { useGoal } from './hooks/useGoal';
import { findWorkspaceOn, projectsOn, useProjectStore } from '@/stores/project-store';
import { contextFiles, useAppComposer } from "@/stores/mcp-app-context";
import { useThreadAppResults } from "@/components/mcp-apps/use-thread-app-results";
import { openTurnReview } from '@/lib/open-turn-review';
import { WorkflowApprovalsBar } from './components/WorkflowRunsWatcher';
import { RewindConfirmDialog, RewindConflictDialog } from './components/RewindConfirmDialog';
import { TodoQueue, extractTodosFromPart, isTodoWriteTool } from './components/TodoWriteRenderer';
import { CanvasChatBanner } from './components/CanvasChatBanner';
import { isCanvasChatId } from '@/lib/canvas-utils';
import { trackEvent } from '@/lib/analytics';
import { BotTypingIndicator, ChatWaitingIndicator } from './components/ChatWaitingIndicator';
import { runningTurnStartedAt } from './components/turn-duration';
import { CodexRateLimitsDetails } from './components/CodexRateLimitsButton';
import { AcpQuotaDetails } from './components/AcpQuotaDetails';
import { ClaudeRateLimitsDetails } from './components/ClaudeRateLimitsButton';
import { useChatNotifications } from '@/hooks/useNotification';
import { useVisibleChatInboxRead } from '@/hooks/useVisibleChatInboxRead';
import { cn } from '@/lib/utils';
import { usePageVisible } from '@/lib/page-visibility';
import { useChatReadOnlyReason } from '@/lib/chat-read-only';
import { useSessionPanelStore } from '@/stores/session-panel-store';
import { MobileSheet } from '@/components/mobile/MobileSheet';
import { Title as DialogTitle } from '@radix-ui/react-dialog';
import { MobileFilePreviewSheet, type MobileFilePreview } from '@/components/mobile/MobileFilePreviewSheet';
import { ChatDirectoryProvider, FileOpenProvider, useFileOpenHandler, type FileOpenHandler } from '@/lib/file-open-context';
import { resolveCitationFile } from '@/lib/file-citation';
import { claimChatInput, getChatDraftSkills, setChatDraftSkills } from '@/lib/chat-drafts';
import { trackTurnSettingsSave } from '@/lib/turn-settings-saves';
import { botMessages } from './components/bot-messages';
import { updateTranscript, useVoiceMessages, type LiveTranscripts } from './components/voice-messages';
import { VoiceChat, type VoiceControls, type VoiceBinding } from './components/VoiceChat';
import type { VoiceCall, VoiceDraftTarget } from '@/lib/voice';
import { ChatInputProvider } from './components/ChatInputProvider';
import {
  getRecentChatOptions,
  updateRecentChatOptions,
  type RecentChatOptions,
} from './recentChatOptions';

const MobileTurnDiffReview = lazy(() =>
  import('@/components/mobile/MobileTurnDiffReview').then((module) => ({
    default: module.MobileTurnDiffReview,
  }))
);

/** Off the phone, how long a transcript load runs before its loading state shows. */
const HISTORY_LOADING_DELAY_MS = 300;

type EditorState = ReturnType<typeof useEditorStore.getState>;
type ComposerSubmission = { text: string; files: FileUIPart[]; skipPreviewComments?: boolean };

/** A tab by id in the current bucket or any parked one. */
function findTab(state: EditorState, tabId: string) {
  const current = state.tabs.find((t) => t.id === tabId);
  if (current) return current;
  for (const bucket of Object.values(state.workspaceStates)) {
    const parked = bucket.tabs.find((t) => t.id === tabId);
    if (parked) return parked;
  }
  return undefined;
}

interface ChatPanelProps {
  /** Project threads don't register or activate a Workbench tab. */
  embeddedThread?: EditorTab;
  emptyState?: React.ReactNode;
  conversationHeader?: React.ReactNode;
  composerHeader?: React.ReactNode;
  coordinatorTitle?: string;
  coordinator?: { key?: `coordinator/${string}`; workspaceId?: number; cwd?: string; chatId?: number };
  mountRev?: number;
  chatId: string;
  providerId?: string;
  mobileKeyboardOpen?: boolean;
  floatingHeader?: boolean;
  visible?: boolean;
}

export const ChatPanel = memo(function ChatPanel(props: ChatPanelProps) {
  const pageVisible = usePageVisible();
  const [voiceSlot, setVoiceSlot] = useState<VoiceControls | null>(null);
  const voiceRef = useRef<VoiceCall | null>(null);
  const [transcripts, onTranscript] = useReducer(updateTranscript, new Map());
  // The machine the chat lives on; every request the panel makes goes there. A
  // persisted chat's tab id names it (`chat:<nodeId>:<id>`); a draft opened in
  // another machine's workspace carries it on the tab. Neither: this machine.
  const tabNodeId = useEditorStore((state) => findTab(state, props.chatId)?.nodeId);
  const nodeId = chatRefFromTabId(props.chatId)?.nodeId ?? tabNodeId;
  return (
    <ChatApiProvider nodeId={nodeId}>
      <ChatInputProvider chatId={props.chatId}>
        <ChatPanelContent key={props.mountRev ?? 0} {...props} visible={props.visible !== false && pageVisible}
          setVoiceSlot={setVoiceSlot} voiceRef={voiceRef} transcripts={transcripts} onTranscript={onTranscript} />
        {voiceSlot && <VoiceChat {...voiceSlot} voiceRef={voiceRef} onTranscript={onTranscript} />}
      </ChatInputProvider>
    </ChatApiProvider>
  );
});

function ChatPanelContent({
  emptyState,
  conversationHeader,
  composerHeader,
  embeddedThread,
  coordinator,
  coordinatorTitle,
  chatId,
  providerId,
  mobileKeyboardOpen = false,
  floatingHeader = false,
  visible = true,
  setVoiceSlot,
  voiceRef,
  transcripts,
  onTranscript,
}: ChatPanelProps & {
  setVoiceSlot: VoiceBinding['setSlot'];
  voiceRef: React.RefObject<VoiceCall | null>;
  transcripts: LiveTranscripts;
  onTranscript: (event: Parameters<typeof updateTranscript>[1]) => void;
}) {
  const api = useChatApi();
  const chatTransport = useChatTransport();
  const intl = useIntl();
  const { setInput, getInput, attachments } = usePromptInputActions();
  // The keyed prompt provider remounts this content when chatId changes.
  const [initialSkills] = useState(() => getChatDraftSkills(chatId));

  const [selectorOpen, setSelectorOpen] = useState(false);
  /** Skill chosen in the session panel, handed to the composer as a chip on the next render. */
  const [pendingSkill, setPendingSkill] = useState<SlashCommandItem | null>(null);
  const isMobile = useIsMobileShell();
  // Phone: the composer floats over the transcript, so the transcript pads its
  // end by the composer's live height (it grows with the text, a queued steer,
  // an error line) rather than stopping above it.
  // The metrics pills float just above it (outside its box), so they count too:
  // the last message and the scroll-down button both have to clear them.
  // Written straight to a CSS variable on the root, not React state: the composer
  // animates its height, and a re-render of this whole panel per frame left the
  // scroll-down button trailing behind it.
  const composerRef = useRef<HTMLDivElement>(null);
  const pillsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = composerRef.current;
    const pills = pillsRef.current;
    const root = transcriptRef.current;
    if (!isMobile || !el || !root) return;
    const PILLS_GAP = 4; // the pills row's `mb-1`
    const measure = () => {
      const pillsHeight = pills && pills.offsetHeight > 0 ? pills.offsetHeight + PILLS_GAP : 0;
      root.style.setProperty("--composer-height", `${el.offsetHeight + pillsHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (pills) observer.observe(pills);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--composer-height");
    };
  }, [isMobile]);
  const chatNodeId = useChatNodeId();
  // Of the bucket holding this tab — on the chat's machine, like the tab itself.
  const currentWorkspaceId = useEditorStore((state) => {
    if (coordinator) return coordinator.workspaceId ?? null;
    if (state.tabs.some((tab) => tab.id === chatId)) return state.currentWorkspaceId;
    for (const [key, workspace] of Object.entries(state.workspaceStates)) {
      if (workspace.tabs.some((tab) => tab.id === chatId)) return parseWorkspaceBucketKey(key).workspaceId;
    }
    return null;
  });
  const composerScope = coordinator?.key ?? currentWorkspaceId;
  const tab = useEditorStore((state) => embeddedThread ?? findTab(state, chatId));
  const dbChatId = tab?.chatId;
  const annotationItems = useAnnotationsStore((state) => state.items);
  const pendingAnnotations = useMemo(() => annotationsForWorkspace(annotationItems, composerScope, chatNodeId, dbChatId),
    [annotationItems, composerScope, chatNodeId, dbChatId]);
  const pendingLineCommentCount = useLineCommentsStore(
    (state) => lineCommentsForWorkspace(state.items, composerScope, chatNodeId).length,
  );
  const updateTabTitle = useEditorStore((state) => state.updateTabTitle);
  const updateTabProvider = useEditorStore((state) => state.updateTabProvider);
  const openChatTab = useEditorStore((state) => state.openChatTab);
  const clearTabInputAttachment = useEditorStore((state) => state.clearTabInputAttachment);
  const setTabChatId = useCallback((tabId: string, id: number) => {
    useEditorStore.getState().setTabChatId(tabId, id);
    // A fast first turn can start and finish before the sidebar sees a running chat.
    void queryClient.invalidateQueries({ queryKey: onNode(chatHistoryKeys.recent(), chatNodeId) });
  }, [chatNodeId]);

  /** This chat on its machine — what chat-keyed stores are indexed by. */
  const chatRef = useChatRef(dbChatId);
  // Claude Code's guess at what the user types next, pushed after each turn.
  const promptSuggestion = useChatPromptSuggestion(chatRef);
  const contextReadOnlyReason = useChatReadOnlyReason(dbChatId);

  // Selection toolbar over the transcript. The container is the whole panel and
  // the targetSelector is what actually narrows it to assistant messages, so a
  // selection in the composer or in a user's own message raises nothing.
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  // The transcript reserves a scrollbar gutter on both edges (see
  // ConversationContent below), so once the panel is narrower than max-w-4xl
  // its column is one gutter narrower on each side than the composer's. Apply
  // that gutter to the composer so it can shrink by the same amount.
  // Measured rather than hard-coded: it is 11px with classic scrollbars and 0
  // with overlay ones.
  const [transcriptGutter, setTranscriptGutter] = useState(0);
  useLayoutEffect(() => {
    const scroller = transcriptRef.current?.querySelector<HTMLElement>('[data-conversation-scroller]');
    if (!scroller) return;
    const update = () => {
      setTranscriptGutter((scroller.offsetWidth - scroller.clientWidth) / 2);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  const sideChatProviderId = tab?.providerId ?? providerId;
  const canOpenSideChat = useProviderSupportsSideChat(sideChatProviderId);
  const selectionActions = useMemo<SelectionAction[]>(() => {
    const actions: SelectionAction[] = [
      {
        key: 'add-to-chat',
        label: <FormattedMessage id="selection.addToChat" defaultMessage="Add to chat" />,
        // Bound to this chat: a quote pulled out of this transcript belongs to
        // this conversation, not to whatever else the workspace has open.
        onSelect: ({ text }) => {
          useSelectedTextStore.getState().add({
            id: crypto.randomUUID(),
            workspaceId: composerScope,
            nodeId: chatNodeId,
            chatId: dbChatId,
            text,
            createdAt: Date.now(),
          });
        },
      },
    ];
    // A side chat branches the conversation it is opened from, so there has to be
    // one on disk, and a side chat cannot branch again.
    if (canOpenSideChat && dbChatId != null && (!tab?.isSideChat || coordinator?.chatId === dbChatId)) {
      actions.push({
        key: 'ask-in-side-chat',
        label: <FormattedMessage id="selection.askInSideChat" defaultMessage="Ask in side chat" />,
        onSelect: ({ text }) => {
          void openSideChat(chatRef ?? { chatId: dbChatId }, { providerId: sideChatProviderId })
            .then((sideChatId) => {
              if (sideChatId == null) return;
              // Bound to the new side chat, so it rides along there rather than
              // showing up on the parent's composer.
              useSelectedTextStore.getState().add({
                id: crypto.randomUUID(),
                workspaceId: composerScope,
                nodeId: chatNodeId,
                chatId: sideChatId,
                text,
                createdAt: Date.now(),
              });
            })
            .catch((error) => {
              console.error('[ChatPanel] Failed to open side chat from selection:', error);
            });
        },
      });
    }
    return actions;
  }, [canOpenSideChat, chatRef, coordinator?.chatId, composerScope, dbChatId, sideChatProviderId, tab?.isSideChat]);
  useVisibleChatInboxRead(dbChatId, visible, chatNodeId);
  const [recentOptionsState] = useState(() => {
    const remember =
      tab?.isSubAgent !== true &&
      tab?.options?.autoRun !== true;
    const restore = remember && tab?.chatId === undefined;
    return {
      remember,
      options: restore ? getRecentChatOptions(providerId) : {},
    };
  });
  const [thinkingEffort, setThinkingEffort] = useState(
    () => recentOptionsState.options.thinkingEffort ?? 'high',
  );
  const rememberRecentOptions = useCallback((patch: RecentChatOptions) => {
    if (!recentOptionsState.remember) return;
    updateRecentChatOptions(providerId, patch);
  }, [providerId, recentOptionsState.remember]);

  const modelManagement = useModelManagement(
    tab?.options?.modelId ?? recentOptionsState.options.modelId ?? '',
    providerId,
    { ...recentOptionsState.options, preserveModel: tab?.isSubAgent === true },
  );
  const {
    model, setModel, availableModels, selectedModel,
    modeOptions: providerModes, currentMode: providerMode, setMode, serviceTierOptions, currentServiceTier, toggleFastMode, thinkingEffortOptions, thinkingEffortValues,
    slashCommands, supportsInjection, supportsSteerWithdraw, supportsSteerSendNow, supportsGoal: providerSupportsGoal,
    supportsDynamicSwitch, supportsContextUsage, supportsSessionPanel,
  } = modelManagement;
  // Codex planning is a composer choice. Older nodes expose it as a read-only
  // preset, so translate only at the request boundary, never in recent options.
  const codexChat = (selectedModel?.providerId ?? providerId) === 'codex';
  const separatePlan = codexChat && modelManagement.currentProviderConfig?.supportsPlanMode;
  const hasPlan = codexChat && (separatePlan || providerModes.some(option => option.value === 'plan'));
  // What a pull request says was written by strangers, so nothing runs unasked there.
  const reviewChat = !!coordinator?.key?.startsWith('coordinator/review/');
  const modeOptions = useMemo(() => providerModes.filter(option =>
    !(codexChat && option.value === 'plan') && (!reviewChat || reviewModeAllowed(providerId ?? '', option.value))), [codexChat, reviewChat, providerId, providerModes]);
  const pickedMode = codexChat && providerMode === 'plan' ? 'requestApproval' : providerMode;
  const currentMode = reviewChat ? reviewMode(providerId ?? '', pickedMode) ?? pickedMode : pickedMode;
  const [intent, setIntent] = useState<'plan' | 'goal' | null>(null);
  const planArmed = hasPlan && intent === 'plan';
  const forcedMode = tab?.options?.modeId;
  const forcedPermission = codexChat && forcedMode === 'plan' ? undefined : forcedMode;
  const { sendToAvailableModels, loadGlobalModels } = useSendToModels({
    providerId,
    availableModels,
  });

  const {
    historyDbChatId,
    dbChatIdRef,
    chatBodyRef,
    messages,
    status,
    chatError,
    reconnecting,
    reconnectFailed,
    retryReconnect,
    sendMessage,
    stop,
    setMessages,
    addToolApprovalResponse,
    onHistoryLoaded,
    nodeTurnActive,
    isGenerating,
    turnSettling,
    canDynamicSwitch,
  } = useChatRuntime({
    chatId,
    refreshOnForeground: isMobile && visible,
    isSubAgent: tab?.isSubAgent,
    dbChatId,
    providerId,
    selectedModelProviderId: selectedModel?.providerId,
    selectedModelId: selectedModel?.id,
    supportsDynamicSwitch,
    model,
    currentMode: planArmed && !separatePlan ? 'plan' : currentMode,
    planMode: separatePlan ? planArmed : undefined,
    forcedModeId: forcedPermission,
    currentServiceTier,
    thinkingEffort,
    thinkingEffortValues,
    defaultThinkingEffort: selectedModel?.defaultEffort,
    currentWorkspaceId,
    draftLocalDir: tab?.additionalSshEnvironments?.find(env => env.id === 'local')?.cwd,
    draftAdditionalSshEnvironmentIds: tab?.additionalSshEnvironments?.map(env => env.id),
    draftSshEnvironmentId: tab?.sshEnvironment?.id,
    autoRun: tab?.options?.autoRun,
    setTabChatId,
  });
  useThreadAppResults(messages, dbChatId, chatNodeId);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const botHome = coordinator?.key?.startsWith('coordinator/bot/');
  const transcript = useVoiceMessages(messages, transcripts, onTranscript);
  const displayMessages = useMemo(
    () => botHome ? botMessages(transcript, isMobile ? 'phone' : 'desktop', isGenerating) : transcript,
    [botHome, isMobile, transcript, isGenerating],
  );

  // One rail tick per prompt, with the reply's opening line for the hover card.
  const navigatorEntries = useMemo(() => buildChatNavigatorEntries(displayMessages), [displayMessages]);
  // Agent and workspace stay open to change until the first send.
  const [environmentChanging, setEnvironmentChanging] = useState(false);
  const [bindingVoice, setBindingVoice] = useState(false);
  const showDraftBar =
    (!isMobile || (tab?.providerId ?? providerId) === 'custom') &&
    isDraftChatTab(tab) &&
    !isCanvasChatId(chatId) &&
    messages.length === 0 &&
    status === 'ready' &&
    dbChatIdRef.current === undefined;

  const setStreaming = useStreamingStore((s) => s.setStreaming);
  const clearUnseen = useStreamingStore((s) => s.clearUnseen);
  const isClaudeCode = providerId === 'claude-code' || selectedModel?.providerId === 'claude-code';
  // Keyed by the ids, so a streaming reply doesn't hand every tool row a new set.
  const reviewingKey = status === 'submitted' || status === 'streaming' ? extractReviewing(messages.at(-1)).join('\n') : '';
  const detachableKey = status === 'submitted' || status === 'streaming' ? extractDetachable(messages.at(-1)).join('\n') : '';
  const detachableToolIds = useMemo(() => new Set(detachableKey ? detachableKey.split('\n') : []), [detachableKey]);
  const reviewingToolIds = useMemo(() => new Set(reviewingKey ? reviewingKey.split('\n') : []), [reviewingKey]);

  // Quota pushed onto the live stream by `rate_limit_event`, which lands the
  // moment usage steps 1% instead of on the next poll.
  //
  // Only safe to read **while the message is still streaming**. Persisted rows
  // carry the same field frozen at the time of their turn — an earlier version
  // fell back to those and the badge jumped to a weeks-old number whenever the
  // poll had nothing yet. A streaming message cannot be stale, hence the
  // `isGenerating` gate; the hook folds this into the poll's cache so nothing
  // changes on screen when the turn ends and the push stops.
  const livePushedClaudeRateLimits = useMemo(() => {
    if (!isClaudeCode || !isGenerating) return null;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role !== 'assistant') continue;
      return extractContextUsage(message)?.claudeRateLimits ?? null;
    }
    return null;
  }, [isClaudeCode, isGenerating, messages]);

  const {
    detailedContextUsage: polledContextUsage,
    claudeRateLimits: polledClaudeRateLimits,
  } = useClaudeUsagePolling({
    chatId: dbChatId,
    isClaudeCode,
    supportsContextUsage,
    isActive: visible,
    isGenerating,
    pushedRateLimits: livePushedClaudeRateLimits,
  });
  useEffect(() => {
    setStreaming(chatId, isGenerating);
    // All ChatPanels stay mounted across workspaces. Only clear the unseen
    // badge if this tab is the one the user is actually viewing.
    if (!isGenerating && visible) {
      clearUnseen([chatId]);
    }
    return () => setStreaming(chatId, false);
  }, [chatId, isGenerating, setStreaming, clearUnseen, visible]);

  useAttachmentLoader(tab?.options?.inputAttachment, chatId, attachments.add, clearTabInputAttachment);


  useLayoutEffect(() => {
    if (!tab?.options?.input) return;

    const inputKey = `${chatId}:${tab.options.timestamp ?? 'no-ts'}:${tab.options.input}`;
    if (!claimChatInput(chatId, inputKey)) return;
    setInput(tab.options.input);
  }, [chatId, setInput, tab?.options?.input, tab?.options?.timestamp]);

  const saveDraftSkills = useCallback((skills: SlashCommandItem[]) => setChatDraftSkills(chatId, skills), [chatId]);

  const saveTurnSettings = tab?.isSubAgent === true || !!coordinator?.key?.startsWith('coordinator/project/') || !!embeddedThread;
  const setThinkingEffortAndRemember = useCallback((nextEffort: string) => {
    if (!thinkingEffortOptions.some((option) => option.value === nextEffort)) return;
    setThinkingEffort(nextEffort);
    rememberRecentOptions({ thinkingEffort: nextEffort });
    // An agent's chat saves it even when the session can't switch live: turns
    // its parent starts run on what is saved.
    if ((canDynamicSwitch || saveTurnSettings) && dbChatIdRef.current) {
      const id = dbChatIdRef.current;
      void trackTurnSettingsSave({ nodeId: chatNodeId, chatId: id }, api.aiCCDynamicSet({ chatId: id, thinkingLevel: nextEffort }));
    }
  }, [api, canDynamicSwitch, chatNodeId, dbChatIdRef, rememberRecentOptions, saveTurnSettings, thinkingEffortOptions]);

  useEffect(() => {
    const next = pickEffort(thinkingEffortValues ?? [], thinkingEffort, selectedModel?.defaultEffort);
    if (next && next !== thinkingEffort) setThinkingEffort(next);
  }, [thinkingEffortValues, thinkingEffort, selectedModel?.defaultEffort]);

  useEffect(() => {
    if (selectedModel) updateTabProvider(chatId, selectedModel.provider);
  }, [chatId, selectedModel?.provider, updateTabProvider]);

  const setModeAndRemember = useCallback((nextMode: string) => {
    setMode(nextMode);
    rememberRecentOptions({ modeId: nextMode });
  }, [rememberRecentOptions, setMode]);

  const exitPlan = useCallback(() => {
    setIntent(null);
    // The implementation message can leave before React renders the change.
    chatBodyRef.current.modeId = forcedPermission || currentMode || undefined;
    chatBodyRef.current.planMode = false;
  }, [chatBodyRef, forcedPermission, currentMode]);

  const {
    handlePermissionDecide,
    handleSetModel,
    handleSetMode,
  } = useChatSessionControls({
    exitPlan,
    addToolApprovalResponse,
    currentTabChatId: tab?.chatId,
    currentDbChatId: dbChatIdRef.current,
    setMode: setModeAndRemember,
    sendMessage,
    chatBodyRef,
    setModel,
    canDynamicSwitch,
    saveTurnSettings,
    modeOptions,
  });

  const handleSetModelAndRemember = useCallback((modelId: string) => {
    rememberRecentOptions({ modelId });
    handleSetModel(modelId);
  }, [handleSetModel, rememberRecentOptions]);

  const handleToggleFastMode = useCallback(() => {
    const fallbackServiceTier =
      serviceTierOptions.find((option) => option.value !== 'fast')?.value ?? '';
    const nextServiceTier = currentServiceTier === 'fast' ? fallbackServiceTier : 'fast';
    rememberRecentOptions({ serviceTier: nextServiceTier });
    toggleFastMode();
    if (canDynamicSwitch && dbChatIdRef.current) {
      void api.aiCCDynamicSet({ chatId: dbChatIdRef.current, serviceTier: nextServiceTier });
    }
  }, [
    api,
    canDynamicSwitch,
    currentServiceTier,
    dbChatIdRef,
    rememberRecentOptions,
    serviceTierOptions,
    toggleFastMode,
  ]);

  const { historyLoaded, loadError: historyLoadError, retry: retryHistory, loadedModel, loadedProviderId, loadedThinkingLevel, loadedModeId, loadedUpdatedAt, loadedWorkspaceId, loadedWorkspaceRemoved, loadedBot, loadedParentChat, loadedSshEnvironment, hasMore: chatHasMore, loadingMore: chatLoadingMore, loadMore: chatLoadMore } = useChatHistory(historyDbChatId, setMessages, tab?.options?.timestamp);
  useChatNotifications(status, messages, {
    botWorker: loadedParentChat?.botWorker,
    botHome,
    bot: loadedBot && (queryClient.getQueryData(botsOn(chatNodeId).queryKey)?.find(bot => bot.id === loadedBot.id) ?? loadedBot),
    botName: botHome ? coordinatorTitle : undefined,
    providerId: selectedModel?.providerId ?? providerId ?? loadedProviderId,
    modelLabel: selectedModel?.label,
    providerGroup: selectedModel?.group,
  });

  const sshEnvironment = loadedSshEnvironment ?? tab?.sshEnvironment;
  // Track whether this chat's workspace has been seen live in the store so that
  // deleting the worktree while the tab is open flips it to read-only immediately,
  // without false-firing during initial tree sync for a brand-new workspace.
  const seenWorkspaceIdRef = useRef<number | null>(null);
  const workspaceStatus = useProjectStore((s) => {
    if (loadedWorkspaceId == null) return 'none' as const;
    const ws = findWorkspaceOn(s, chatNodeId, loadedWorkspaceId);
    if (ws) return ws.missing ? ('missing' as const) : ('present' as const);
    if (!chatNodeId && !s.projectsLoaded) return 'unknown' as const;
    if (chatNodeId && !s.remoteProjects[chatNodeId]) return 'unknown' as const;
    return 'absent' as const;
  });
  if (workspaceStatus === 'present' && loadedWorkspaceId != null) {
    seenWorkspaceIdRef.current = loadedWorkspaceId;
  }
  const workspaceRemoved = !sshEnvironment && loadedWorkspaceId != null && (
    loadedWorkspaceRemoved
    || workspaceStatus === 'missing'
    || (workspaceStatus === 'absent' && seenWorkspaceIdRef.current === loadedWorkspaceId)
  );
  const readOnlyReason = contextReadOnlyReason ?? (
    workspaceRemoved
      ? intl.formatMessage({
          id: 'editor.chat.workspaceRemovedReadOnly',
          defaultMessage: 'This worktree was removed. Conversation history is read-only.',
        })
      : null
  );
  // The agent works on files of another host: nothing here can open, annotate or review them.
  // Not the case for a tab showing another machine's chat: its workspace is on
  // that machine, and so are the file browser, Review and terminal beside it.
  const remoteTab = chatNodeId != null;
  const runsElsewhere = sshEnvironment;
  const selectedTextItems = useSelectedTextStore((state) => state.items);
  // Quotes waiting to ride along with this chat's next message.
  const pendingQuotes = useMemo(
    () => runsElsewhere ? [] : selectedTextForChat(selectedTextItems, composerScope, dbChatId, chatNodeId),
    [runsElsewhere, selectedTextItems, composerScope, dbChatId, chatNodeId],
  );
  const nativeComposer = isMobile && hasNativeComposer();

  // iOS: "Ask" in the system text-selection menu quotes part of a reply into
  // the composer, the phone's counterpart of the desktop's "Add to chat".
  useEffect(() => {
    if (!visible || !nativeComposer || runsElsewhere) return;
    return registerSelectionAsk({
      container: () => transcriptRef.current,
      targetSelector: '[data-message-item-role="assistant"]',
      onAsk: (text) => {
        useSelectedTextStore.getState().add({
          id: crypto.randomUUID(),
          workspaceId: composerScope,
          nodeId: chatNodeId,
          chatId: dbChatId,
          text,
          createdAt: Date.now(),
        });
      },
    });
  }, [visible, nativeComposer, runsElsewhere, composerScope, chatNodeId, dbChatId]);

  // Reopening a conversation waits for its transcript (a WAN round trip on web
  // and iPad). Until it lands the panel is one loading state — no transcript,
  // no composer. A composer shown in the meantime looked ready but did nothing
  // useful, and the old thin bar at the top of the window was easy to miss.
  // New chats (no DB id yet) have nothing to load and skip this. The composer
  // and transcript stay hidden for the whole load; only the loading state
  // itself waits HISTORY_LOADING_DELAY_MS on this machine's desktop chats,
  // which load from a local process in a few ms, so it doesn't flicker there.
  // The phone and another machine's chats (through Broker) show it at once:
  // waiting first showed the composer, then swapped it for the loading state.
  const historyLoading = historyDbChatId !== undefined && !historyLoaded;
  const loadingShownAtOnce = isMobile || remoteTab;
  const [historyLoadingDelayed, setHistoryLoadingDelayed] = useState(false);
  useEffect(() => {
    if (!historyLoading || loadingShownAtOnce) {
      setHistoryLoadingDelayed(false);
      return;
    }
    const timer = window.setTimeout(() => setHistoryLoadingDelayed(true), HISTORY_LOADING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [historyLoading, loadingShownAtOnce]);
  const showHistoryLoading = historyLoading && (loadingShownAtOnce || historyLoadingDelayed);
  // The first page did not load and there is nothing else to show: say why, in
  // place of an empty conversation (another machine's chat, its machine offline).
  const historyFailed = historyDbChatId !== undefined && historyLoaded && historyLoadError != null && messages.length === 0;
  // Until history resolves, neither the welcome nor the compact header belongs on screen.
  const historyReady = historyLoaded && !historyFailed;
  const hasConversation = isGenerating || displayMessages.length > 0;
  const floatingIdentity = historyReady && hasConversation && conversationHeader;

  // Sits below useChatHistory because it needs that hook's loaded timestamp to
  // date a conversation reopened from history.
  const { showCacheExpiredNotice, dismissCacheExpiredNotice } = useCacheExpiryNotice({
    isClaudeCode,
    messages,
    isGenerating,
    lastMessageAt: loadedUpdatedAt,
  });

  // Once initial history settles the chat may attach to a turn running on the
  // node (see the attach rule in useChatRuntime).
  useEffect(() => {
    if (historyLoaded) onHistoryLoaded();
  }, [historyLoaded, historyDbChatId, onHistoryLoaded]);

  const conversationRef = useRef<ConversationScrollHandle>(null);
  const review = useNavigationStore(s => s.botReview?.chatId === dbChatId && s.botReview?.nodeId === chatNodeId ? s.botReview : undefined);
  useEffect(() => {
    if (!review || !visible || !historyLoaded || !transcriptRef.current) return;
    const root = transcriptRef.current;
    // The live approval can arrive after history when attaching to a running worker.
    const reveal = () => {
      const card = Array.from(root.querySelectorAll<HTMLElement>('[data-approval-id]'))
        .find(node => node.dataset.approvalId === review.approvalId);
      if (!card) return false;
      card.scrollIntoView({ block: 'center', behavior: 'instant' });
      useNavigationStore.setState({ botReview: undefined });
      return true;
    };
    if (reveal()) return;
    conversationRef.current?.scrollToEnd({ behavior: 'instant' });
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(root, { childList: true, subtree: true });
    const timeout = setTimeout(() => useNavigationStore.setState({ botReview: undefined }), 5000);
    return () => { observer.disconnect(); clearTimeout(timeout); };
  }, [review, visible, historyLoaded]);
  const latestRequested = useNavigationStore(
    (state) => state.latestChatRequest != null && state.latestChatRequest === tab?.chatId,
  );
  useEffect(() => {
    if (!latestRequested || !visible || !historyLoaded) return;
    conversationRef.current?.scrollToEnd({ behavior: 'instant' });
    useNavigationStore.getState().clearChatLatestRequest();
  }, [latestRequested, visible, historyLoaded]);
  const {
    firstUserTitle,
    compactedInfo,
    latestTodos,
    contextUsage,
    codexUsageDetails: messageCodexUsageDetails,
  } = useRecentDerivedState({
    chatId,
    messages,
    historyLoaded,
    isTodoWriteTool,
    extractTodosFromPart,
  });
  const isCodex = providerId === 'codex' || selectedModel?.providerId === 'codex';
  const { data: polledCodexRateLimits } = useCodexUsagePolling(isCodex && visible, isGenerating);
  const codexUsageDetails = useMemo(() => polledCodexRateLimits
    ? { account: messageCodexUsageDetails?.account, rateLimits: polledCodexRateLimits }
    : messageCodexUsageDetails, [polledCodexRateLimits, messageCodexUsageDetails]);
  const displayedContextUsage = useMemo(() => polledContextUsage
    ? {
        usage: contextUsage?.usage,
        maxTokens: polledContextUsage.maxTokens,
        usedTokens: polledContextUsage.totalTokens,
        detailedContextUsage: polledContextUsage,
      }
    : contextUsage, [polledContextUsage, contextUsage]);
  const contextWindow = useMemo(() => displayedContextUsage ? contextSummary(displayedContextUsage) : undefined,
    [displayedContextUsage]);

  const hasContextUsageData =
    !!displayedContextUsage &&
    ((displayedContextUsage.maxTokens ?? 0) > 0 ||
      (displayedContextUsage.usedTokens ?? 0) > 0 ||
      (displayedContextUsage.usage?.inputTokens ?? 0) > 0 ||
      (displayedContextUsage.usage?.outputTokens ?? 0) > 0);
  // One source on screen: the poll's cache, which the push above is folded into.
  const displayedClaudeRateLimits = isClaudeCode ? polledClaudeRateLimits : null;
  const showCodexRateLimits = isCodex && !!codexUsageDetails;
  const showContextUsage = !!displayedContextUsage && hasContextUsageData;

  const {
    externalAgentNotificationsByTaskId,
  } = useChatIndexState({
    chatId,
    messages,
    historyLoaded,
  });

  const [compactDismissed, setCompactDismissed] = useState<string | null>(null);
  const [compactLoading, setCompactLoading] = useState(false);
  const contextCompaction = extractContextCompaction(messages[messages.length - 1]);
  const isCompacting = compactLoading || contextCompaction?.status === 'in_progress';
  const isOperonProvider = providerId === 'custom' || selectedModel?.providerId === 'custom';
  const isOpencodeProvider = providerId === 'opencode' || selectedModel?.providerId === 'opencode';
  const isQoderProvider = providerId === 'qoder' || selectedModel?.providerId === 'qoder';
  const sessionPanelProviderId = isClaudeCode
    ? 'claude-code'
    : isOperonProvider
      ? 'custom'
      : isCodex
        ? 'codex'
        : isOpencodeProvider
          ? 'opencode'
          : isQoderProvider
            ? 'qoder'
            // Providers that declare one (every ACP agent) rather than by name.
            : supportsSessionPanel
              ? (providerId ?? selectedModel?.providerId)
              : undefined;

  // The Session cards are toggled from the window's top bar (TopBarControls), which
  // only offers the button while the visible chat has claimed it.
  const sessionPanelOpen = useSessionPanelStore((s) => s.open);
  const setSessionPanelOpen = useSessionPanelStore((s) => s.setOpen);
  // Not gated on `visible`: a background tab keeps the panel's room, otherwise
  // switching back slid the chat over again (and back) as the padding re-animated.
  const agentPanelOpen = !embeddedThread && sessionPanelOpen && sessionPanelProviderId != null;
  useEffect(() => {
    if (embeddedThread || !visible || !sessionPanelProviderId) return;
    const { claim, release } = useSessionPanelStore.getState();
    claim(chatId);
    return () => release(chatId);
  }, [visible, sessionPanelProviderId, chatId, embeddedThread]);

  // Where there is a Session panel, the context and quota read-outs live in it,
  // laid out in full, instead of as pills floating over the transcript — any fill
  // there covered the last message. It opens from the window's top bar (desktop)
  // or the conversation's native bar (phone). Only a provider without a panel
  // keeps its context pill; every quota-reporting provider has one.
  const metricsInSessionPanel = sessionPanelProviderId != null;
  // Antigravity's quota (`agy usage`), the same cache slot the rail ring reads.
  const { data: antigravityUsage } = useAntigravityUsage(sessionPanelProviderId === 'antigravity');
  // Grok's quota (`x.ai/billing`), likewise shared with the rail ring.
  const { data: grokUsage } = useGrokUsage(sessionPanelProviderId === 'grok');
  // Memoized (with the facts and callbacks below) so the memo'd Session panel
  // skips the re-render every streamed chunk would otherwise give it.
  const sessionUsageCards = useMemo(() => {
  const cards: SessionUsageCard[] = [];
  if (metricsInSessionPanel) {
    if (showContextUsage && displayedContextUsage) {
      cards.push({
        key: 'context',
        icon: ChartPie,
        title: <FormattedMessage id="editor.context.title" defaultMessage="Context window" />,
        content: (
          <Context chatId={dbChatId} detailedContextUsage={displayedContextUsage.detailedContextUsage} maxTokens={displayedContextUsage.maxTokens} usage={displayedContextUsage.usage} usedTokens={displayedContextUsage.usedTokens}>
            <ContextDetailedContent className="p-0" />
          </Context>
        ),
      });
    }
    if (displayedClaudeRateLimits) {
      cards.push({
        key: 'claude-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.claude.title" defaultMessage="Subscription usage" />,
        content: <ClaudeRateLimitsDetails rateLimits={displayedClaudeRateLimits} />,
      });
    }
    if (showCodexRateLimits && codexUsageDetails) {
      cards.push({
        key: 'codex-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.codex.title" defaultMessage="Usage limits" />,
        content: <CodexRateLimitsDetails account={codexUsageDetails.account} rateLimits={codexUsageDetails.rateLimits} />,
      });
    }
    if (sessionPanelProviderId === 'antigravity' && antigravityUsage && antigravityUsage.buckets.length > 0) {
      cards.push({
        key: 'antigravity-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.antigravity.quotaTitle" defaultMessage="Quota" />,
        content: <AcpQuotaDetails usage={antigravityUsage} />,
      });
    }
    if (sessionPanelProviderId === 'grok' && grokUsage && grokUsage.buckets.length > 0) {
      cards.push({
        key: 'grok-quota',
        icon: Gauge,
        title: grokUsage.plan
          ? <FormattedMessage id="editor.grok.quotaTitle" defaultMessage="Quota · {plan}" values={{ plan: grokUsage.plan }} />
          : <FormattedMessage id="editor.antigravity.quotaTitle" defaultMessage="Quota" />,
        content: <AcpQuotaDetails usage={grokUsage} />,
      });
    }
  }
  return cards;
  }, [metricsInSessionPanel, showContextUsage, displayedContextUsage, dbChatId, displayedClaudeRateLimits, showCodexRateLimits, codexUsageDetails, sessionPanelProviderId, antigravityUsage, grokUsage]);
  const closeSessionPanel = useCallback(() => setSessionPanelOpen(false), [setSessionPanelOpen]);
  // A skill picked in the panel arrives as a chip in the composer — the same state a
  // `/` pick produces — rather than as text or as a message sent on your behalf.
  const handleSessionPanelSkill = useCallback((skill: OperonSkillDTO) => {
    setPendingSkill({ type: 'skill', name: skill.name, description: skill.description });
    setSessionPanelOpen(false);
  }, [setSessionPanelOpen]);

  const [liveSteers, setLiveSteers] = useState<LiveSteerItem[]>([]);
  const [questionAnswers, setQuestionAnswers] = useState<Record<string, string>>({});
  const questionAnswersRef = useRef(questionAnswers);
  const steerPending = liveSteers.some((item) => item.status === 'sending');
  const showCompactBanner = compactedInfo && compactDismissed !== JSON.stringify(compactedInfo);
  const updateTabProviderId = useEditorStore((state) => state.updateTabProviderId);
  const {
    rewindTarget,
    rewindedCheckpoint,
    pendingConflicts,
    handleRewindToCheckpoint,
    confirmRewind,
    cancelRewind,
    confirmConflicts,
    dismissConflicts,
    handleUndoRewind,
  } = useRewindController({
    dbChatId,
    coordinator,
  });

  // Per-turn file diffs, rendered as a card at the end of each turn that changed
  // files. Refetched once the turn settles so the new turn's card appears.
  // The workspace on this chat's machine (its tree, when it is another machine's).
  const localWorkspaceDir = useProjectStore((s) => findWorkspaceOn(s, chatNodeId, currentWorkspaceId)?.worktreePath ?? null);
  const reviewCwd = runsElsewhere ? null : coordinator ? coordinator.cwd ?? null : localWorkspaceDir;
  // Phone: there is no side file viewer, so a file the chat cites opens in a sheet over it.
  const inheritedOpenFile = useFileOpenHandler();
  const [mobilePreview, setMobilePreview] = useState<MobileFilePreview | null>(null);
  const openFileOnMobile = useCallback<FileOpenHandler>((path, options) => {
    const absolute = resolveCitationFile(reviewCwd, path);
    if (absolute) setMobilePreview({ path: absolute, ...options, nonce: Date.now() });
  }, [reviewCwd]);
  const thinkingEffortLabel = thinkingEffortOptions.find((option) => option.value === thinkingEffort)?.label;
  // One string, so the same pull requests keep the same facts.
  const pullList = createdPulls(messages).join(' ');
  const sessionFacts = useMemo(() => ({
    pulls: pullList ? pullList.split(' ') : [],
    cwd: reviewCwd,
    model: selectedModel ? { id: selectedModel.id, label: selectedModel.label, provider: selectedModel.provider } : undefined,
    effort: thinkingEffortLabel,
    nodeId: chatNodeId,
    sshName: sshEnvironment?.name,
    sshCwd: sshEnvironment?.cwd,
    parentChat: loadedParentChat,
  }), [pullList, reviewCwd, selectedModel, thinkingEffortLabel, chatNodeId, sshEnvironment?.name, sshEnvironment?.cwd, loadedParentChat]);
  const turnDiffs = useTurnDiffs(dbChatId, reviewCwd, status, nodeTurnActive);
  const [mobileReviewMessageUid, setMobileReviewMessageUid] = useState<string | null>(null);

  // Open (or focus) the Review tab and point it at the clicked turn.
  const handleReviewTurn = useCallback((messageUid: string) => {
    if (dbChatId === undefined || !reviewCwd) return;
    if (isMobile) {
      setMobileReviewMessageUid(messageUid);
      return;
    }
    const isLatestTurn = turnDiffs?.turns.filter(changedOwnFiles).at(-1)?.messageUid === messageUid;
    openTurnReview(reviewCwd, dbChatId, messageUid, intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' }), isLatestTurn);
  }, [dbChatId, intl, isMobile, reviewCwd, turnDiffs]);

  useEffect(() => {
    setMobileReviewMessageUid(null);
  }, [dbChatId, reviewCwd]);

  useEffect(() => { if (loadedModel) setModel(loadedModel); }, [loadedModel, setModel]);

  useEffect(() => { if (loadedThinkingLevel) setThinkingEffort(loadedThinkingLevel); }, [loadedThinkingLevel]);

  useEffect(() => {
    if (tab?.options?.modelId) setModel(tab.options.modelId);
  }, [tab?.options?.modelId, setModel]);

  // Keep the mode picker showing what a sub-agent tab actually runs in. The
  // request already forces this mode (`forcedModeId`), so this is purely so the
  // UI doesn't claim a different one; re-applied when `modeOptions` arrives
  // because the provider-config load resets mode state to the provider default.
  useEffect(() => {
    if (forcedPermission) setMode(forcedPermission);
  }, [forcedPermission, modeOptions, setMode]);

  // A chat reopened from history comes back in the mode it last ran or was
  // switched to, not the provider default. Applied once per loaded value, as
  // soon as the mode list has it (the catalog may land after the transcript):
  // re-applying on every `modeOptions` change would undo a later pick. Plain
  // setMode, not the remembering one: reopening an old chat must not change
  // what new chats start in.
  const appliedLoadedModeRef = useRef<string | null>(null);
  useEffect(() => {
    const saved = forcedMode || loadedModeId;
    if (codexChat && saved === 'plan' && hasPlan && appliedLoadedModeRef.current !== saved) {
      appliedLoadedModeRef.current = saved;
      setMode('requestApproval');
      setIntent('plan');
      return;
    }
    if (forcedMode || !loadedModeId || appliedLoadedModeRef.current === loadedModeId) return;
    if (!modeOptions.some((option) => option.value === loadedModeId)) return;
    appliedLoadedModeRef.current = loadedModeId;
    setMode(loadedModeId);
  }, [loadedModeId, modeOptions, setMode, forcedMode, codexChat, hasPlan]);

  // Once per loaded value, like the mode above: re-applying it whenever the
  // tab's provider differs would undo moving the chat to another agent.
  const appliedLoadedProviderRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loadedProviderId || appliedLoadedProviderRef.current === loadedProviderId) return;
    appliedLoadedProviderRef.current = loadedProviderId;
    if (providerId !== loadedProviderId) updateTabProviderId(chatId, loadedProviderId);
  }, [loadedProviderId, providerId, chatId, updateTabProviderId]);

  // CoordinatorChatSurface registers main chats as hidden side tabs too.
  const projectMainChat = !!coordinator?.key?.startsWith('coordinator/project/') &&
    dbChatId != null && coordinator.chatId === dbChatId;
  useEffect(() => {
    // Native sheets take a snapshot of the items when they open.
    if (visible && projectMainChat && (hasNativeTabBar() || hasNativeComposer())) loadGlobalModels();
  }, [visible, projectMainChat, loadGlobalModels]);
  const handleAgentSwitched = useCallback((next: DynamicModel) => {
    updateTabProviderId(chatId, next.providerId);
    setModel(next.id);
    setThinkingEffort(next.defaultEffort ?? 'high');
  }, [chatId, setModel, updateTabProviderId]);
  const agentSwitch = useAgentSwitch({
    enabled: projectMainChat,
    chatId: dbChatId,
    providerId,
    models: sendToAvailableModels,
    onSwitched: handleAgentSwitched,
  });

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
    firstUserTitle: tab?.isSubAgent ? null : firstUserTitle,
    tabTitle: tab?.title,
    updateTabTitle,
  });

  const chatActions = useChatActions(sendMessage, openChatTab, selectedModel?.providerId ?? providerId);
  const { handleSubmit: submitMessage, handleSendTo, handleSendToTab } = chatActions;

  const [compactResult, setCompactResult] = useState<{ originalMessageCount?: number; newMessageCount?: number } | null>(null);
  const handleCompact = useCallback(async () => {
    const currentChatId = tab?.chatId ?? dbChatIdRef.current;
    if (!currentChatId || !model) return;
    setCompactLoading(true);
    setCompactResult(null);
    try {
      const result = await api.aiCompact({
        chatId: currentChatId,
        modelId: model,
        providerId: selectedModel?.providerId ?? providerId,
        workspaceId: currentWorkspaceId ?? undefined,
      });
      if (result.success) {
        setCompactResult({
          originalMessageCount: result.originalMessageCount,
          newMessageCount: result.newMessageCount,
        });
      } else {
        console.error('[Compact] Failed:', result.error);
      }
    } catch (err) {
      console.error('[Compact] Error:', err);
    } finally {
      setCompactLoading(false);
    }
  }, [tab?.chatId, dbChatIdRef, model, selectedModel?.providerId, providerId, currentWorkspaceId]);

  const handleSubmit = useCallback((message: ComposerSubmission, sendAt?: number, workspaceOverride?: number) => {
    // Intercept /compact command only for custom provider (others handle it in their own stream)
    const currentProviderId = selectedModel?.providerId ?? providerId;
    if (!sendAt && message.text.trim() === '/compact' && currentProviderId === 'custom') {
      setInput('');
      void handleCompact();
      return;
    }
    // Fold this workspace's queued browser annotations into the outgoing message
    // (context markdown + screenshot), then clear them — sending consumes them,
    // which also drops their on-page pins via the store subscription.
    const annStore = useAnnotationsStore.getState();
    const previewChatId = message.skipPreviewComments ? undefined : dbChatId;
    const annotations = runsElsewhere ? [] : annotationsForWorkspace(annStore.items, composerScope, chatNodeId, previewChatId);
    const annFiles = annotations.flatMap(annotationToFiles);
    // Fold this workspace's queued inline line comments (diff / file preview) in
    // as text context, then clear them — same one-shot consume as annotations.
    const lineStore = useLineCommentsStore.getState();
    const lineComments = runsElsewhere ? [] : lineCommentsForWorkspace(lineStore.items, composerScope, chatNodeId);
    const lineCommentFiles = lineComments.map(lineCommentToFile);
    // Same one-shot consume for text picked out of a file preview.
    const selectedStore = useSelectedTextStore.getState();
    const selectedSnippets = runsElsewhere ? [] : selectedTextForChat(selectedStore.items, composerScope, dbChatId, chatNodeId);
    const selectedFiles = selectedSnippets.map(selectedTextToFile);
    const extraFiles = [...contextFiles(chatId), ...annFiles, ...lineCommentFiles, ...selectedFiles];
    const merged = extraFiles.length > 0
      ? { ...message, files: [...message.files, ...extraFiles] as FileUIPart[] }
      : message;
    if (sendAt !== undefined) {
      return (async () => {
        const outgoing = await prepareOutgoingMessage(merged.text, merged.files, chatTransport);
        const userMessage = normalizeOutboundMessagePaths({
          id: crypto.randomUUID(), role: 'user',
          parts: [...outgoing.files, ...(outgoing.text ? [{ type: 'text' as const, text: outgoing.text }] : [])],
        });
        const { chatId: id } = await requestVia<{chatId: number}>(chatTransport, '/ai/scheduled', {
          method: 'POST', body: JSON.stringify({ sendAt, payload: {
            ...chatBodyRef.current, workspaceId: workspaceOverride ?? currentWorkspaceId ?? undefined,
            localEnvironmentCwd: dbChatIdRef.current ? undefined : tab?.additionalSshEnvironments?.find(env => env.id === 'local')?.cwd,
            chatId: dbChatIdRef.current, additionalSshEnvironmentIds: dbChatIdRef.current ? undefined : tab?.additionalSshEnvironments?.map(env => env.id), sshEnvironmentId: dbChatIdRef.current ? undefined : tab?.sshEnvironment?.id,
            tp: tab?.isSubAgent ? 'subagent' : undefined, messages: [userMessage],
          } }),
        });
        if (!dbChatIdRef.current) {
          dbChatIdRef.current = id;
          setTabChatId(chatId, id);
        }
        annStore.consume(annotations);
        for (const c of lineComments) lineStore.remove(c.id);
        selectedStore.consume(selectedSnippets);
        void queryClient.invalidateQueries({ queryKey: scheduledKey(chatTransport.nodeId, id) });
      })().catch((error: unknown) => {
        const message = error instanceof ApiError && error.code === 'schedule_time_invalid' ? scheduleText.range
          : error instanceof ApiError && error.code === 'schedule_message_invalid' ? scheduleText.invalid : scheduleText.enqueueError;
        toast.error(intl.formatMessage(message));
        throw error;
      });
    }
    submitMessage(merged, attachments.files, setInput);
    if (!runsElsewhere) {
      annStore.consume(annotations);
      lineStore.clearWorkspace(composerScope, chatNodeId);
      selectedStore.consume(selectedSnippets);
    }
    trackEvent('message_sent', {
      provider_id: currentProviderId,
      model: model || undefined,
      has_attachments: attachments.files.length > 0 || extraFiles.length > 0,
    });
  }, [attachments.files, currentWorkspaceId, composerScope, chatNodeId, dbChatId, model, providerId, selectedModel?.providerId, setInput, submitMessage, handleCompact, runsElsewhere, chatTransport, chatBodyRef, dbChatIdRef, tab?.isSubAgent, tab?.additionalSshEnvironments, tab?.sshEnvironment?.id, setTabChatId, chatId, intl]);

  const botManaged = !!(botHome || loadedParentChat?.botWorker);
  const supportsGoal = providerSupportsGoal && !botManaged;

  // --- Goal (codex) ---
  const sendGoalMessage = useCallback((objective: string) => {
    return sendMessage({ text: objective }, { body: { asGoal: true } });
  }, [sendMessage]);
  const { goal, pending: goalPending, startGoal, clearGoal, pauseGoal, resumeGoal } = useGoal({
    dbChatId,
    messages,
    supported: supportsGoal,
    isGenerating,
    sendGoalMessage,
    stop,
  });
  const supportsPlan = hasPlan && !botManaged;
  const goalArmed = supportsGoal && intent === 'goal';
  const handleToggleGoal = useCallback(() => setIntent(value => value === 'goal' ? null : 'goal'), []);
  const handleTogglePlan = useCallback(() => setIntent(value => value === 'plan' ? null : 'plan'), []);
  useEffect(() => {
    if ((intent === 'goal' && !supportsGoal) || (intent === 'plan' && !supportsPlan)) setIntent(null);
  }, [intent, supportsGoal, supportsPlan]);
  // Wraps the normal submit: when goal mode is armed, route the outgoing text
  // through startGoal instead of a plain turn, then disarm.
  const handleSubmitOrGoal = useCallback((message: ComposerSubmission, sendAt?: number, workspaceOverride?: number) => {
    const text = message.text.trim();
    if (sendAt !== undefined && goalArmed) {
      toast.error(intl.formatMessage(scheduleText.goal));
      return Promise.reject(new Error('Goal mode is active'));
    }
    if (goalArmed && supportsGoal && text) {
      const hasContext = message.files.length > 0 || attachments.files.length > 0
        || annotationsForWorkspace(useAnnotationsStore.getState().items, composerScope, chatNodeId, message.skipPreviewComments ? undefined : dbChatId).length > 0
        || lineCommentsForWorkspace(useLineCommentsStore.getState().items, composerScope, chatNodeId).length > 0
        || selectedTextForChat(useSelectedTextStore.getState().items, composerScope, dbChatId, chatNodeId).length > 0;
      if (hasContext) {
        toast.error('Goals currently support text only. Send attachments and context in a regular message first.');
        return;
      }
      if (!startGoal(text)) return;
      setIntent(null);
      setInput('');
      return;
    }
    return handleSubmit(message, sendAt, workspaceOverride);
  }, [goalArmed, supportsGoal, startGoal, handleSubmit, setInput, attachments.files.length, composerScope, chatNodeId, dbChatId, intl]);

  // A draft that asked for a new worktree gets it on its first send: cut the
  // worktree, move this tab into it, then send there once the panel sees the new
  // workspace (the request body takes the workspace from the render). Until the
  // worktree exists the composer keeps the text, and a failure leaves it there.
  const pendingWorktreeSendRef = useRef<{ workspaceId: number; message: ComposerSubmission } | null>(null);
  const prepareWorktree = useCallback(async (beforeMove?: (id: number) => void) => {
    const intent = draftWorktreeIntent(chatId);
    const project = projectsOn(useProjectStore.getState(), chatNodeId).find((p) => p.workspaces.some((w) => w.id === currentWorkspaceId));
    const workspace = project?.workspaces.find((w) => w.id === currentWorkspaceId);
    const draft = useDraftChatStore.getState();
    if (intent.creating) throw Error('Worktree creation already in progress.');
    draft.setCreating(chatId, true);
    try {
      if (!project || !workspace) throw Error('Workspace unavailable.');
      const base = intent.baseBranch
        ?? (await queryClient.fetchQuery(gitBranchesQuery(workspace.worktreePath, chatNodeId))).find((b) => b.current && !b.remote)?.name;
      const created = await createAutoWorkspace(project, { base }, chatNodeId);
      beforeMove?.(created.id);
      draft.clear(chatId);
      const editor = useEditorStore.getState();
      if (editor.activeTabId === chatId) moveDraftToWorkspace(chatId, created.id, project.id, chatNodeId);
      else editor.moveTabToWorkspace(chatId, created.id);
      return created.id;
    } catch (error) {
      draft.setCreating(chatId, false);
      toast.error(intl.formatMessage({ id: 'draftChat.worktreeFailed', defaultMessage: 'Could not create the worktree' }), {
        description: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }, [chatId, chatNodeId, currentWorkspaceId, intl]);

  const handleComposerSubmit = useCallback((message: ComposerSubmission, sendAt?: number): void | Promise<void> => {
    const submit = () => {
      const intent = draftWorktreeIntent(chatId);
      if (dbChatIdRef.current || isMobile || runsElsewhere || !showDraftBar || !intent.newWorktree || !message.text.trim()) return handleSubmitOrGoal(message, sendAt);
      return prepareWorktree(workspaceId => {
        if (sendAt === undefined) pendingWorktreeSendRef.current = { workspaceId, message };
      }).then(workspaceId => {
        if (sendAt !== undefined) return handleSubmitOrGoal(message, sendAt, workspaceId);
      });
    };
    if (!voiceRef.current || dbChatIdRef.current) return submit();
    // A keyboard submit commits the selection even if voice setup is still in flight.
    setBindingVoice(true);
    return voiceRef.current.beforeSend().then(id => {
      if (id !== dbChatIdRef.current) throw Error('The active chat changed. Review your draft before sending.');
      return submit();
    }).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
      throw error;
    }).finally(() => setBindingVoice(false));
  }, [chatId, isMobile, runsElsewhere, showDraftBar, prepareWorktree, handleSubmitOrGoal, voiceRef, dbChatIdRef]);
  useEffect(() => {
    const pending = pendingWorktreeSendRef.current;
    if (!pending || pending.workspaceId !== currentWorkspaceId) return;
    pendingWorktreeSendRef.current = null;
    handleSubmitOrGoal(pending.message);
  }, [currentWorkspaceId, handleSubmitOrGoal]);

  // Only an explicit composer send should include pending Creator screenshots.
  // App messages and the browser toolbar have their own send buttons.
  const handleSubmitRef = useRef<typeof handleComposerSubmit>(handleSubmit);
  handleSubmitRef.current = (message) => {
    const request = { ...message, skipPreviewComments: true };
    return voiceRef.current ? handleComposerSubmit(request) : handleSubmit(request);
  };
  const appMessage = useAppComposer((s) => s.messages[chatId]);
  useEffect(() => {
    // A message can be left for a conversation that is only now being opened.
    if (!appMessage || !visible || historyLoading || useAppComposer.getState().messages[chatId] !== appMessage) return;
    useAppComposer.setState((s) => {
      const messages = { ...s.messages };
      delete messages[chatId];
      return { messages };
    });
    if (appMessage.send) handleSubmitRef.current({ text: appMessage.text, files: [] });
    else setInput([getInput(), appMessage.text].filter(Boolean).join('\n'));
  }, [appMessage, visible, historyLoading, chatId, setInput, getInput]);
  const handleStop = useCallback(() => { void stop(); }, [stop]);
  // Clicking the transcript moves focus out of the composer, whose form handles Escape otherwise.
  // Radix overlays opened from a message claim Escape (preventDefault) before it bubbles here.
  const handleTranscriptKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !isGenerating) return;
    if (isTypingTarget(e.target)) return;
    e.preventDefault();
    if (!e.repeat) handleStop();
  }, [isGenerating, handleStop]);
  const consumePendingSkill = useCallback(() => setPendingSkill(null), []);
  const sendNonce = useAnnotationSendStore((s) => s.nonce);
  useEffect(() => {
    if (sendNonce === 0 || !visible || runsElsewhere) return;
    const { workspaceId: reqWs, nodeId: reqNode, consume } = useAnnotationSendStore.getState();
    // Browser-send leaves the browser panel focused. The visible conversation
    // in the matching workspace consumes the request once.
    if (reqWs !== composerScope || !sameNode(reqNode, chatNodeId)) return;
    const anns = annotationsForWorkspace(useAnnotationsStore.getState().items, composerScope, chatNodeId);
    if (anns.length === 0) { consume(); return; }
    consume();
    handleSubmitRef.current({ text: getInput().trim(), files: [] });
  }, [sendNonce, composerScope, chatNodeId, getInput, visible, runsElsewhere]);

  const submitSteerItem = useCallback(async (item: LiveSteerItem) => {
    const currentChatId = tab?.chatId ?? dbChatIdRef.current;
    let failureStatus: 'failed' | 'unknown' = 'failed';

    try {
      if (!currentChatId) throw new Error('Chat is not ready');

      // Once dispatched, a transport failure cannot tell us whether it arrived.
      failureStatus = 'unknown';
      const result = await api.aiInject({
        chatId: currentChatId,
        content: item.content ?? item.text,
        turnMessageId: item.turnMessageId,
        messageId: item.messageId,
        ...(item.files?.length ? { files: item.files } : {}),
      });
      if (!result.success && result.delivery !== 'accepted') {
        failureStatus = result.delivery === 'not-sent' ? 'failed' : 'unknown';
        throw new Error(result.error ?? 'Failed to steer');
      }
      const messageId = result.message?.id ?? item.messageId;
      if (!messageId) throw new Error('Steer response did not include a message id');

      setLiveSteers((current) =>
        current.map((entry) =>
          entry.localId === item.localId
            ? { ...entry, messageId, status: 'sent' }
            : entry,
        ),
      );
      return 'sent' as const;
    } catch (error) {
      console.error('[ChatPanel] Steer failed:', error);
      setLiveSteers((current) =>
        current.map((entry) =>
          entry.localId === item.localId ? { ...entry, status: failureStatus } : entry,
        ),
      );
      return failureStatus;
    }
  }, [dbChatIdRef, tab?.chatId]);

  const enqueueSteer = useCallback(async (
    text: string,
    draft?: {
      files: PromptInputFile[];
      quotes: SelectedTextSnippet[];
      onFilesTaken: (taken: boolean) => void;
    },
  ) => {
    if (!text.trim() && !draft?.files.length && !draft?.quotes.length) return;

    const item: LiveSteerItem = {
      localId: `live-steer-${crypto.randomUUID()}`,
      // Chosen here rather than by the server, so the reply's marker for where
      // the agent read it can be matched to this item even before /inject answers.
      messageId: crypto.randomUUID(),
      text: text.trim(),
      quotes: draft?.quotes,
      turnMessageId: findLatestTurnMessageId(messagesRef.current),
      status: 'sending',
    };
    setLiveSteers((current) => [...current, item]);
    if (!draft || (!draft.files.length && !draft.quotes.length)) return submitSteerItem(item);

    // Attachments go up the way a turn's do (text files folded in as context,
    // blobs uploaded) before the steer that carries them. The composer keeps
    // them until then: clearing it revokes their blob URLs.
    let prepared: LiveSteerItem;
    try {
      prepared = { ...item, ...await takeSteerDraft(item.text, draft, chatTransport) };
    } catch (error) {
      console.error('[ChatPanel] Steer attachments failed:', error);
      setLiveSteers((current) => current.filter((entry) => entry.localId !== item.localId));
      draft.onFilesTaken(false);
      return 'failed' as const;
    }
    draft.onFilesTaken(true);
    setLiveSteers((current) =>
      current.map((entry) => (entry.localId === item.localId ? prepared : entry)),
    );
    return submitSteerItem(prepared);
  }, [submitSteerItem, chatTransport]);

  const handleSteer = useCallback(async (text: string) => {
    const annStore = useAnnotationsStore.getState();
    const previewNotes = runsElsewhere ? [] : annotationsForWorkspace(annStore.items, composerScope, chatNodeId, dbChatId)
      .filter((a) => a.preview);
    const files = [...attachments.files, ...previewNotes.flatMap(annotationToFiles)];
    const quotes = runsElsewhere ? [] : selectedTextForChat(useSelectedTextStore.getState().items, composerScope, dbChatId, chatNodeId);
    if (!text.trim() && files.length === 0 && quotes.length === 0) return;
    setInput('');
    await enqueueSteer(text, {
      files, quotes,
      onFilesTaken(taken) {
        if (taken) {
          for (const file of attachments.files) attachments.remove(file.id);
          annStore.consume(previewNotes);
          return;
        }
        toast.error('Failed to upload attachments. Please try again.');
        if (!getInput()) setInput(text);
      },
    });
  }, [attachments, getInput, setInput, enqueueSteer, runsElsewhere, composerScope, dbChatId, chatNodeId]);

  // Answer independently of the composer's draft, attachments, and selected context.
  const handleAnswerQuestion = useCallback(async (questionKey: string, text: string) => {
    if (!text.trim()) return;
    if (questionAnswersRef.current[questionKey] !== undefined) return;
    questionAnswersRef.current = { ...questionAnswersRef.current, [questionKey]: text };
    setQuestionAnswers(questionAnswersRef.current);
    try {
      if (isGenerating) {
        const delivery = await enqueueSteer(text);
        // An uncertain delivery stays locked; the steer tray exposes its status.
        if (delivery !== 'failed') return;
      } else {
        await sendMessage({ text });
        return;
      }
    } catch (error) {
      console.error('[ChatPanel] Answer failed:', error);
      toast.error('Failed to send answer. Please try again.');
    }
    const next = { ...questionAnswersRef.current };
    delete next[questionKey];
    questionAnswersRef.current = next;
    setQuestionAnswers(next);
  }, [isGenerating, enqueueSteer, sendMessage]);

  const handleRetrySteer = useCallback((localId: string) => {
    const item = liveSteers.find((entry) => entry.localId === localId);
    if (!item || item.status !== 'failed') return;

    // Only a known unsent attempt can be retried; uncertain deliveries keep their id.
    const retryItem = { ...item, messageId: crypto.randomUUID(), status: 'sending' as const };
    setLiveSteers((current) =>
      current.map((entry) => (entry.localId === localId ? retryItem : entry)),
    );
    void submitSteerItem(retryItem);
  }, [liveSteers, submitSteerItem]);

  const handleDismissSteer = useCallback((localId: string) => {
    setLiveSteers((current) => current.filter((item) => item.localId !== localId));
  }, []);

  const handleSteerControl = useCallback(async (localId: string, action: SteerControl) => {
    const item = liveSteers.find((entry) => entry.localId === localId);
    const currentChatId = tab?.chatId ?? dbChatIdRef.current;
    if (!item?.messageId || item.status !== 'sent' || item.control || !currentChatId) return;
    const { messageId } = item;
    const setControl = (control: SteerControl | undefined) => setLiveSteers((current) =>
      current.map((entry) => (entry.localId === localId ? { ...entry, control } : entry)),
    );

    setControl(action);
    let done = false;
    try {
      const result = await api.aiControlSteer(action, { chatId: currentChatId, messageId });
      if (!result.success) throw new Error(result.error ?? 'Request failed');
      done = result.done === true;
      if (!done) toast.info(intl.formatMessage({ id: 'editor.steer.alreadyRead', defaultMessage: 'The agent has already read this message.' }));
    } catch (error) {
      console.error(`[ChatPanel] Steer ${action} failed:`, error);
      toast.error(action === 'withdraw'
        ? intl.formatMessage({ id: 'editor.steer.withdrawFailed', defaultMessage: "Couldn't withdraw the message." })
        : intl.formatMessage({ id: 'editor.steer.sendNowFailed', defaultMessage: "Couldn't interrupt the agent." }));
    }
    if (!done) {
      setControl(undefined);
      return;
    }
    // Sent now: it leaves the tray like any other, when the reply shows it.
    if (action === 'send-now') return;

    setLiveSteers((current) => current.filter((entry) => entry.localId !== localId));
    setMessages((current) => current.filter((message) => message.id !== messageId));
    // The answer to a question goes back to being unanswered; anything else goes back to the composer.
    const answered = Object.entries(questionAnswersRef.current).find(([, answer]) => answer.trim() === (item.content ?? item.text))?.[0];
    if (answered !== undefined) {
      const { [answered]: _withdrawn, ...rest } = questionAnswersRef.current;
      questionAnswersRef.current = rest;
      setQuestionAnswers(rest);
      return;
    }
    const restored = restoreSteerDraft(item, getInput());
    setInput(restored.text);
    if (restored.files.length) attachments.add(restored.files);
  }, [api, attachments, dbChatIdRef, getInput, intl, liveSteers, setInput, setMessages, tab?.chatId]);

  // The moment the agent reads a follow-up, the reply shows it in place
  // (`data-injected-input`), so it leaves the tray. Only this turn can hold one:
  // scan back to the user message that started it.
  const readSteerIds = useMemo(() => {
    const ids: string[] = [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role === 'user' && !isSteerUserMessage(message)) break;
      for (const part of message.parts) {
        const injected = getInjectedInput(part);
        if (injected) ids.push(injected.id);
      }
    }
    return ids.join('\n');
  }, [messages]);
  // A follow-up leaves the tray the moment the reply shows it, but its persisted row
  // (which holds its images) only arrives with the next history sync: until then the
  // reply's bubble takes its files from here.
  const [sentSteerFiles, setSentSteerFiles] = useState<ReadonlyMap<string, readonly FileUIPart[]>>(() => new Map());
  useEffect(() => {
    const unseen = liveSteers.filter(
      (item): item is LiveSteerItem & { messageId: string; files: FileUIPart[] } =>
        !!item.messageId && !!item.files?.length && !sentSteerFiles.has(item.messageId),
    );
    if (unseen.length === 0) return;
    setSentSteerFiles((current) => {
      const next = new Map(current);
      for (const item of unseen) next.set(item.messageId, item.files);
      return next;
    });
  }, [liveSteers, sentSteerFiles]);

  useEffect(() => {
    if (!readSteerIds) return;
    const read = new Set(readSteerIds.split('\n'));
    setLiveSteers((current) => {
      const next = current.filter((item) => !item.messageId || !read.has(item.messageId));
      return next.length === current.length ? current : next;
    });
  }, [readSteerIds]);

  // Server-delivered child results do not appear in this tab's local steer tray.
  // Subscribe only to the derived flag, then reconcile history when its turn ends.
  const hasExternalChildren = useExternalAgentsStore((state) =>
    [...state.agents.values()].some((agent) => isOnNode(agent, tab?.nodeId) && agent.parentChatId === (tab?.chatId ?? dbChatId)),
  );
  const canStartDraftVoice = showDraftBar && !runsElsewhere && !tab?.additionalSshEnvironments?.length;
  // Off in Settings → Voice by default. Turning it off mid-call ends the call.
  const voiceEnabled = useVoiceEnabled(__APP_TARGET__ !== 'web');
  const voiceDraft = useMemo<VoiceDraftTarget>(() => ({
    setBinding: setBindingVoice,
    async getDraft() {
      const { providerId, ...options } = chatBodyRef.current;
      if (!providerId) throw Error('Select an agent first.');
      const workspaceId = draftWorktreeIntent(chatId).newWorktree ? await prepareWorktree() : options.workspaceId;
      return { ...options, providerId, workspaceId };
    },
    onBound(id) {
      dbChatIdRef.current = id;
      setTabChatId(chatId, id);
      void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.allLists() });
    },
  }), [chatBodyRef, dbChatIdRef, chatId, setTabChatId, prepareWorktree]);
  const [voiceHost, setVoiceHost] = useState<HTMLDivElement | null>(null);
  const [voiceRevision, setVoiceRevision] = useState(0);
  const syncedVoiceRevision = useRef(0);
  const refreshVoice = useCallback(() => {
    setVoiceRevision(value => value + 1);
    void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.allLists() });
  }, []);
  const sentSteerCount = liveSteers.reduce(
    (count, item) => count + (item.status === 'sent' && item.messageId ? 1 : 0),
    0,
  );

  // Stop cuts the stream before a pending tool's final state is delivered.
  // Once the node is idle, use the settled transcript for that approval too.
  const staleApproval = nodeTurnActive === false && messages.at(-1)?.parts.some(
    part => 'state' in part && part.state === 'approval-requested',
  );
  // Waits out `turnSettling` as well as `isGenerating`: a stopped turn leaves
  // `isGenerating` false while the node is still writing the partial reply, and
  // reconciling against that half-written tail replaces the transcript with a
  // version that is missing everything the turn had already streamed.
  useEffect(() => {
    if (!historyLoaded || isGenerating || turnSettling || nodeTurnActive) return;
    if (!staleApproval && sentSteerCount === 0 && !hasExternalChildren && syncedVoiceRevision.current === voiceRevision) return;

    const currentChatId = tab?.chatId ?? dbChatIdRef.current;
    if (!currentChatId) return;

    let active = true;

    api
      .chatHistoryGet(currentChatId, { limit: TAIL_SYNC_SIZE })
      .then(async (result) => {
        if (!active) return;
        const tail = await normalizeHistoryMessages(result?.messages ?? [], api);
        if (!active) return;
        syncedVoiceRevision.current = voiceRevision;
        // A steer that was just sent lands at the end of the transcript, so the
        // tail page is enough to decide which ones the server has persisted —
        // this never needed the whole conversation.
        const persistedMessageIds = new Set(tail.map((message) => message.id));
        setMessages((current) => mergeServerTail(current, tail));
        setLiveSteers((current) =>
          current.filter(
            (item) =>
              item.status !== 'sent' ||
              !item.messageId ||
              !persistedMessageIds.has(item.messageId),
          ),
        );
      })
      .catch((error) => {
        console.error('[ChatPanel] Failed to sync steer messages:', error);
      });

    return () => {
      active = false;
    };
  }, [dbChatIdRef, historyLoaded, isGenerating, turnSettling, nodeTurnActive, staleApproval, hasExternalChildren, sentSteerCount, voiceRevision, setMessages, tab?.chatId]);

  useEffect(() => {
    setLiveSteers([]);
    questionAnswersRef.current = {};
    setQuestionAnswers({});
  }, [chatId]);

  return (
    <ChatDirectoryProvider value={reviewCwd}>
    <FileOpenProvider value={runsElsewhere ? null : isMobile ? openFileOnMobile : inheritedOpenFile}>
    <div
      ref={transcriptRef}
      className={cn(
        "h-full flex flex-col relative",
        // Desktop: the session cards get a column of their own and the chat (composer
        // included) slides over to make room, in step with the cards sliding in.
        // Same duration and curve as the right panel (PANEL_ANIMATION_DURATION /
        // usePanelAnimation): closing the right panel restores the Session cards, so
        // both run at once. On different curves the right panel gave its room back
        // faster than the padding took it, the column overshot its final width and
        // then visibly sprang back at the end.
        !isMobile && "transition-[padding-right] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        !isMobile && agentPanelOpen && SESSION_PANEL_PAD_CLASS,
      )}
    >
      <RewindConfirmDialog
        chatId={dbChatId}
        target={rewindTarget}
        onCancel={cancelRewind}
        onConfirm={confirmRewind}
      />
      <RewindConflictDialog
        files={pendingConflicts?.files ?? null}
        onOpenChange={(open) => { if (!open) dismissConflicts(); }}
        onDismiss={dismissConflicts}
        onConfirm={confirmConflicts}
      />
      {isCanvasChatId(chatId) && <CanvasChatBanner chatId={chatId} />}
      <SelectionToolbar
        containerRef={transcriptRef}
        targetSelector='[data-message-item-role="assistant"]'
        actions={selectionActions}
      />
      <Conversation
        contextRef={conversationRef}
        positionKey={nativePlatform() === 'ios' ? `chat:${getSelectedNodeId()}:${chatId}` : undefined}
        className="flex-1 rounded-xl bg-background font-sans"
        turnActive={isGenerating || turnSettling}
        onKeyDown={handleTranscriptKeyDown}
        // Resize the scrolling viewport when the keyboard appears. Padding only
        // the content leaves the viewport unchanged, so it cannot follow the end.
        style={isMobile ? { paddingBottom: 'var(--keyboard-height, 0px)' } : undefined}
      >
        {floatingIdentity}
        {emptyState && historyReady && !hasConversation && (
          <div className="absolute inset-0 z-10">{emptyState}</div>
        )}
        <ScrollTopLoader
          key={chatId}
          messageCount={messages.length}
          hasMore={chatHasMore}
          loadingMore={chatLoadingMore}
          mobile={isMobile}
          oldestId={messages[0]?.id}
          onLoadMore={chatLoadMore}
        />
        <ConversationContent
          readingPositionReady={historyDbChatId === undefined || (historyLoaded && messages.length > 0)}
          // Fade the edges that meet the tab bar and the composer toolbar
          // instead of clipping a half-cut row of text there.
          // Chromium's thin scrollbar takes an 11px gutter on the right, which
          // pushed the centred column ~5px left of the composer below. Reserving
          // the same gutter on both edges keeps the two columns aligned (and
          // stops the column jumping when the transcript starts to overflow).
          // Not on a phone: there the transcript runs on under the floating
          // composer, and a faded edge would leave its glass nothing to frost.
          // overscroll-y-contain: wheeling down at the bottom otherwise latches the
          // gesture to the viewport, so reversing straight away scrolled nothing
          // until the wheel paused and a new gesture started.
          scrollClassName={cn("[scrollbar-gutter:stable_both-edges]", floatingIdentity && "[--scroll-fade-size:32px]!", !isMobile && "overscroll-y-contain", isMobile && chatHasMore && "overscroll-y-none")}
          fadeEdges={!isMobile}
          // The viewport already clears the keyboard; leave room only for the
          // composer floating over the remaining visible part of the transcript.
          style={isMobile ? { paddingBottom: "calc(var(--composer-height, 0px) + 16px)" } : undefined}
          className={cn(
            "w-full mx-auto",
            botHome
              ? ["max-w-3xl gap-3", isMobile ? "px-3 pt-4 pb-4" : "px-6 pt-8 pb-10"]
              : "max-w-4xl px-4 pt-5 pb-4 gap-1",
            floatingIdentity && "pt-[88px]",
            // Phone: the transcript runs under the status bar and the floating
            // back button; start the first message just below them. Not where
            // the native top bar is a real bar above the web view (Android) —
            // there is nothing to run under, so the room is already made.
            // 4.25rem = the 44pt button (sitting ~4pt under the safe area) plus
            // a ~20pt gap, so the first message doesn't butt against it
            // (3rem left ~4pt, which read as cramped next to ChatGPT's ~22pt).
            isMobile && (floatingHeader || (!coordinator && !embeddedThread)) && !nativeTopBarTakesSpace() && "pt-[calc(env(safe-area-inset-top)+4.25rem)]"
          )}
        >
          {displayMessages.length > 0 && (
            <ChatDbIdContext.Provider value={dbChatId}>
            <ChatProviderIdContext.Provider value={sessionPanelProviderId}>
            <ToolReviewContext.Provider value={reviewingToolIds}>
            <ToolDetachContext.Provider value={detachableToolIds}>
            <MessagesList
              messages={displayMessages}
              status={status}
              onPermissionDecide={handlePermissionDecide}
              onSendTo={handleSendTo}
              onSendToTab={handleSendToTab}
              currentChatId={chatId}
              availableModels={sendToAvailableModels}
              onSendToOpen={loadGlobalModels}
              onRewindToCheckpoint={tab?.options?.autoRun ? undefined : handleRewindToCheckpoint}
              rewindedCheckpoint={tab?.options?.autoRun ? undefined : rewindedCheckpoint}
              onUndoRewind={tab?.options?.autoRun ? undefined : handleUndoRewind}
              turnDiffs={botHome || tab?.options?.autoRun ? undefined : turnDiffs}
              onReviewTurn={tab?.options?.autoRun ? undefined : handleReviewTurn}
              externalAgentNotificationsByTaskId={botHome ? undefined : externalAgentNotificationsByTaskId}
              onAnswerQuestion={!isGenerating || (supportsInjection && !!(tab?.chatId ?? dbChatIdRef.current)) ? handleAnswerQuestion : undefined}
              questionAnswers={questionAnswers}
              liveSteerAttachments={sentSteerFiles}
            />
            </ToolDetachContext.Provider>
            </ToolReviewContext.Provider>
            </ChatProviderIdContext.Provider>
            </ChatDbIdContext.Provider>
          )}
          {botHome ? (
            <BotTypingIndicator active={isGenerating} lastMessage={displayMessages.at(-1)} />
          ) : (
            <ChatWaitingIndicator
              active={isGenerating}
              chatId={dbChatId}
              replyStartedAt={status === 'streaming' ? runningTurnStartedAt(messages.at(-1)) : undefined}
              retry={extractRetry(messages.at(-1))}
              reviewing={reviewingToolIds.size > 0}
            />
          )}
        </ConversationContent>
        {chatLoadingMore && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-background/90 px-3 py-1 text-xs text-muted-foreground">
            <FormattedMessage id="editor.chat.loadingOlder" defaultMessage="Loading older messages..." />
          </div>
        )}
        {/* Rendered after the transcript so it paints over the left gutter. */}
        <ChatNavigator entries={navigatorEntries} />
        {/*
          Frosted so the transcript shows through it. On phones the metrics pills
          float in the bottom-right of this same band, and they sit above this
          button. Lift it clear of that row so the two never overlap.
        */}
        {isMobile ? (
          // iOS draws this button above the WebView, even when Activity covers the mounted chat.
          visible && <ConversationScrollButton glass style={{ bottom: "calc(var(--composer-height, 0px) + 12px + var(--keyboard-height, 0px))" }} />
        ) : (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2">
            <ConversationScrollButton glass className="pointer-events-auto" style={{ bottom: '100%' }} />
            <div ref={setVoiceHost} data-slot="voice-orb" className="pt-6 pb-1 empty:hidden [&>*]:pointer-events-auto" />
          </div>
        )}
      </Conversation>

      <div
        ref={composerRef}
        style={{ '--transcript-gutter': `${transcriptGutter}px` } as CSSProperties}
        className={cn(
          "relative w-full mx-auto pt-0",
          botHome
            ? "max-w-[min(48rem,calc(100%-2*var(--transcript-gutter,0px)))] px-6 pb-5"
            : "max-w-[min(56rem,calc(100%-2*var(--transcript-gutter,0px)))] px-4 pb-[max(1rem,var(--ios-shell-safe-bottom,0px))]",
          // Phone: floats over the bottom of the transcript, which scrolls on
          // under its glass (the card itself is frosted; around it, nothing).
          // `absolute` also anchors the floating metrics row (see below).
          isMobile && "absolute inset-x-0 bottom-0 z-20 px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))]",
          isMobile &&
            "group-data-[keyboard-open=true]/mobile-shell:fixed group-data-[keyboard-open=true]/mobile-shell:bottom-[var(--keyboard-height)] group-data-[keyboard-open=true]/mobile-shell:z-50 group-data-[keyboard-open=true]/mobile-shell:max-w-none group-data-[keyboard-open=true]/mobile-shell:px-4 group-data-[keyboard-open=true]/mobile-shell:pb-1 group-data-[keyboard-open=true]/mobile-shell:pt-2",
          // Hidden, not unmounted, while the transcript loads: the composer keeps
          // its draft and its measured height, and it can't be tapped or focused.
          (historyLoading || historyFailed) && "invisible"
        )}
      >
        {reconnecting ? (
          // A dropped stream (typically the phone coming back from background)
          // that is being resumed: not an error yet, so no red banner with the
          // raw fetch message ("Load failed").
          <NoticeGlass on={isMobile}>
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
            <span><FormattedMessage id="editor.chat.reconnecting" defaultMessage="Reconnecting…" /></span>
          </div>
          </NoticeGlass>
        ) : chatError && status === 'error' && (
          <NoticeGlass on={isMobile}>
          <div className="mb-2 flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 mt-0.5"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>
            {reconnectFailed ? (
              <>
                <span className="flex-1"><FormattedMessage id="editor.chat.connectionLost" defaultMessage="Connection lost. The reply may still be running on your computer." /></span>
                <button
                  type="button"
                  onClick={retryReconnect}
                  className="shrink-0 font-medium underline-offset-2 hover:underline"
                >
                  <FormattedMessage id="editor.chat.reconnect" defaultMessage="Retry" />
                </button>
              </>
            ) : (
              <span className="break-all">{chatError.message || intl.formatMessage({ id: 'editor.chat.errorOccurred', defaultMessage: 'An error occurred' })}</span>
            )}
          </div>
          </NoticeGlass>
        )}
        {(isCompacting || compactResult || showCompactBanner) && (
        <NoticeGlass on={isMobile}>
        {isCompacting ? (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-status-info/10 px-3 py-1.5 text-xs text-status-info">
            <svg className="size-3.5 animate-spin" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="32" strokeLinecap="round" /></svg>
            <span><FormattedMessage id="editor.compact.loading" defaultMessage="Compacting conversation history..." /></span>
          </div>
        ) : compactResult ? (
          <div className="mb-2 flex items-center justify-between rounded-lg bg-status-ok/10 px-3 py-1.5 text-xs text-status-ok">
            <span>
              {compactResult.originalMessageCount && compactResult.newMessageCount
                ? intl.formatMessage(
                    { id: 'editor.compact.doneMessages', defaultMessage: 'Context compacted ({original} messages → {updated} for model)' },
                    { original: compactResult.originalMessageCount, updated: compactResult.newMessageCount },
                  )
                : intl.formatMessage({ id: 'editor.compact.done', defaultMessage: 'Context compacted' })}
            </span>
            <button className="ml-2 rounded px-1.5 py-0.5 hover:bg-status-ok/10 transition-colors" onClick={() => setCompactResult(null)}>
              &times;
            </button>
          </div>
        ) : showCompactBanner ? (
          <div className="mb-2 flex items-center justify-between rounded-lg bg-status-warn/10 px-3 py-1.5 text-xs text-status-warn">
            <span>
              {compactedInfo.originalTokenCount && compactedInfo.newTokenCount
                ? intl.formatMessage(
                    { id: 'editor.compact.doneTokens', defaultMessage: 'Context compacted ({original} → {updated} tokens)' },
                    { original: compactedInfo.originalTokenCount, updated: compactedInfo.newTokenCount },
                  )
                : intl.formatMessage({ id: 'editor.compact.done', defaultMessage: 'Context compacted' })}
            </span>
            <button className="ml-2 rounded px-1.5 py-0.5 hover:bg-status-warn/10 transition-colors" onClick={() => setCompactDismissed(JSON.stringify(compactedInfo))}>
              &times;
            </button>
          </div>
        ) : null}
        </NoticeGlass>
        )}
        {showCacheExpiredNotice ? (() => {
          const clearCommand = <code className="rounded bg-status-warn/15 px-1 font-mono">/clear</code>;
          const cachedTokens = displayedContextUsage?.usedTokens;

          return (
            <NoticeGlass on={isMobile}>
            <div className="mb-2 flex items-start justify-between gap-2 rounded-lg border border-status-warn/15 bg-status-warn/10 px-3 py-1.5 text-xs text-status-warn">
              <span>
                {cachedTokens ? (
                  <FormattedMessage
                    id="editor.cacheExpiry.withTokens"
                    defaultMessage="Prompt cache expired after an hour idle — {tokens} tokens are no longer cached and will be re-read on your next message. Use {command} to start fresh."
                    values={{ tokens: cachedTokens.toLocaleString(), command: clearCommand }}
                  />
                ) : (
                  <FormattedMessage
                    id="editor.cacheExpiry.noTokens"
                    defaultMessage="Prompt cache expired after an hour idle — this conversation is no longer cached. Use {command} to start fresh."
                    values={{ command: clearCommand }}
                  />
                )}
              </span>
              <button
                type="button"
                className="ml-2 shrink-0 rounded px-1.5 py-0.5 transition-colors hover:bg-status-warn/15"
                onClick={dismissCacheExpiredNotice}
                aria-label={intl.formatMessage({ id: 'editor.cacheExpiry.dismiss', defaultMessage: 'Dismiss' })}
              >
                &times;
              </button>
            </div>
            </NoticeGlass>
          );
        })() : null}
        {/*
          Session / rate-limit / context pills. They float just above the
          composer, over the bottom of the transcript, instead of sitting in the
          layout, so they cost no height. The row lets clicks through to the
          transcript underneath; only the pills themselves take them.

          Desktop pills are translucent + blurred so the text scrolling under
          them stays legible as a smudge rather than colliding with the labels.

          No `backdrop-blur` here: with the keyboard up this row's parent turns
          into a blurred surface and becomes the backdrop root, so a blur on the
          pills can only sample inside that parent — they sit above it, so it
          silently does nothing and they read as plain translucent. Dropping it
          keeps them looking the same whether the keyboard is up or not.
        */}
        {!metricsInSessionPanel && (
        <div
          ref={pillsRef}
          className={cn(
            "flex items-start gap-2",
            isMobile
              ? "pointer-events-none absolute bottom-full right-3 z-20 mb-1 max-w-[calc(100%-1.5rem)] flex-wrap justify-end [&>*]:pointer-events-auto"
              // Spans the composer's width (not sized to content) so the
              // `@container` queries below still have a width to measure.
              : "@container pointer-events-none absolute inset-x-4 bottom-full z-10 mb-2 min-w-0 flex-nowrap items-center justify-end [&>*]:pointer-events-auto"
          )}
        >
          {showContextUsage && displayedContextUsage ? (
            isMobile ? (
              <MobileContextUsage
                chatId={dbChatId}
                detailedContextUsage={displayedContextUsage.detailedContextUsage}
                maxTokens={displayedContextUsage.maxTokens}
                usage={displayedContextUsage.usage}
                usedTokens={displayedContextUsage.usedTokens}
              />
            ) : (
              <Context chatId={dbChatId} detailedContextUsage={displayedContextUsage.detailedContextUsage} maxTokens={displayedContextUsage.maxTokens} usage={displayedContextUsage.usage} usedTokens={displayedContextUsage.usedTokens}>
                <ContextTrigger className={floatingPillClassName} />
                <ContextContent>
                  <ContextDetailedContent />
                </ContextContent>
              </Context>
            )
          ) : null}
        </div>
        )}
        {latestTodos.length > 0 ? (
          <div className="mb-2 max-h-[150px] overflow-y-auto rounded-xl border border-border/50 bg-background px-3 py-2 code-scrollbar dark:border-border/35">
            <TodoQueue todos={latestTodos} live={status === 'streaming' || status === 'submitted'} />
          </div>
        ) : null}
        {composerHeader}
        <AppContextTray tabId={chatId} />
        {!runsElsewhere && (
          <>
            <AnnotationTray workspaceId={composerScope} nodeId={chatNodeId} chatId={dbChatId} />
            {/* The iOS composer draws these itself, as inline chips. */}
            {!nativeComposer && <SelectedTextTray workspaceId={composerScope} nodeId={chatNodeId} chatId={dbChatId} />}
            <LineCommentTray workspaceId={composerScope} nodeId={chatNodeId} />
          </>
        )}
        <WorkflowApprovalsBar chatId={tab?.chatId ?? dbChatIdRef.current} />
        {/* Specs are board work, and the board is this machine's. */}
        {goal && (
          <GoalBanner
            goal={goal}
            pending={goalPending || !dbChatId}
            isGenerating={isGenerating}
            onClear={clearGoal}
            onPause={pauseGoal}
            onResume={resumeGoal}
          />
        )}
        {showDraftBar ? (
          <div inert={bindingVoice} className="contents">
            <DraftChatBar onChanging={setEnvironmentChanging} tabId={chatId} providerId={tab?.providerId ?? providerId} workspaceId={currentWorkspaceId} sshEnvironment={sshEnvironment} isMobile={isMobile} />
          </div>
        ) : dbChatId && (loadedProviderId ?? providerId) === 'custom' && !readOnlyReason && !tab?.isSubAgent && !tab?.isSideChat ? (
          <div className="mb-1.5 flex min-w-0 items-center px-1">
            <EnvironmentPicker onChanging={setEnvironmentChanging} tabId={chatId} chatId={dbChatId} selected={sshEnvironment} localDir={localWorkspaceDir}
              isMobile={isMobile} busy={isGenerating || turnSettling || isCompacting} />
          </div>
        ) : sshEnvironment ? (
          <div className="mb-1.5 flex min-w-0 items-center gap-1.5 px-3 text-xs text-muted-foreground">
            <Server className="size-3.5 shrink-0" />
            <span className="truncate">{sshEnvironment.name}</span>
            <span className="shrink-0 text-muted-foreground/70">SSH</span>
          </div>
        ) : chatNodeId != null && <RemoteMachineLabel nodeId={chatNodeId} />}
        {readOnlyReason != null ? (
          <div
            role="status"
            className={cn(
              "rounded-xl px-4 py-3 text-xs text-muted-foreground",
              isMobile ? "liquid-glass" : "border border-border/50 bg-muted/20 dark:border-border/35",
            )}
          >
            {readOnlyReason}
          </div>
        ) : <>
        {/* Sits right on the composer's top edge, so nothing goes between them. */}
        <SteerTray
          items={liveSteers}
          canRetry={isGenerating}
          canWithdraw={isGenerating && supportsSteerWithdraw}
          canSendNow={isGenerating && supportsSteerSendNow}
          onControl={handleSteerControl}
          onRetry={handleRetrySteer}
          onDismiss={handleDismissSteer}
        >
          {dbChatId != null && <ScheduledTray chatId={dbChatId} visible={visible} busy={isGenerating} />}
        </SteerTray>
        <ChatComposer
          voice={!botManaged && __APP_TARGET__ !== 'web' && voiceEnabled && !remoteTab && !isMobile && !tab?.isSideChat && !tab?.isSubAgent && !tab?.options?.autoRun && (dbChatId || canStartDraftVoice)
            ? { chatId: dbChatId ?? voiceDraft, setSlot: setVoiceSlot, refresh: refreshVoice, host: voiceHost } : undefined}
          // `invisible` above only hides the web composer: the packaged apps draw a native
          // one over its spacer, which keeps its box, so it has to be told to hide too.
          visible={visible && !historyLoading && !historyFailed}
          promptSuggestion={promptSuggestion}
          messagePlaceholder={embeddedThread
            ? intl.formatMessage({ id: 'project.thread.reply', defaultMessage: 'Reply directly to this thread…' })
            : coordinator?.key?.startsWith('coordinator/project/')
              ? intl.formatMessage({ id: 'project.chat.message', defaultMessage: 'Message the project…' })
              : reviewChat
                ? intl.formatMessage({ id: 'codeReview.assistant.placeholder', defaultMessage: 'Ask about this pull request…' })
              : botHome && coordinatorTitle
                ? intl.formatMessage({ id: 'bots.messagePlaceholder', defaultMessage: 'Message {name}…' }, { name: coordinatorTitle })
                : undefined}
          isOperonProvider={isOperonProvider}
          dbChatId={tab?.chatId ?? dbChatIdRef.current}
          quotaAt={quotaSendTime(model, isCodex ? polledCodexRateLimits : null, displayedClaudeRateLimits)}
          changingEnvironment={environmentChanging || bindingVoice}
          onSubmit={handleComposerSubmit}
          status={status}
          onStop={handleStop}
          isGenerating={isGenerating}
          selectorOpen={selectorOpen}
          setSelectorOpen={setSelectorOpen}
          selectedModel={selectedModel}
          availableModels={availableModels}
          model={model}
          setModel={handleSetModelAndRemember}
          otherAgentModels={agentSwitch.otherAgentModels}
          onSwitchAgent={projectMainChat ? agentSwitch.requestSwitch : undefined}
          modelRefresh={modelManagement.modelRefresh}
          onOpenModelPicker={projectMainChat ? loadGlobalModels : undefined}
          thinkingEffort={thinkingEffort}
          setThinkingEffort={setThinkingEffortAndRemember}
          thinkingEffortOptions={thinkingEffortOptions}
          modeOptions={modeOptions}
          currentMode={currentMode}
          setMode={handleSetMode}
          botManaged={botManaged}
          supportsDynamicSwitch={canDynamicSwitch}
          canEditTurnSettings={supportsDynamicSwitch || (selectedModel?.providerId ?? providerId) === 'codex'}
          canSteer={isGenerating && supportsInjection && !!(tab?.chatId ?? dbChatIdRef.current)}
          steerPending={steerPending}
          onSteer={handleSteer}
          serviceTierOptions={serviceTierOptions}
          currentServiceTier={currentServiceTier}
          toggleFastMode={handleToggleFastMode}
          contextWindow={botManaged || (isMobile && !metricsInSessionPanel && !hasNativeComposer()) ? undefined : contextWindow}
          goalSupported={supportsGoal}
          goalArmed={goalArmed}
          onToggleGoal={handleToggleGoal}
          planArmed={planArmed}
          onTogglePlan={supportsPlan ? handleTogglePlan : undefined}
          slashCommands={slashCommands}
          compactWhenIdle={isMobile}
          floating={isMobile}
          mobileKeyboardOpen={isMobile && mobileKeyboardOpen}
          hasPreviewComments={!runsElsewhere && pendingAnnotations.some((a) => a.preview)}
          hasPendingContext={!runsElsewhere && (pendingAnnotations.length > 0 || pendingLineCommentCount > 0 || pendingQuotes.length > 0)}
          quotes={nativeComposer ? pendingQuotes : undefined}
          onRemoveQuote={(id) => useSelectedTextStore.getState().remove(id)}
          pendingSkill={pendingSkill}
          onPendingSkillConsumed={consumePendingSkill}
          initialSkills={initialSkills}
          onSkillsChange={saveDraftSkills}
        />
        </>}
      </div>
      {showHistoryLoading && <ConversationLoading />}
      {historyFailed && <ChatLoadFailed nodeId={chatNodeId} error={historyLoadError} onRetry={retryHistory} />}
      {projectMainChat && <AgentSwitchDialog {...agentSwitch.dialog} from={agentSwitch.currentAgent ?? selectedModel?.group ?? providerId ?? ''} />}
      <AgentPanel
        open={agentPanelOpen}
        live={visible}
        chatId={tab?.chatId ?? dbChatIdRef.current}
        providerId={sessionPanelProviderId}
        running={status === 'submitted' || status === 'streaming'}
        variant={isMobile ? 'overlay' : 'inline'}
        usageCards={sessionUsageCards}
        facts={sessionFacts}
        onClose={closeSessionPanel}
        onUseSkill={handleSessionPanelSkill}
      />
      {isMobile && dbChatId !== undefined && reviewCwd && (
        <MobileSheet
          open={!!mobileReviewMessageUid}
          onClose={() => setMobileReviewMessageUid(null)}
          bodyClassName="px-0 pb-0"
          showClose={false}
          titleInBody
        >
          {mobileReviewMessageUid && <Suspense fallback={<DialogTitle className="p-5 text-base font-semibold">Loading review...</DialogTitle>}>
            <MobileTurnDiffReview
              chatId={dbChatId}
              rootPath={reviewCwd}
              messageUid={mobileReviewMessageUid}
              onClose={() => setMobileReviewMessageUid(null)}
            />
          </Suspense>}
        </MobileSheet>
      )}
      {isMobile && (
        <MobileFilePreviewSheet
          preview={mobilePreview}
          rootPath={reviewCwd}
          onOpenLink={(link) => setMobilePreview({ ...link, nonce: Date.now() })}
          onClose={() => setMobilePreview(null)}
        />
      )}
    </div>
    </FileOpenProvider>
    </ChatDirectoryProvider>
  );
}

// Desktop metrics pills float over the transcript. Keep the blur small: at 24px
// the black text underneath averaged out into a flat grey slab; at 8px with a
// 75% fill the pill reads white with only a faint hint of what's behind it.
// `!`: the triggers' own `shadow-none` survives cn(), which can't tell that
// the custom `shadow-card` replaces it.
const floatingPillClassName =
  "shrink-0 border-border/50 bg-popover/75 shadow-card! backdrop-blur-sm backdrop-saturate-[1.8] dark:border-border/35 @max-[460px]:gap-1 @max-[460px]:px-2";

/**
 * Phone: a notice above the floating composer sits over the transcript, and its
 * 10% tint alone let the messages behind read through it. The composer's glass
 * goes underneath, the tint stays on top; elsewhere the notice is unchanged.
 */
function NoticeGlass({ on, children }: { on: boolean; children: React.ReactNode }) {
  if (!on) return <>{children}</>;
  return <div className="mb-2 overflow-hidden rounded-lg liquid-glass [&>*]:mb-0">{children}</div>;
}

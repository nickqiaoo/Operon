import { memo, useCallback, useMemo, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { UIMessage } from 'ai'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
  type ConversationScrollHandle,
} from '@/components/ai-elements/conversation'
import { QuoteReplyContext } from '@/components/mobile/MessageMenu'
import { SelectionToolbar } from '@/components/ui/selection-toolbar'
import { changedOwnFiles, type useTurnDiffs } from '@/lib/chat-queries'
import { nativePlatform, nativeTopBarTakesSpace } from '@/lib/native'
import { hasNativeComposer } from '@/lib/native-composer'
import { openTurnReview } from '@/lib/open-turn-review'
import { isTypingTarget } from '@/lib/shadcn-react/message-scroller/components'
import { cn } from '@/lib/utils'
import { getSelectedNodeId } from '@/lib/web-auth'
import { botMessages } from '../components/bot-messages'
import { ChatDbIdContext, ChatProviderIdContext } from '../components/chat-db-id-context'
import { buildChatNavigatorEntries, ChatNavigator } from '../components/ChatNavigator'
import { BotTypingIndicator, ChatWaitingIndicator } from '../components/ChatWaitingIndicator'
import { MessagesList } from '../components/MessagesList'
import { ScrollTopLoader } from '../components/ScrollTopLoader'
import { ToolDetachContext } from '../components/tool-detach-context'
import { ToolReviewContext } from '../components/tool-review-context'
import { runningTurnStartedAt } from '../components/turn-duration'
import { useVoiceMessages, type LiveTranscripts, type updateTranscript } from '../components/voice-messages'
import type { useChatActions } from '../hooks/useChatActions'
import type { useChatHistory } from '../hooks/useChatHistory'
import { useChatIndexState } from '../hooks/useChatIndexState'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import type { DynamicModel } from '../hooks/useModelManagement'
import type { useRewindController } from '../hooks/useRewindController'
import { extractDetachable, extractRetry, extractReviewing } from '../utils/chatMetadata'
import { useChatSession, useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import type { HistoryStatus } from './useHistoryStatus'
import { useRequestedPosition } from './useRequestedPosition'
import { REPLY_SELECTOR, useNativeSelectionAsk, useSelectionActions } from './useSelectionActions'
import type { SteerQueue } from './useSteerQueue'
import type { TurnControls } from './useTurnControls'

type Runtime = ReturnType<typeof useChatRuntime>
type History = ReturnType<typeof useChatHistory>
type Rewind = ReturnType<typeof useRewindController>
type Actions = ReturnType<typeof useChatActions>

interface TranscriptProps {
  chat: ChatIdentity
  /** The panel's root: what the selection toolbar and "scroll to this approval" look inside. */
  rootRef: RefObject<HTMLDivElement | null>
  visible: boolean
  messages: UIMessage[]
  status: Runtime['status']
  isGenerating: boolean
  turnSettling: boolean
  onStop: () => void
  /** What is being said in a voice call, until it is saved as messages. */
  transcripts: LiveTranscripts
  onTranscript: (event: Parameters<typeof updateTranscript>[1]) => void
  history: HistoryStatus
  hasMore: boolean
  loadingMore: boolean
  loadMore: History['loadMore']
  emptyState?: ReactNode
  conversationHeader?: ReactNode
  floatingHeader: boolean
  /** The agent whose Session panel tools open; undefined where it has none. */
  sessionProviderId: string | undefined
  /** The agent runs over SSH: files it names are not here. */
  runsElsewhere: boolean
  /** Where the changed files are; null when they can't be read from here. */
  reviewCwd: string | null
  turnDiffs: ReturnType<typeof useTurnDiffs>
  models: DynamicModel[]
  onModelsOpen: () => void
  onSendTo: Actions['handleSendTo']
  onSendToTab: Actions['handleSendToTab']
  onPermissionDecide: TurnControls['decidePermission']
  /** Undefined while an answer has nowhere to go. */
  onAnswerQuestion?: SteerQueue['answerQuestion']
  rewindedCheckpoint: Rewind['rewindedCheckpoint']
  onRewind: Rewind['handleRewindToCheckpoint']
  onUndoRewind: Rewind['handleUndoRewind']
}

/**
 * The conversation itself: messages, the turn rail, the scroll button and what
 * shows while waiting. The only part of the panel that renders as a reply streams.
 */
export const Transcript = memo(function Transcript({
  chat,
  rootRef,
  visible,
  messages,
  status,
  isGenerating,
  turnSettling,
  onStop,
  transcripts,
  onTranscript,
  history,
  hasMore,
  loadingMore,
  loadMore,
  emptyState,
  conversationHeader,
  floatingHeader,
  sessionProviderId,
  runsElsewhere,
  reviewCwd,
  turnDiffs,
  models,
  onModelsOpen,
  onSendTo,
  onSendToTab,
  onPermissionDecide,
  onAnswerQuestion,
  rewindedCheckpoint,
  onRewind,
  onUndoRewind,
}: TranscriptProps) {
  const { chatId, tab, dbChatId, isMobile, isBotHome } = chat
  const session = useChatSessionStore()
  const questionAnswers = useChatSession((state) => state.questionAnswers)
  const sentSteerFiles = useChatSession((state) => state.sentSteerFiles)
  const setVoiceHost = useCallback((voiceHost: HTMLDivElement | null) => session.setState({ voiceHost }), [session])

  const transcript = useVoiceMessages(messages, transcripts, onTranscript)
  const displayMessages = useMemo(
    () => (isBotHome ? botMessages(transcript, isMobile ? 'phone' : 'desktop', isGenerating) : transcript),
    [isBotHome, isMobile, transcript, isGenerating],
  )
  // One rail tick per prompt, with the reply's opening line for the hover card.
  const navigatorEntries = useMemo(() => buildChatNavigatorEntries(displayMessages), [displayMessages])
  const { externalAgentNotificationsByTaskId } = useChatIndexState({ chatId, messages, historyLoaded: history.loaded })

  // Keyed by the ids, so a streaming reply doesn't hand every tool row a new set.
  const running = status === 'submitted' || status === 'streaming'
  const lastMessage = messages.at(-1)
  const reviewingToolIds = useIdSet(running ? extractReviewing(lastMessage) : NO_IDS)
  const detachableToolIds = useIdSet(running ? extractDetachable(lastMessage) : NO_IDS)

  const scrollRef = useRef<ConversationScrollHandle>(null)
  const positionKey = nativePlatform() === 'ios' ? `chat:${getSelectedNodeId()}:${chatId}` : undefined
  useRequestedPosition({ chat, rootRef, scrollRef, positionKey, visible, historyLoaded: history.loaded })
  const selectionActions = useSelectionActions(chat)
  const quoteReply = useNativeSelectionAsk(chat, rootRef, visible && isMobile && hasNativeComposer() && !runsElsewhere)
  const reviewTurn = useReviewTurn(chat, reviewCwd, turnDiffs)

  // Clicking the transcript moves focus out of the composer, whose form handles Escape otherwise.
  // Radix overlays opened from a message claim Escape (preventDefault) before it bubbles here.
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !isGenerating) return
      if (isTypingTarget(e.target)) return
      e.preventDefault()
      if (!e.repeat) onStop()
    },
    [isGenerating, onStop],
  )

  const hasConversation = isGenerating || displayMessages.length > 0
  const floatingIdentity = history.ready && hasConversation && conversationHeader
  // A prompt that ran on a schedule has nobody beside it to take changes back.
  const autoRun = tab?.options?.autoRun

  return (
    <>
      {/* The container is the whole panel; the selector narrows it to the agent's
          messages, so a selection in the composer raises nothing. */}
      <SelectionToolbar containerRef={rootRef} targetSelector={REPLY_SELECTOR} actions={selectionActions} />
      <Conversation
        contextRef={scrollRef}
        positionKey={positionKey}
        className="flex-1 rounded-xl bg-background"
        turnActive={isGenerating || turnSettling}
        onKeyDown={handleKeyDown}
        // Resize the scrolling viewport when the keyboard appears. Padding only
        // the content leaves the viewport unchanged, so it cannot follow the end.
        style={isMobile ? KEYBOARD_INSET : undefined}
      >
        {floatingIdentity}
        {emptyState && history.ready && !hasConversation && <div className="absolute inset-0 z-10">{emptyState}</div>}
        <ScrollTopLoader
          key={chatId}
          messageCount={messages.length}
          hasMore={hasMore}
          loadingMore={loadingMore}
          mobile={isMobile}
          oldestId={messages[0]?.id}
          onLoadMore={loadMore}
        />
        <ConversationContent
          readingPositionReady={!history.saved || (history.loaded && messages.length > 0)}
          // Fade the edges that meet the tab bar and the composer toolbar
          // instead of clipping a half-cut row of text there. 64px is about three
          // rows: over a shorter ramp the top and bottom of one row differ so much
          // that the row itself looks cut. Deeper where the
          // scroll button and a Bot's portrait float, so the text dissolves
          // under them instead of being cut in half by them.
          // Chromium's thin scrollbar takes an 11px gutter on the right, which
          // pushed the centred column ~5px left of the composer below. Reserving
          // the same gutter on both edges keeps the two columns aligned (and
          // stops the column jumping when the transcript starts to overflow).
          // Not on a phone: there the transcript runs on under the floating
          // composer, and a faded edge would leave its glass nothing to frost.
          // overscroll-y-contain: wheeling down at the bottom otherwise latches the
          // gesture to the viewport, so reversing straight away scrolled nothing
          // until the wheel paused and a new gesture started.
          scrollClassName={cn(
            '[scrollbar-gutter:stable_both-edges]',
            floatingIdentity ? '[--scroll-fade-top-size:96px]' : '[--scroll-fade-top-size:64px]',
            !isMobile && 'overscroll-y-contain [--scroll-fade-bottom-size:64px]',
            isMobile && hasMore && 'overscroll-y-none',
          )}
          fadeEdges={!isMobile}
          // The viewport already clears the keyboard; leave room only for the
          // composer floating over the remaining visible part of the transcript.
          style={isMobile ? COMPOSER_INSET : undefined}
          className={cn(
            'w-full mx-auto',
            isBotHome
              ? ['max-w-3xl gap-3', isMobile ? 'px-3 pt-4 pb-4' : 'px-6 pt-8 pb-10']
              : 'max-w-4xl px-4 pt-5 pb-4 gap-1',
            floatingIdentity && 'pt-[88px]',
            // Phone: the transcript runs under the status bar and the floating
            // back button; start the first message just below them. Not where
            // the native top bar is a real bar above the web view (Android) —
            // there is nothing to run under, so the room is already made.
            // 4.25rem = the 44pt button (sitting ~4pt under the safe area) plus
            // a ~20pt gap, so the first message doesn't butt against it
            // (3rem left ~4pt, which read as cramped next to ChatGPT's ~22pt).
            isMobile &&
              (floatingHeader || (!chat.coordinator && !chat.embedded)) &&
              !nativeTopBarTakesSpace() &&
              'pt-[calc(env(safe-area-inset-top)+4.25rem)]',
          )}
        >
          {displayMessages.length > 0 && (
            <ChatDbIdContext.Provider value={dbChatId}>
              <ChatProviderIdContext.Provider value={sessionProviderId}>
                <ToolReviewContext.Provider value={reviewingToolIds}>
                  <ToolDetachContext.Provider value={detachableToolIds}>
                    <QuoteReplyContext.Provider value={quoteReply}>
                      <MessagesList
                        messages={displayMessages}
                        status={status}
                        onPermissionDecide={onPermissionDecide}
                        onSendTo={onSendTo}
                        onSendToTab={onSendToTab}
                        currentChatId={chatId}
                        availableModels={models}
                        onSendToOpen={onModelsOpen}
                        onRewindToCheckpoint={autoRun ? undefined : onRewind}
                        rewindedCheckpoint={autoRun ? undefined : rewindedCheckpoint}
                        onUndoRewind={autoRun ? undefined : onUndoRewind}
                        turnDiffs={isBotHome || autoRun ? undefined : turnDiffs}
                        onReviewTurn={autoRun ? undefined : reviewTurn}
                        externalAgentNotificationsByTaskId={isBotHome ? undefined : externalAgentNotificationsByTaskId}
                        onAnswerQuestion={onAnswerQuestion}
                        questionAnswers={questionAnswers}
                        liveSteerAttachments={sentSteerFiles}
                      />
                    </QuoteReplyContext.Provider>
                  </ToolDetachContext.Provider>
                </ToolReviewContext.Provider>
              </ChatProviderIdContext.Provider>
            </ChatDbIdContext.Provider>
          )}
          {isBotHome ? (
            <BotTypingIndicator active={isGenerating} lastMessage={displayMessages.at(-1)} />
          ) : (
            <ChatWaitingIndicator
              active={isGenerating}
              chatId={dbChatId}
              replyStartedAt={status === 'streaming' ? runningTurnStartedAt(lastMessage) : undefined}
              retry={extractRetry(lastMessage)}
              reviewing={reviewingToolIds.size > 0}
            />
          )}
        </ConversationContent>
        {/* A phone has ScrollTopLoader's delayed spinner; this would flash under the status bar on every page. */}
        {loadingMore && !isMobile && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-background/90 px-3 py-1 text-xs text-muted-foreground">
            <FormattedMessage id="editor.chat.loadingOlder" defaultMessage="Loading older messages…" />
          </div>
        )}
        {/* Rendered after the transcript so it paints over the left gutter. */}
        <ChatNavigator entries={navigatorEntries} />
        {/*
          Frosted on phones, where the transcript shows through it. The metrics pills
          float in the bottom-right of this same band, and they sit above this
          button. Lift it clear of that row so the two never overlap.
        */}
        {isMobile ? (
          // iOS draws this button above the WebView, even when Activity covers the mounted chat.
          visible && <ConversationScrollButton glass style={PHONE_SCROLL_BUTTON} />
        ) : (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2">
            <ConversationScrollButton className="pointer-events-auto bg-popover" style={SCROLL_BUTTON} />
            <div
              ref={setVoiceHost}
              data-slot="voice-orb"
              className="pt-6 pb-1 empty:hidden [&>*]:pointer-events-auto"
            />
          </div>
        )}
      </Conversation>
    </>
  )
})

const KEYBOARD_INSET = { paddingBottom: 'var(--keyboard-height, 0px)' }
const COMPOSER_INSET = { paddingBottom: 'calc(var(--composer-height, 0px) + 16px)' }
const PHONE_SCROLL_BUTTON = { bottom: 'calc(var(--composer-height, 0px) + 12px + var(--keyboard-height, 0px))' }
const SCROLL_BUTTON = { bottom: 'calc(100% - 0.5rem)' }

const NO_IDS: string[] = []

/** `ids` as a set that stays the same object while the ids do. */
function useIdSet(ids: string[]): ReadonlySet<string> {
  const key = ids.join('\n')
  return useMemo(() => new Set(key ? key.split('\n') : []), [key])
}

/** Opens the changes of one turn: in the Review tab, or on a phone in a sheet over the chat. */
function useReviewTurn(
  { dbChatId, isMobile }: ChatIdentity,
  cwd: string | null,
  turnDiffs: ReturnType<typeof useTurnDiffs>,
) {
  const intl = useIntl()
  const session = useChatSessionStore()
  return useCallback(
    (messageUid: string) => {
      if (dbChatId === undefined || !cwd) return
      if (isMobile) {
        session.setState({ mobileReviewTurn: messageUid })
        return
      }
      const isLatestTurn = turnDiffs?.turns.filter(changedOwnFiles).at(-1)?.messageUid === messageUid
      openTurnReview(
        cwd,
        dbChatId,
        messageUid,
        intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' }),
        isLatestTurn,
      )
    },
    [dbChatId, cwd, isMobile, turnDiffs, intl, session],
  )
}

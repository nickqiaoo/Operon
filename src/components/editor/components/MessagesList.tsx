import { ReplyBrowserUrls, shownBrowserUrls } from '@/lib/browser-links'
import { ReportDeliveries } from '@/components/logical-project/DeliveryLinks'
import { matchApp, panelEntry } from '@/components/mcp-apps/tool-part'
import type { PermissionDecide } from './permission-utils'
import { useEditorStore } from '@/stores/editor-store'
import { InlineApp } from '@/components/mcp-apps/InlineApp'
import { useLocalAppCatalog } from '@/lib/mcp-app-queries'
import { changedOwnFiles } from '@/lib/chat-queries'
import { useChatNodeId } from '@/lib/chat-api-context'
import { ConversationItem } from '@/components/ai-elements/conversation'
import { cn } from '@/lib/utils'
import type { FileUIPart, UIMessage } from 'ai'
import {
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import type { DisplayMessage } from './voice-messages'
import { CornerDownRight } from 'lucide-react'
import { ToolDetachContext } from './tool-detach-context'
import { Message, MessageContent, MessageResponse, PHONE_REPLY_TEXT_MD } from '@/components/ai-elements/message'
import { Checkpoint, CheckpointIcon, CheckpointTrigger } from '@/components/ai-elements/checkpoint'
import { TurnDiffCard, type TurnDiffFile } from './TurnDiffCard'
import { AssistantMessageActions, MessagePartRenderer } from './MessagePartRenderer'
import { UserMessageWithContext } from './UserContextBlocks'
import { SendToButton } from '../SendToButton'
import { SendToChatButton } from '../SendToChatButton'
import {
  extractExternalAgentTaskId,
  hasExternalAgentResult,
  isExternalAgentTool,
  isRepeatExternalAgentLine,
  type ExternalAgentResultMetadata,
} from './ExternalAgentRenderer'
import { getParentToolCallId, getToolCallId, isToolPart } from './toolParentUtils'
import { isCodeProgramTool, programToolCallIdOf } from './codeProgram'
import { isHtmlRenderResult } from './HtmlRenderFrame'
import type { ToolPartLike } from './toolName'
import { normalizeToolState } from './toolState'
import { textPartQuestion } from './textPartQuestion'
import type { SendToModel } from '../SendToButton'
import { segmentMessageParts, type Segment } from './compact-tool/segmentParts'
import { ToolCallGroup } from './compact-tool/ToolCallGroup'
import { ReplyImageGallery } from './ReplyImageGallery'
import { ConversationImages, MessageImages } from './ConversationImages'
import { uniqueToolImages, type ToolImage } from './ReadImages'
import {
  collectSteerAttachments,
  findLatestTurnMessageId,
  groupArchivedSteers,
  isSteerUserMessage,
  steerPreview,
} from './steer-message'
import { SteerAttachmentsContext } from './InjectedSteerMessage'
import { ExternalAgentResultList } from './ExternalAgentResultNotice'
import { parseExternalAgentResults, type ExternalAgentResult } from './external-agent-result'
import { foldMonitorEventRuns } from './background-notice'
import { automatedTrigger, backgroundRunFolds, type AutomatedTrigger } from './automated-turn'
import { BackgroundRunFold } from './BackgroundRunFold'
import type { RewindMode } from '../hooks/useRewindController'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { useChatDisplayStore } from '@/stores/chat-display-store'
import { PART_SPACING } from './part-spacing'
import { TurnWorkFold } from './TurnWorkFold'
import { turnDurationMs } from './turn-duration'
import { ApprovalOptionsProvider, approvalOptionsOf } from './approval-options'
import { isSupersededPart } from '@shared/superseded-part'

type MessagePart = UIMessage['parts'][number]
type AttachmentPart = Extract<MessagePart, { type: 'file' | 'source-document' }>
type TextPart = Extract<MessagePart, { type: 'text' }>

const isAttachmentPart = (part: MessagePart): part is AttachmentPart =>
  part.type === 'file' || part.type === 'source-document'

const isTextPart = (part: MessagePart): part is TextPart => part.type === 'text' && !isSupersededPart(part)

const getMessageText = (message: UIMessage) =>
  (message.parts ?? [])
    .filter(isTextPart)
    .map((part) => part.text)
    .join('')

/** The reply as it reads on screen: a question's plain-text rendering stays out of it. */
const getFilteredMessageText = (message: UIMessage) => {
  const parts = message.parts ?? []
  return parts
    .map((part, index) => {
      if (!isTextPart(part)) return ''
      const question = textPartQuestion(parts, index)
      return question?.hidden ? '' : (question?.text ?? part.text)
    })
    .join('')
    .trim()
}

const hasAssistantActionCandidate = (message: UIMessage) =>
  message.role === 'assistant' && (message.parts ?? []).some((part) => isTextPart(part) && part.text.trim().length > 0)

// Both remain useful after the parent has finished its work.
const staysOutsideWorkFold = (part: ToolPartLike) => isHtmlRenderResult(part) || hasExternalAgentResult(part)

const hasExternalAgentToolPart = (message: UIMessage) =>
  (message.parts ?? []).some((part) => {
    if (part.type !== 'dynamic-tool' && !(part.type as string).startsWith('tool-')) {
      return false
    }
    return isExternalAgentTool(part as { toolName?: string; name?: string })
  })

/**
 * Browser-level windowing for messages scrolled far out of view.
 *
 * A long transcript is expensive because of DOM *size*, not React work: work
 * groups already collapse (Radix unmounts closed content) and every message is
 * memoized, so streaming only re-renders the tail. What still costs is layout
 * and paint over thousands of nodes of markdown and diff cards.
 *
 * `content-visibility: auto` lets the engine skip that work entirely for
 * subtrees outside the viewport, with none of the tradeoffs of a virtualized
 * list — find-in-page, anchor links, Cmd+F and the stick-to-bottom scroller all
 * keep working because the elements stay in the DOM. `contain-intrinsic-size:
 * auto <fallback>` makes the browser remember each message's real measured
 * height once rendered, so the scrollbar stops drifting after the first pass;
 * the fallback only applies to messages never yet displayed.
 *
 * Live rows carry `contain-intrinsic-size` too (it does nothing without
 * containment), so the browser is already remembering their height when a new
 * message pushes one out of the live tail. Without it, the row that crossed the
 * line had no remembered size and snapped to the 240px fallback: every send
 * resized a row above the viewport and the list jumped for a frame before the
 * reading anchor caught up.
 */
const LIVE_ROW_STYLE: CSSProperties = {
  containIntrinsicSize: 'auto 240px',
}
const OFFSCREEN_DEFER_STYLE: CSSProperties = {
  ...LIVE_ROW_STYLE,
  contentVisibility: 'auto',
}

/**
 * Messages this close to the end are never deferred. The streaming tail resizes
 * every token and the reader is usually parked there, so skipping layout for it
 * would buy nothing and risks scroll jitter exactly where it is most visible.
 */
const LIVE_TAIL_SIZE = 8

/**
 * Older history arrives through useChat's `setMessages`, whose store update React
 * renders synchronously: mounting a page of messages (markdown, code, tool cards)
 * in that one render blocked scrolling for hundreds of milliseconds. Those
 * messages mount as a placeholder instead and are revealed one per idle slot, in
 * a transition, newest first — the one nearest the viewport. The conversation's
 * reading anchor keeps the view still as each placeholder grows into its message.
 */
const PENDING_MOUNT_STYLE: CSSProperties = { minHeight: 240 }

const revealQueue: Array<() => void> = []
let revealScheduled = false

const whenIdle = (callback: () => void) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(callback, { timeout: 200 })
  else setTimeout(callback, 16)
}

const enqueueReveal = (reveal: () => void) => {
  revealQueue.push(reveal)
  if (revealScheduled) return
  revealScheduled = true
  const run = () => {
    // LIFO: a page mounts in document order, so the last one queued sits closest
    // to the messages already on screen.
    revealQueue.pop()?.()
    if (revealQueue.length > 0) whenIdle(run)
    else revealScheduled = false
  }
  whenIdle(run)
}

interface MessagesListProps {
  messages: UIMessage[]
  status: string
  onPermissionDecide: PermissionDecide
  onSendTo: (modelId: string, providerId: string, text: string) => void
  onSendToTab: (chatId: string, text: string) => void
  currentChatId: string
  availableModels: SendToModel[]
  onSendToOpen?: () => void
  onRewindToCheckpoint?: (userMessageId: string, mode: RewindMode) => void
  rewindedCheckpoint?: { messageId: string; backupSnapshotId: string } | null
  onUndoRewind?: () => void
  /**
   * Set of user-message ids that have a rewind checkpoint. When provided, the
   * Rewind affordance is shown only for messages in the set (turns that changed
   * no files have no checkpoint). When undefined (not yet loaded), the
   * affordance falls back to showing.
   */
  /** Per-turn file diffs (keyed by the round's user message); one card per turn. */
  turnDiffs?: { turns: Array<{ messageUid: string; snapshotId: string; files: TurnDiffFile[] }> } | null
  /** Open the Review tab focused on the given turn (the round's user-message id). */
  onReviewTurn?: (messageUid: string) => void
  externalAgentNotificationsByTaskId?: ReadonlyMap<string, ExternalAgentResultMetadata>
  /** Send the user's answer to a question the agent asked. */
  onAnswerQuestion?: (questionKey: string, text: string) => void
  questionAnswers?: Readonly<Record<string, string>>
  /** Files of the follow-ups this surface sent this turn, by steer message id (before their rows load). */
  liveSteerAttachments?: ReadonlyMap<string, readonly FileUIPart[]>
}

interface MessageItemProps {
  message: DisplayMessage
  scrollAnchor: boolean
  archivedSteers?: readonly UIMessage[]
  isStreamingMessage: boolean
  isLastAssistantInRound: boolean
  /**
   * The round was started by a notice nobody typed (a background task settling, a
   * workflow result…): the reply hangs off that notice on a rail and has no
   * copy / share row — it is the agent reacting, not an answer to hand on.
   */
  isAutomatedTurn: boolean
  /** Draw the rail: the notice that started the round shows as a line to hang it from. */
  automatedRail: boolean
  /**
   * What the rail does below an automated reply: `notice` when the next row is the
   * notice that starts another automated round, `reply` when the round goes on,
   * unset when the run ends here.
   */
  railContinues?: 'notice' | 'reply'
  /** Let the browser skip layout/paint while this message is out of view. */
  deferOffscreen: boolean
  /**
   * Lay the row out in full before it may skip painting off screen, so its
   * remembered height is its real one rather than the 240px fallback.
   */
  measureBeforeDefer: boolean
  /** Loaded with older history: mount as a placeholder, render the message when idle. */
  deferMount: boolean
  precedingUserMessageId?: string
  isRewindedCheckpoint: boolean
  /**
   * This is the newest turn that changed files, so its diff card can offer
   * Undo: rewinding to its start reverts this turn and nothing else.
   */
  isLatestChangedTurn: boolean
  /** Running calls with a Move to background button; only the streaming reply has any. */
  detachableIds: ReadonlySet<string>
  /** A user message whose checkpoint can be rewound to (its turn changed files). */
  canRewindHere: boolean
  /** This turn's changed files; rendered as a card at the end of the round. */
  turnDiffFiles?: TurnDiffFile[]
  onReviewTurn?: (messageUid: string) => void
  externalAgentNotificationsByTaskId?: ReadonlyMap<string, ExternalAgentResultMetadata>
  onPermissionDecide: PermissionDecide
  onCopy: (text: string) => void
  onSendTo: (modelId: string, providerId: string, text: string) => void
  onSendToTab: (chatId: string, text: string) => void
  currentChatId: string
  availableModels: SendToModel[]
  onSendToOpen?: () => void
  onRewindToCheckpoint?: (userMessageId: string, mode: RewindMode) => void
  onUndoRewind?: () => void
  onAnswerQuestion?: (questionKey: string, text: string) => void
  questionAnswers?: Readonly<Record<string, string>>
  /** What the user said after this message; unset while it is the newest one. */
  questionAnswer?: string
}

function ArchivedSteers({ messages }: { messages: readonly UIMessage[] }) {
  const intl = useIntl()
  if (messages.length === 0) return null
  const label = intl.formatMessage({ id: 'editor.selectedText.quoteChip', defaultMessage: 'Quote' })
  // An agent's result delivered mid-turn is stored as a steer too, but nobody wrote it.
  const results: ExternalAgentResult[] = []
  const texts: string[] = []
  for (const message of messages) {
    const text = getMessageText(message)
    const parsed = parseExternalAgentResults(text)
    if (parsed) results.push(...parsed)
    else texts.push(steerPreview(text, label))
  }
  const resultList = results.length > 0 ? <ExternalAgentResultList results={results} /> : null
  if (texts.length === 0) return resultList

  return (
    <>
      {resultList}
      <div
        data-testid="archived-steers"
        className="mt-0.5 ml-auto flex w-fit min-w-0 max-w-[90%] items-center gap-1.5 rounded-md bg-tint/5 px-2 py-1 text-xs text-foreground/80"
      >
        <CornerDownRight aria-hidden="true" className="size-3 shrink-0 text-tint/80" />
        <span className="shrink-0 font-medium text-muted-foreground">
          <FormattedMessage
            id="editor.steer.archived"
            defaultMessage="{count, plural, one {Follow-up} other {{count} follow-ups}}"
            values={{ count: texts.length }}
          />
        </span>
        <span aria-hidden="true" className="shrink-0 text-muted-foreground/70">
          ·
        </span>
        <span data-testid="archived-steer" title={texts.join('\n')} className="min-w-0 truncate text-foreground/80">
          {texts.join(' · ')}
        </span>
      </div>
    </>
  )
}

const NO_TOOL_IMAGES: ToolImage[] = []
const NO_DETACHABLE: ReadonlySet<string> = new Set()
const NO_IDS: ReadonlySet<string> = new Set()

const MessageItem = memo(function MessageItem({
  message,
  scrollAnchor,
  archivedSteers = [],
  isStreamingMessage,
  isLastAssistantInRound,
  isAutomatedTurn,
  automatedRail,
  railContinues,
  deferOffscreen,
  measureBeforeDefer,
  deferMount,
  precedingUserMessageId,
  isRewindedCheckpoint,
  isLatestChangedTurn,
  detachableIds,
  canRewindHere,
  turnDiffFiles,
  onReviewTurn,
  externalAgentNotificationsByTaskId,
  onPermissionDecide,
  onCopy,
  onSendTo,
  onSendToTab,
  currentChatId,
  availableModels,
  onSendToOpen,
  onRewindToCheckpoint,
  onUndoRewind,
  onAnswerQuestion,
  questionAnswers,
  questionAnswer,
}: MessageItemProps) {
  const intl = useIntl()
  const node = useChatNodeId()
  const appChatId = useEditorStore((s) => s.tabs.find((t) => t.id === currentChatId)?.chatId)
  const catalog = useLocalAppCatalog(node, message.parts.some(isToolPart))
  const conciseMode = useChatDisplayStore((s) => s.conciseMode)
  // Pictures the turn's tool calls read or produced, gathered under the reply
  // (a folded turn hides the steps they came from).
  const showReplyImages = message.role === 'assistant' && !isStreamingMessage && isLastAssistantInRound
  const replyToolImages = useMemo(
    () => (showReplyImages ? uniqueToolImages(message.parts.filter(isToolPart) as ToolPartLike[]) : NO_TOOL_IMAGES),
    [showReplyImages, message.parts],
  )
  const [mounted, setMounted] = useState(!deferMount)
  // Phone: the row starts without `content-visibility`, so the engine lays it
  // out and remembers its real height (`contain-intrinsic-size: auto`). A frame
  // after that it may skip painting off screen at that height. Skipping straight
  // away sized every row never shown at the 240px fallback, and each one snapped
  // to its real height as a fling reached it. A row whose Markdown renderer is
  // still loading is not at its real height yet, so it waits for that first.
  // Set on the element, not through state: a page lands as many rows at once,
  // and re-rendering each of them only to change one style would cost a frame.
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = rowRef.current
    if (!measureBeforeDefer || !row) return
    if (!deferOffscreen) {
      row.style.contentVisibility = ''
      return
    }
    let frame = 0
    const measure = () => {
      frame = requestAnimationFrame(() => {
        if (row.querySelector('[data-markdown-pending]')) {
          measure()
          return
        }
        // This frame lays the row out; the next one may skip it.
        frame = requestAnimationFrame(() => {
          row.style.contentVisibility = 'auto'
        })
      })
    }
    measure()
    return () => cancelAnimationFrame(frame)
  }, [measureBeforeDefer, deferOffscreen, mounted])
  useEffect(() => {
    if (mounted) return
    let cancelled = false
    enqueueReveal(() => {
      if (!cancelled) startTransition(() => setMounted(true))
    })
    return () => {
      cancelled = true
    }
  }, [mounted])

  const sortedParts: MessagePart[] = message.parts ?? []
  // Above the `!mounted` return: hooks may not be skipped on the render where a
  // deferred message mounts.
  const approvalOptions = useMemo(() => approvalOptionsOf(message.parts ?? []), [message.parts])

  if (!mounted) {
    // Keeps the ids the turn rail and the selection toolbar look for.
    return (
      <ConversationItem
        messageId={message.id}
        scrollAnchor={scrollAnchor}
        data-message-item-role={message.role}
        data-message-id={message.id}
        style={PENDING_MOUNT_STYLE}
      />
    )
  }

  const attachmentParts = sortedParts.filter(isAttachmentPart)
  const firstAttachmentIndex = sortedParts.findIndex(isAttachmentPart)
  const textPartIndices = sortedParts.reduce<number[]>((indices, part, partIndex) => {
    if (isTextPart(part) && part.text.trim().length > 0) {
      indices.push(partIndex)
    }
    return indices
  }, [])
  const lastTextPartIndex = textPartIndices[textPartIndices.length - 1]
  const lastTextPart = sortedParts[lastTextPartIndex] as TextPart | undefined

  const apps = new Map<number, NonNullable<ReturnType<typeof matchApp>>>()
  const standalone = new Set(detachableIds)
  sortedParts.forEach((part, i) => {
    if (!catalog || !isToolPart(part)) return
    const app = matchApp(part as ToolPartLike, catalog, { live: isStreamingMessage })
    // Apps that prefer fullscreen open in the right-side panel (useThreadAppResults), not here.
    if (app && !panelEntry(catalog, app)) {
      apps.set(i, app)
      const id = getToolCallId(part)
      if (id) standalone.add(id)
    }
  })
  const childPartsMap = new Map<string, number[]>()
  const childIndices = new Set<number>()

  // Code Mode programs in this message: the calls they made render inside their card.
  const programIds = new Set(
    sortedParts
      .filter((part) => isToolPart(part) && isCodeProgramTool(part as ToolPartLike))
      .map((part) => getToolCallId(part))
      .filter((id): id is string => id !== null),
  )

  for (let index = 0; index < sortedParts.length; index += 1) {
    const part = sortedParts[index]
    if (message.botBubble || !isToolPart(part) || apps.has(index)) continue

    // A program's call stays top-level unless its program is here to hold it.
    // A published page stays top-level regardless: it is what the reader came
    // for, so it shows on its own while the program folds with the other work.
    const programId = programToolCallIdOf(part)
    const heldByProgram = programId !== null && programIds.has(programId) && !staysOutsideWorkFold(part as ToolPartLike)
    const parentId = getParentToolCallId(part) ?? (heldByProgram ? programId : null)
    if (!parentId) continue

    const existing = childPartsMap.get(parentId)
    if (existing) {
      existing.push(index)
    } else {
      childPartsMap.set(parentId, [index])
    }
    childIndices.add(index)
  }

  const activeStreamingPartIndex = isStreamingMessage
    ? sortedParts.reduce((lastIndex, part, partIndex) => {
        if (childIndices.has(partIndex) || part.type === 'step-start' || isSupersededPart(part)) {
          return lastIndex
        }
        return partIndex
      }, -1)
    : -1

  // The checkpoint is taken just before a user message is sent, so rewinding
  // to it is offered on the message itself.
  const rewindToHere =
    canRewindHere && onRewindToCheckpoint ? () => onRewindToCheckpoint(message.id, 'rewind') : undefined

  // Per-turn footer (diff card / rewound indicator). Rendered by the part
  // renderer at the last text part — above the message's action row.
  const turnFooter =
    isLastAssistantInRound && precedingUserMessageId && onRewindToCheckpoint ? (
      isRewindedCheckpoint ? (
        <Checkpoint className="mt-1">
          <CheckpointIcon />
          <span>
            <FormattedMessage id="editor.rewind.rewound" defaultMessage="Rewound" />
          </span>
          <CheckpointTrigger
            tooltip={intl.formatMessage({ id: 'editor.rewind.undoTooltip', defaultMessage: 'Undo rewind' })}
            onClick={onUndoRewind}
          >
            <FormattedMessage id="editor.rewind.undo" defaultMessage="Undo" />
          </CheckpointTrigger>
        </Checkpoint>
      ) : turnDiffFiles != null && changedOwnFiles({ files: turnDiffFiles }) ? (
        <TurnDiffCard
          files={turnDiffFiles}
          onUndo={isLatestChangedTurn ? () => onRewindToCheckpoint(precedingUserMessageId, 'undo') : undefined}
          onReview={onReviewTurn ? () => onReviewTurn(precedingUserMessageId) : undefined}
          // mb-3 separates the turn's diff card from the next turn's user message
          // (the list container only puts gap-1 between messages, which is too
          // tight against this heavier bordered card).
          className="mt-2 mb-3"
        />
      ) : null
    ) : null

  const renderPart = (partIndex: number) => {
    const part = sortedParts[partIndex]
    // Several sends to one child in this reply: the first line stands for all of them.
    if (isRepeatExternalAgentLine(sortedParts, partIndex)) return null
    const app = apps.get(partIndex)
    const toolCallId = isToolPart(part) ? getToolCallId(part) : null
    const childPartIndices = toolCallId ? childPartsMap.get(toolCallId) : undefined
    const childToolParts = childPartIndices ? childPartIndices.map((index) => sortedParts[index]) : undefined

    return (
      <div
        key={`${message.id}-${partIndex}`}
        data-prose={(part.type === 'text' && message.role === 'assistant' && !message.botBubble) || undefined}
      >
        <MessagePartRenderer
          message={message}
          part={part}
          partIndex={partIndex}
          isStreamingMessage={isStreamingMessage}
          onPermissionDecide={onPermissionDecide}
          onCopy={onCopy}
          onSendTo={onSendTo}
          availableModels={availableModels}
          onSendToOpen={onSendToOpen}
          getMessageText={getMessageText}
          firstAttachmentIndex={firstAttachmentIndex}
          attachmentParts={attachmentParts}
          lastTextPartIndex={lastTextPartIndex}
          SendToButton={SendToButton}
          childParts={childToolParts}
          externalAgentNotificationsByTaskId={externalAgentNotificationsByTaskId}
          onRewindToHere={rewindToHere}
          onAnswerQuestion={onAnswerQuestion}
          questionAnswers={questionAnswers}
          questionAnswer={questionAnswer}
        />
        {app && (
          <InlineApp
            chatId={appChatId}
            key={JSON.stringify([app.id, app.uri, toolCallId])}
            part={part as ToolPartLike}
            {...app}
          />
        )}
      </div>
    )
  }

  return (
    <ReplyBrowserUrls.Provider value={message.browserUrls ?? shownBrowserUrls(sortedParts)}>
      <ApprovalOptionsProvider value={approvalOptions}>
        <MessageImages messageId={message.id}>
          <ConversationItem
            messageId={message.id}
            scrollAnchor={scrollAnchor}
            data-message-item-role={message.role}
            // Anchor for the left-hand turn rail (ChatNavigator), which locates each
            // prompt by id to compute its scroll offset.
            data-message-id={message.id}
            data-automated-turn={isAutomatedTurn || undefined}
            // An automated turn's reply hangs off the notice above it on a rail: one 1px
            // line under the notices' 16px icons (their centre, 8px in), the reply starting
            // where a notice's title does. Back-to-back automated rounds read as one
            // timeline — notice icons are its nodes, the line runs on between them.
            // The line is drawn inside the row and the row takes in the list's 4px gap
            // (-mt-1 pt-1 / -mb-1 pb-*) instead of the line reaching out over it: older
            // rows carry content-visibility, whose paint containment clips overflow.
            className={cn(
              PART_SPACING,
              message.voiceLine && 'py-2',
              automatedRail &&
                'relative -mt-1 pt-1 pl-6 before:absolute before:inset-y-0 before:left-[7.5px] before:w-px before:bg-border/50 dark:before:bg-border/35',
              railContinues === 'notice' && '-mb-1 pb-3',
              railContinues === 'reply' && '-mb-1 pb-1',
            )}
            ref={rowRef}
            style={deferOffscreen && !measureBeforeDefer ? OFFSCREEN_DEFER_STYLE : LIVE_ROW_STYLE}
          >
            {message.voiceReview && (
              <div className="text-right text-xs text-amber-600 dark:text-amber-400">
                {message.voiceReview === 'uncertain' ? (
                  <FormattedMessage
                    id="voice.unknown"
                    defaultMessage="Delivery uncertain. Check Chat before retrying."
                  />
                ) : (
                  <FormattedMessage id="voice.unsent" defaultMessage="Not sent" />
                )}
              </div>
            )}
            {sortedParts.length > 0 ? (
              (() => {
                const segments = segmentMessageParts(sortedParts, childIndices, activeStreamingPartIndex, standalone)
                const renderSegment = (segment: Segment, segIdx: number) => {
                  if (segment.type === 'tool-group') {
                    return (
                      <div key={`${message.id}-group-${segIdx}`}>
                        <ToolCallGroup
                          parts={segment.partIndices.map((i) => sortedParts[i])}
                          partIndices={segment.partIndices}
                          messageId={message.id}
                          onPermissionDecide={onPermissionDecide}
                          renderProgram={renderPart}
                          hasPendingApproval={segment.partIndices.some((index) => {
                            const id = getToolCallId(sortedParts[index])
                            return (
                              id != null &&
                              childPartsMap
                                .get(id)
                                ?.some(
                                  (childIndex) =>
                                    normalizeToolState(
                                      (sortedParts[childIndex] as ToolPartLike & { state?: string }).state,
                                    ) === 'approval-requested',
                                )
                            )
                          })}
                        />
                      </div>
                    )
                  }

                  return renderPart(segment.partIndex)
                }

                // Concise mode: a finished reply shows its final text; the work before it
                // folds behind "Worked for …". Not while the turn waits on an approval —
                // that question has to stay in view — and a published page stays out of
                // the fold, as it does out of a work group.
                const segmentStart = (segment: Segment) =>
                  segment.type === 'tool-group' ? segment.partIndices[0] : segment.partIndex
                const awaitsApproval = (index: number) =>
                  isToolPart(sortedParts[index]) &&
                  normalizeToolState((sortedParts[index] as ToolPartLike & { state?: string }).state) ===
                    'approval-requested'
                const segmentAwaitsApproval = (segment: Segment) =>
                  (segment.type === 'tool-group' ? segment.partIndices : [segment.partIndex]).some((index) => {
                    const id = isToolPart(sortedParts[index]) ? getToolCallId(sortedParts[index]) : null
                    return awaitsApproval(index) || (id != null && (childPartsMap.get(id) ?? []).some(awaitsApproval))
                  })
                const foldEnd =
                  conciseMode &&
                  !message.botBubble &&
                  message.role === 'assistant' &&
                  !isStreamingMessage &&
                  lastTextPartIndex != null
                    ? lastTextPartIndex
                    : -1
                const before = segments.filter((segment) => segmentStart(segment) < foldEnd)
                const pinned = (segment: Segment) =>
                  segment.type === 'single' &&
                  isToolPart(sortedParts[segment.partIndex]) &&
                  (apps.has(segment.partIndex) || staysOutsideWorkFold(sortedParts[segment.partIndex] as ToolPartLike))
                const folded = before.filter((segment) => !pinned(segment))
                if (folded.length === 0 || before.some(segmentAwaitsApproval)) {
                  return segments.map(renderSegment)
                }
                return (
                  <>
                    <TurnWorkFold durationMs={turnDurationMs(message)}>
                      {folded.map((segment) => renderSegment(segment, segments.indexOf(segment)))}
                    </TurnWorkFold>
                    {segments
                      .filter((segment) => segmentStart(segment) >= foldEnd || pinned(segment))
                      .map((segment) => renderSegment(segment, segments.indexOf(segment)))}
                  </>
                )
              })()
            ) : (
              <Message from={message.role}>
                <MessageContent>
                  {message.role === 'user' ? (
                    <UserMessageWithContext text={getMessageText(message)} steer={isSteerUserMessage(message)} />
                  ) : (
                    <MessageResponse
                      className={PHONE_REPLY_TEXT_MD}
                      mode="streaming"
                      isAnimating={isStreamingMessage}
                      parseIncompleteMarkdown={isStreamingMessage}
                    >
                      {getMessageText(message)}
                    </MessageResponse>
                  )}
                </MessageContent>
              </Message>
            )}
            {!message.botBubble &&
              message.role === 'assistant' &&
              !!message.metadata &&
              typeof message.metadata === 'object' &&
              'projectThreadLinks' in message.metadata && (
                <ReportDeliveries links={message.metadata.projectThreadLinks} />
              )}
            {/* The assistant action row and the turn footer (diff card / rewound
          indicator) live here — after every part — so they always sit at the
          bottom of the turn, even when it ends on a tool call rather than a text
          block. Spoken lines, automated replies and streaming messages omit
          the action row. The turn footer is turn-level, so it stays
          gated on isLastAssistantInRound. Order: action row hugs the response
          text, then the turn footer sits below it. */}
            {showReplyImages && (
              <ReplyImageGallery text={lastTextPart?.text ?? getMessageText(message)} toolImages={replyToolImages} />
            )}
            {message.role === 'assistant' &&
              !message.botBubble &&
              !isStreamingMessage &&
              !isAutomatedTurn &&
              !message.voiceLine && (
                <AssistantMessageActions
                  text={getFilteredMessageText(message)}
                  onCopy={onCopy}
                  onSendToTab={onSendToTab}
                  currentChatId={currentChatId}
                  SendToChatButton={SendToChatButton}
                />
              )}
            <ArchivedSteers messages={archivedSteers} />
            {turnFooter}
          </ConversationItem>
        </MessageImages>
      </ApprovalOptionsProvider>
    </ReplyBrowserUrls.Provider>
  )
})

export const MessagesList = memo(function MessagesList({
  messages: messagesProp,
  status,
  onPermissionDecide,
  onSendTo,
  onSendToTab,
  currentChatId,
  availableModels,
  onSendToOpen,
  onRewindToCheckpoint,
  rewindedCheckpoint,
  onUndoRewind,
  turnDiffs,
  onReviewTurn,
  externalAgentNotificationsByTaskId,
  onAnswerQuestion,
  questionAnswers,
  liveSteerAttachments,
}: MessagesListProps) {
  const detachableIds = useContext(ToolDetachContext)
  // Guard against duplicate message ids in the source array (a history + live
  // merge can produce them). Dedupe by id — keeping each id's first position
  // with its latest content — so React doesn't warn or drop/duplicate rows.
  // Also log when it catches dups, to pinpoint the upstream source.
  const dedupedMessages = useMemo(() => {
    const map = new Map<string, UIMessage>()
    const dups: string[] = []
    for (const m of messagesProp) {
      if (map.has(m.id)) dups.push(m.id)
      map.set(m.id, m)
    }
    if (dups.length > 0) {
      console.warn(
        '[MessagesList] duplicate message ids (deduped at render):',
        dups.map((id) => ({ id, role: messagesProp.find((m) => m.id === id)?.role })),
        `total=${messagesProp.length}`,
      )
    }
    return Array.from(map.values())
  }, [messagesProp])

  const archivedPresentation = useMemo(() => groupArchivedSteers(dedupedMessages), [dedupedMessages])
  const steerAttachments = useMemo(
    () => collectSteerAttachments(dedupedMessages, liveSteerAttachments),
    [dedupedMessages, liveSteerAttachments],
  )
  // Rounds a turn's diff hangs off: their user message must stay its own row.
  const turnMessageIds = useMemo(() => new Set((turnDiffs?.turns ?? []).map((turn) => turn.messageUid)), [turnDiffs])
  const messages = useMemo(
    () => foldMonitorEventRuns(archivedPresentation.messages, turnMessageIds),
    [archivedPresentation.messages, turnMessageIds],
  )
  // Only the latest turn anchors: older rows may appear during history loading
  // or windowing, and must not be mistaken for a newly sent prompt.
  const scrollAnchorId = useMemo(() => findLatestTurnMessageId(messages), [messages])

  const externalAgentNotificationsByMessageId = useMemo(() => {
    const notifications = new Map<string, ReadonlyMap<string, ExternalAgentResultMetadata>>()

    if (!externalAgentNotificationsByTaskId || externalAgentNotificationsByTaskId.size === 0) {
      return notifications
    }

    for (const message of messages) {
      if (!hasExternalAgentToolPart(message)) continue

      const messageNotifications = new Map<string, ExternalAgentResultMetadata>()
      for (const part of message.parts ?? []) {
        if (part.type !== 'dynamic-tool' && !(part.type as string).startsWith('tool-')) continue
        const taskId = extractExternalAgentTaskId(part as { result?: unknown; output?: unknown })
        if (!taskId) continue

        const notificationInfo = externalAgentNotificationsByTaskId.get(taskId)
        if (notificationInfo) {
          messageNotifications.set(taskId, notificationInfo)
        }
      }

      if (messageNotifications.size > 0) {
        notifications.set(message.id, messageNotifications)
      }
    }

    return notifications
  }, [externalAgentNotificationsByTaskId, messages])

  const precedingUserMessageIds = useMemo(() => {
    const ids: Array<string | undefined> = new Array(messages.length)
    let lastUserMessageId: string | undefined

    for (let index = 0; index < messages.length; index += 1) {
      const message: DisplayMessage = messages[index]
      if (message.voiceLine === 'transcript') continue
      ids[index] = message.role === 'assistant' ? lastUserMessageId : undefined
      if (message.role === 'user') {
        lastUserMessageId = message.id
      }
    }

    return ids
  }, [messages])

  // Rounds a notice started rather than the user (see automatedTrigger).
  const automatedTriggers = useMemo(() => {
    const triggers = new Map<string, AutomatedTrigger>()
    for (const message of messages) {
      const trigger = automatedTrigger(message)
      if (trigger) triggers.set(message.id, trigger)
    }
    return triggers
  }, [messages])
  const conciseMode = useChatDisplayStore((s) => s.conciseMode)
  // WebKit lays a skipped row out only once it touches the viewport. Scrolling
  // up, that row is the first visible one, whose top the scroller holds still, so
  // swapping the 240px estimate for the real height shoved the text below it by
  // the difference (up to 600px in an iOS fling). On phones, lay out each page at
  // its actual height once; rows skip painting off screen only after that (see
  // MessageItem).
  const measurePage = useIsMobileShell()
  const foldsByStart = useMemo(() => {
    const folds = new Map<number, ReturnType<typeof backgroundRunFolds>[number]>()
    if (!conciseMode) return folds
    for (const fold of backgroundRunFolds(messages, (message) => automatedTriggers.get(message.id)))
      folds.set(fold.start, fold)
    return folds
  }, [conciseMode, messages, automatedTriggers])
  const triggerOfReplyAt = (index: number) => {
    const userId = precedingUserMessageIds[index]
    return messages[index]?.role === 'assistant' && userId != null ? automatedTriggers.get(userId) : undefined
  }
  const railContinuesAt = (index: number): 'notice' | 'reply' | undefined => {
    if (triggerOfReplyAt(index) !== 'notice') return undefined
    const next = messages[index + 1]
    if (!next) return undefined
    if (automatedTriggers.get(next.id) === 'notice') return 'notice'
    return triggerOfReplyAt(index + 1) === 'notice' ? 'reply' : undefined
  }

  const lastAssistantInRoundIds = useMemo(() => {
    const ids = new Set<string>()
    let latestAssistantInRoundFound = false

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message: DisplayMessage = messages[index]
      if (message.voiceLine === 'transcript') continue
      if (message.role === 'user') {
        latestAssistantInRoundFound = false
        continue
      }

      if (!hasAssistantActionCandidate(message)) continue
      if (latestAssistantInRoundFound) continue

      ids.add(message.id)
      latestAssistantInRoundFound = true
    }

    return ids
  }, [messages])

  // Map each round's user message id → that turn's changed files.
  const turnFilesByMessageId = useMemo(() => {
    const map = new Map<string, TurnDiffFile[]>()
    for (const turn of turnDiffs?.turns ?? []) {
      if (turn.files.length > 0) map.set(turn.messageUid, turn.files)
    }
    return map
  }, [turnDiffs])

  // The newest round (in message order) whose turn changed files.
  const latestChangedTurnId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      const files = message.role === 'user' ? turnFilesByMessageId.get(message.id) : undefined
      if (files && changedOwnFiles({ files })) return message.id
    }
    return undefined
  }, [messages, turnFilesByMessageId])

  const handleCopy = useCallback((text: string) => {
    void navigator.clipboard.writeText(text)
  }, [])

  const lastMessageIndex = messages.length - 1
  // A live transcript can grow below a still-streaming tool response.
  let agentIndex = lastMessageIndex
  while (agentIndex >= 0 && (messages[agentIndex] as DisplayMessage).voiceLine === 'transcript') agentIndex -= 1

  // Messages that now sit before the one this list last rendered first were just
  // loaded from older history: those mount deferred (see PENDING_MOUNT_STYLE). The
  // ids are kept rather than recomputed so the prop never flips back and
  // re-renders them once they have mounted.
  const firstId = messages[0]?.id
  const [history, setHistory] = useState({ firstId, deferredIds: NO_IDS })
  if (history.firstId !== firstId) {
    const loaded = messages.findIndex((message) => message.id === history.firstId)
    setHistory({
      firstId,
      deferredIds:
        loaded > 0
          ? new Set([...history.deferredIds, ...messages.slice(0, loaded).map((message) => message.id)])
          : history.deferredIds,
    })
  }

  // `inFold`: inside a BackgroundRunFold. Those rows mount at once and skip
  // `content-visibility`: the fold measures its content the moment it opens, and a row
  // still waiting to mount or not yet laid out counts as its 240px placeholder, so the
  // open animation ran to the estimate and snapped back.
  const renderItem = (message: DisplayMessage, index: number, inFold = false) => (
    <MessageItem
      key={message.id}
      message={message}
      scrollAnchor={message.id === scrollAnchorId}
      archivedSteers={archivedPresentation.steersByUserMessageId.get(message.id)}
      isStreamingMessage={!!message.voiceStreaming || (status === 'streaming' && index === agentIndex)}
      detachableIds={index === agentIndex ? detachableIds : NO_DETACHABLE}
      isLastAssistantInRound={lastAssistantInRoundIds.has(message.id)}
      isAutomatedTurn={triggerOfReplyAt(index) !== undefined}
      automatedRail={triggerOfReplyAt(index) === 'notice'}
      railContinues={railContinuesAt(index)}
      deferOffscreen={!inFold && index < lastMessageIndex - LIVE_TAIL_SIZE}
      measureBeforeDefer={measurePage}
      deferMount={!measurePage && !inFold && history.deferredIds.has(message.id)}
      precedingUserMessageId={precedingUserMessageIds[index]}
      isRewindedCheckpoint={rewindedCheckpoint?.messageId === precedingUserMessageIds[index]}
      canRewindHere={
        message.role === 'user' && turnFilesByMessageId.has(message.id) && rewindedCheckpoint?.messageId !== message.id
      }
      isLatestChangedTurn={
        precedingUserMessageIds[index] != null && precedingUserMessageIds[index] === latestChangedTurnId
      }
      turnDiffFiles={
        precedingUserMessageIds[index] != null ? turnFilesByMessageId.get(precedingUserMessageIds[index]!) : undefined
      }
      onReviewTurn={onReviewTurn}
      externalAgentNotificationsByTaskId={externalAgentNotificationsByMessageId.get(message.id)}
      onPermissionDecide={onPermissionDecide}
      onCopy={handleCopy}
      onSendTo={onSendTo}
      onSendToTab={onSendToTab}
      currentChatId={currentChatId}
      availableModels={availableModels}
      onSendToOpen={onSendToOpen}
      onRewindToCheckpoint={onRewindToCheckpoint}
      onUndoRewind={onUndoRewind}
      onAnswerQuestion={onAnswerQuestion}
      questionAnswers={questionAnswers}
      questionAnswer={
        index < lastMessageIndex && (messages[index + 1] as DisplayMessage).voiceLine !== 'transcript'
          ? messages[index + 1].role === 'user'
            ? getMessageText(messages[index + 1])
            : ''
          : undefined
      }
    />
  )

  // Concise mode: a run of rounds background events started back to back folds all
  // but its last round behind one line.
  const items: ReactNode[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const fold = conciseMode ? foldsByStart.get(index) : undefined
    if (!fold) {
      items.push(renderItem(messages[index], index))
      continue
    }
    const folded = messages.slice(fold.start, fold.end)
    const durations = folded.map(turnDurationMs).filter((ms): ms is number => ms != null)
    items.push(
      <BackgroundRunFold
        key={`background-run-${messages[fold.start].id}`}
        rounds={fold.rounds}
        durationMs={durations.length > 0 ? durations.reduce((sum, ms) => sum + ms, 0) : undefined}
      >
        {folded.map((message, offset) => renderItem(message, fold.start + offset, true))}
      </BackgroundRunFold>,
    )
    index = fold.end - 1
  }

  return (
    <SteerAttachmentsContext.Provider value={steerAttachments}>
      <ConversationImages
        messages={messages}
        steerAttachments={steerAttachments}
        galleryMessageIds={lastAssistantInRoundIds}
      >
        {items}
      </ConversationImages>
    </SteerAttachmentsContext.Provider>
  )
})

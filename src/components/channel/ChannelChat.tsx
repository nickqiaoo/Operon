import { usePageBack } from '@/hooks/useAndroidBackButton'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Users, ChevronDown, Hash, X } from 'lucide-react'
import { AgentAvatar } from '@/components/icons/AgentAvatar'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { botAvatarId } from '@shared/bot-avatars'
import { MentionPicker, detectMentionToken, useMentionMatches, useMentionState } from './MentionPicker'
import type { Agent, ChannelMember } from '@/types/channel'
import { useScopedChannelStore } from '@/stores/channel-store'
import { taskNumbersIn } from '@/lib/task-mentions'
import { useScopedTaskStore } from '@/stores/task-store'
import type { TaskListItem } from '@/types/task'
import { useChannel } from '@/hooks/useChannel'
import { usePageVisible } from '@/lib/page-visibility'
import {
  useAutoMarkRead,
  useChannelThreadMap,
  useChannelUnreadMap,
  useChannelWaitingSessions,
  useChannelWorkingAgents,
} from '@/lib/channel-queries'
import { SessionApprovals } from './SessionApprovals'
import { ChannelMessageItem } from './ChannelMessageItem'
import { ChannelWorkingIndicator, useWorkingAfterReply } from './ChannelWorkingIndicator'
import { ThreadPanel } from './ThreadPanel'
import { COMPOSER_TEXTAREA_CLASS, ComposerAttachButton, ComposerFrame, ComposerSendButton } from './ComposerFrame'
import { PendingImageStrip } from '@/components/task/task-attachments'
import { useChannelComposer } from './useChannelComposer'
import { useScrollActivity } from '@/hooks/useScrollActivity'
import { useScrollFade } from '@/components/ai-elements/use-scroll-fade'
import { ResizeHandle } from '@/components/app-shell/ResizeHandle'
import { PANEL_ANIMATION_DURATION } from '@/components/app-shell/constants'
import { cn } from '@/lib/utils'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { hasNativeComposer } from '@/lib/native-composer'
import { NativeChatComposer } from '@/components/mobile/NativeChatComposer'
import { MobileHeader, MobilePageHeader } from '@/components/mobile/MobileHeader'
import { TitlebarCrumb, TitlebarDetail, TitlebarTitle } from '@/components/app-shell/TitlebarCrumbs'
import { MemberManageDialog } from './MemberManageDialog'
import { EmptyState } from '@/components/ui/empty-state'
import { useResettableState } from '@/hooks/useResettableState'

interface ChannelChatProps {
  channelId: number
  /**
   * Phone only: the soft keyboard is up. The composer already lifts itself via
   * `--keyboard-height`; this only tells the transcript to re-pin to the newest
   * message, since it just lost the keyboard's worth of height.
   */
  mobileKeyboardOpen?: boolean
  /** Shown in a drawer over the board: a close button ends the header row. */
  onClose?: () => void
  /** Phone, full screen: a back button starts the header row, so it is the only row above the transcript. */
  onBack?: () => void
  floatingHeaderOffset?: string
  /** A task chip under a message was clicked. */
  onOpenTask?: (taskId: number) => void
  /** Scroll to this message (paging back for it if needed) and flash it, then report back. */
  focusMessageId?: number | null
  onFocusConsumed?: () => void
}

/** How many older pages a jump to a message will load looking for it. */
const FOCUS_MAX_PAGES = 10
const FOCUS_FLASH_MS = 2000

// Thread side-panel width (desktop only; on phones it's a full-screen overlay).
// Drag the left edge to resize; the choice persists across reloads.
const THREAD_PANEL_MIN_WIDTH = 320
const THREAD_PANEL_MAX_WIDTH = 760
const THREAD_PANEL_DEFAULT_WIDTH = 440
const NO_MEMBERS: ChannelMember[] = []
const THREAD_PANEL_WIDTH_KEY = 'operon.channelThreadWidth'
const clampThreadWidth = (v: number) => Math.max(THREAD_PANEL_MIN_WIDTH, Math.min(THREAD_PANEL_MAX_WIDTH, v))

export function ChannelChat({
  channelId,
  mobileKeyboardOpen = false,
  onClose,
  onBack,
  floatingHeaderOffset,
  onOpenTask,
  focusMessageId = null,
  onFocusConsumed,
}: ChannelChatProps) {
  const intl = useIntl()
  const [atBottom, setAtBottom, resetAtBottom] = useResettableState(true)
  const [newCount, setNewCount, resetNewCount] = useResettableState(0)
  const bottomRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const nativeCursor = useRef(0)
  const [mention, setMention] = useMentionState()
  // Scrollbar shows only while scrolling; see .transcript-scrollbar.
  useScrollActivity(scrollRef)

  // Phone: the composer floats over the transcript's bottom, which pads its
  // end by the composer's live height and scrolls on under its glass.
  const [membersOpen, setMembersOpen] = useState(false)
  const isMobile = useIsMobileShell()
  const nativeComposer = isMobile && hasNativeComposer()
  const composerRef = useRef<HTMLDivElement>(null)
  const [composerHeight, setComposerHeight] = useState(0)
  useLayoutEffect(() => {
    const el = composerRef.current
    if (!isMobile || !el) return
    const measure = () => setComposerHeight(el.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [isMobile])

  // Resizable thread panel width, restored from localStorage on first render.
  const threadWrapperRef = useRef<HTMLDivElement | null>(null)
  const [threadWidth, setThreadWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return THREAD_PANEL_DEFAULT_WIDTH
    const saved = Number(window.localStorage.getItem(THREAD_PANEL_WIDTH_KEY))
    return Number.isFinite(saved) && saved > 0 ? clampThreadWidth(saved) : THREAD_PANEL_DEFAULT_WIDTH
  })
  useEffect(() => {
    window.localStorage.setItem(THREAD_PANEL_WIDTH_KEY, String(threadWidth))
  }, [threadWidth])

  const agents = useScopedChannelStore((s) => s.agents)
  const channels = useScopedChannelStore((s) => s.channels)
  const members = useScopedChannelStore((s) => s.members)
  const threadRootId = useScopedChannelStore((s) => s.threadRootId)
  const setThreadRootId = useScopedChannelStore((s) => s.setThreadRootId)
  const loadMembers = useScopedChannelStore((s) => s.loadMembers)
  const channel = channels.find((c) => c.id === channelId) ?? null
  const channelMembers = members[channelId] ?? NO_MEMBERS
  const memberAgents = useMemo(
    () =>
      channelMembers.map((m) => agents.find((a) => a.id === m.agentId)).filter((a): a is NonNullable<typeof a> => !!a),
    [channelMembers, agents],
  )

  const {
    messages,
    threadMessages,
    typingAgentIds,
    loading,
    loadingMore,
    hasMore,
    loadMore,
    sendMessage,
    sendThreadReply,
    retrySend,
    discardSend,
  } = useChannel({
    channelId,
  })
  const threads = useChannelThreadMap(channelId)
  // On screen, the channel and its open thread stay read; other threads keep their unread.
  const visible = usePageVisible()
  useAutoMarkRead(channelId, null, visible)
  useAutoMarkRead(channelId, threadRootId, visible && threadRootId != null)
  const threadUnread = useChannelUnreadMap().get(channelId)?.threads
  // Channel sessions blocked on an approval or a question; thread sessions' show in their thread.
  const { data: waitingSessions = [] } = useChannelWaitingSessions(channelId)
  // Members on a turn in the channel itself, minus those blocked on an approval
  // (their card above the composer says so) and those whose reply just landed.
  // Typing events count too.
  const sessionWorkingIds = useChannelWorkingAgents(channelId)
  const busyIds = useMemo(
    () => [...new Set([...sessionWorkingIds, ...typingAgentIds])],
    [sessionWorkingIds, typingAgentIds],
  )
  const workingIds = useWorkingAfterReply(busyIds, messages)
  const workingAgents = useMemo(() => {
    const waiting = new Set(waitingSessions.map((w) => w.agentId))
    return workingIds
      .filter((id) => !waiting.has(id))
      .map((id) => agents.find((a) => a.id === id))
      .filter((a): a is Agent => !!a)
  }, [workingIds, waitingSessions, agents])

  useEffect(() => {
    void loadMembers(channelId)
  }, [channelId, loadMembers])

  // Tasks shown under each message: the ones captured from it, then the ones its
  // text links as `#Task N` in this channel's project (an agent reporting a task it
  // created or updated). The store holds the board's tasks, which the page around
  // this keeps loaded for every project.
  const tasks = useScopedTaskStore((s) => s.tasks)
  const projectId = channel?.projectId ?? null
  const tasksByMessage = useMemo(() => {
    const map = new Map<number, TaskListItem[]>()
    const byNumber = new Map<number, TaskListItem>()
    for (const t of tasks) {
      if (t.archivedAt != null) continue
      if (t.projectId === projectId) byNumber.set(t.number, t)
      if (t.sourceChannelId !== channelId || t.sourceMessageId == null) continue
      const list = map.get(t.sourceMessageId) ?? []
      list.push(t)
      map.set(t.sourceMessageId, list)
    }
    if (byNumber.size === 0) return map
    for (const msg of messages) {
      if (msg.senderType === 'system') continue
      for (const number of taskNumbersIn(msg.content)) {
        const task = byNumber.get(number)
        if (!task) continue
        const list = map.get(msg.id) ?? []
        if (list.some((t) => t.id === task.id)) continue
        list.push(task)
        map.set(msg.id, list)
      }
    }
    return map
  }, [tasks, channelId, projectId, messages])

  // Auto-scroll: initial load goes to bottom; new tail messages only auto-scroll
  // when the user is near the bottom; prepended history must not be counted as
  // "new" or trigger an auto-scroll.
  const firstId = messages[0]?.id ?? null
  const [counted, setCounted] = useState<{ length: number; firstId: number | null }>({ length: 0, firstId: null })
  if (counted.length !== messages.length || counted.firstId !== firstId) {
    setCounted({ length: messages.length, firstId })
    const added = messages.length - counted.length
    const prepended = counted.firstId !== null && firstId !== null && firstId < counted.firstId
    if (counted.length === 0) {
      resetAtBottom(true)
      resetNewCount(0)
    } else if (added > 0 && !prepended) {
      resetNewCount(atBottom ? 0 : newCount + added)
    }
  }
  const prevLengthRef = useRef(0)
  const prevFirstIdRef = useRef<number | null>(null)
  const prevScrollHeightRef = useRef(0)
  useEffect(() => {
    const prev = prevLengthRef.current
    const cur = messages.length
    const prevFirstId = prevFirstIdRef.current
    const isFirstLoad = prev === 0 && cur > 0
    const diff = cur - prev
    const isPrepend = prev > 0 && diff > 0 && prevFirstId !== null && firstId !== null && firstId < prevFirstId

    if (isFirstLoad) {
      bottomRef.current?.scrollIntoView({ behavior: 'instant' })
    } else if (isPrepend) {
      // Older messages prepended — keep the same content under the viewport.
      const el = scrollRef.current
      if (el) {
        el.scrollTop += el.scrollHeight - prevScrollHeightRef.current
      }
    } else if (diff > 0 && atBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }

    // Snapshot at the end so the next run compares against this run's values.
    prevLengthRef.current = cur
    prevFirstIdRef.current = firstId
    if (scrollRef.current) {
      prevScrollHeightRef.current = scrollRef.current.scrollHeight
    }
  }, [messages, firstId, atBottom])

  // A growing composer shrinks the transcript from below (desktop: it's a flex
  // sibling; phone: it floats and pads the transcript's end). Shift scrollTop by
  // the same amount so the bottom edge stays put and messages get pushed up
  // instead of being covered.
  const viewportHeightRef = useRef(0)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    viewportHeightRef.current = el.clientHeight
    const observer = new ResizeObserver(() => {
      const prev = viewportHeightRef.current
      const cur = el.clientHeight
      viewportHeightRef.current = cur
      if (prev > 0 && cur !== prev) el.scrollTop += prev - cur
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const prevComposerHeightRef = useRef(composerHeight)
  useLayoutEffect(() => {
    const delta = composerHeight - prevComposerHeightRef.current
    prevComposerHeightRef.current = composerHeight
    const el = scrollRef.current
    if (el && delta !== 0 && isMobile) el.scrollTop += delta
  }, [composerHeight, isMobile])

  // Opening the keyboard shrinks the transcript by the keyboard's height, which
  // leaves a reader who was at the bottom looking at older messages. Re-pin —
  // but only on the keyboard toggle, hence the ref: `atBottom` in the deps would
  // fight the user every time they scrolled back down.
  const atBottomRef = useRef(atBottom)
  useEffect(() => {
    atBottomRef.current = atBottom
  }, [atBottom])
  useEffect(() => {
    if (!atBottomRef.current) return
    // Next frame: the layout has to settle at the new height first.
    const frame = requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'instant' }))
    return () => cancelAnimationFrame(frame)
  }, [mobileKeyboardOpen])

  // Jump to a message: once it's rendered, center and flash it; until then page
  // back for it. A reply inside a thread never shows up here, so give up after
  // a while rather than loading the whole history.
  const [flashId, setFlashId] = useState<number | null>(null)
  const focusPagesRef = useRef(0)
  useEffect(() => {
    focusPagesRef.current = 0
  }, [focusMessageId])
  useEffect(() => {
    if (focusMessageId == null || loading || loadingMore) return
    const el = scrollRef.current?.querySelector(`[data-message-id="${focusMessageId}"]`)
    if (el) {
      el.scrollIntoView({ block: 'center' })
      setFlashId(focusMessageId)
      onFocusConsumed?.()
    } else if (hasMore && focusPagesRef.current < FOCUS_MAX_PAGES) {
      focusPagesRef.current += 1
      void loadMore()
    } else {
      onFocusConsumed?.()
    }
  }, [focusMessageId, messages, loading, loadingMore, hasMore, loadMore, onFocusConsumed])
  useEffect(() => {
    if (flashId == null) return
    const timer = setTimeout(() => setFlashId(null), FOCUS_FLASH_MS)
    return () => clearTimeout(timer)
  }, [flashId])

  // Track whether scroll viewport is at the bottom, and load more at top
  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      const isNearBottom = distFromBottom < 80
      setAtBottom(isNearBottom)
      if (isNearBottom) setNewCount(0)

      // Load more when scrolled near the top
      if (el.scrollTop < 100 && hasMore && !loadingMore) {
        void loadMore()
      }
    },
    [setAtBottom, setNewCount, hasMore, loadingMore, loadMore],
  )

  const scrollToBottom = () => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    setAtBottom(true)
    setNewCount(0)
  }

  const { input, setInput, images, canSend, submit } = useChannelComposer(sendMessage)

  const handleSend = useCallback(
    (text?: string) => {
      if (submit(text)) {
        setMention((s) => ({ ...s, open: false }))
        if (isMobile) textareaRef.current?.blur()
      }
    },
    [isMobile, setMention, submit],
  )

  const mentionMatches = useMentionMatches(memberAgents, mention.query)

  const insertMention = useCallback(
    (agent: Agent) => {
      const el = textareaRef.current
      if (!el && !nativeComposer) return
      const value = el?.value ?? input
      const caret = el?.selectionStart ?? nativeCursor.current
      const detected = detectMentionToken(value, caret)
      const atIndex = detected?.atIndex ?? mention.atIndex
      if (atIndex < 0) return
      const before = value.slice(0, atIndex)
      const after = value.slice(caret)
      const insertion = `@${agent.name} `
      const next = before + insertion + after
      setInput(next)
      setMention({ open: false, query: '', atIndex: -1, selectedIndex: 0 })
      requestAnimationFrame(() => {
        const node = textareaRef.current
        if (!node) return
        const cursor = before.length + insertion.length
        node.focus()
        node.setSelectionRange(cursor, cursor)
      })
    },
    [mention.atIndex, setInput, setMention, input, nativeComposer],
  )

  const updateMentionFromCaret = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    const caret = el.selectionStart ?? el.value.length
    const detected = detectMentionToken(el.value, caret)
    if (!detected) {
      setMention((s) => (s.open ? { ...s, open: false } : s))
      return
    }
    setMention((s) => ({
      open: true,
      query: detected.query,
      atIndex: detected.atIndex,
      selectedIndex: s.open && s.atIndex === detected.atIndex ? s.selectedIndex : 0,
    }))
  }, [setMention])

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setInput(e.target.value)
      // Defer to next tick so selectionStart reflects post-change caret position.
      requestAnimationFrame(updateMentionFromCaret)
    },
    [setInput, updateMentionFromCaret],
  )

  // Fallback for WebViews without field-sizing.
  useEffect(() => {
    if (CSS.supports('field-sizing', 'content')) return
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [input])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (mention.open && mentionMatches.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setMention((s) => ({ ...s, selectedIndex: (s.selectedIndex + 1) % mentionMatches.length }))
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setMention((s) => ({
            ...s,
            selectedIndex: (s.selectedIndex - 1 + mentionMatches.length) % mentionMatches.length,
          }))
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          if (!e.nativeEvent.isComposing) {
            e.preventDefault()
            insertMention(mentionMatches[mention.selectedIndex] ?? mentionMatches[0])
            return
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          setMention((s) => ({ ...s, open: false }))
          return
        }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        void handleSend()
      }
    },
    [mention.open, mention.selectedIndex, mentionMatches, insertMention, setMention, handleSend],
  )

  const handleReply = useCallback((id: number) => setThreadRootId(id), [setThreadRootId])

  // The thread slides in and out instead of popping. Closing clears
  // `threadRootId` at once, so the panel keeps showing the thread it had
  // (`panelRootId`) until it has slid away, then unmounts it.
  const threadOpen = threadRootId != null
  const [panelRootId, setPanelRootId] = useState<number | null>(threadRootId)
  if (threadRootId != null && panelRootId !== threadRootId) setPanelRootId(threadRootId)
  useEffect(() => {
    if (threadRootId != null) return
    const timer = setTimeout(() => setPanelRootId(null), PANEL_ANIMATION_DURATION * 1000)
    return () => clearTimeout(timer)
  }, [threadRootId])
  const [resizingThread, setResizingThread] = useState(false)
  const [threadSettled, setThreadSettled] = useState(false)
  const threadComposerReady = nativeComposer && threadOpen && threadSettled
  useLayoutEffect(() => {
    if (!nativeComposer || !threadOpen) return
    // UIKit draws outside the sliding panel. Give it the settled anchor on its
    // first visible frame, including when reduced motion skips the transition.
    const transitions = threadWrapperRef.current?.getAnimations() ?? []
    setThreadSettled(transitions.length === 0)
    let current = true
    void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
      if (current) setThreadSettled(true)
    })
    return () => {
      current = false
    }
  }, [nativeComposer, threadOpen])

  const rootMessage = panelRootId ? (messages.find((m) => m.id === panelRootId) ?? null) : null

  // Fade the transcript's edges where it meets the header and the composer
  // (like the main chat) instead of cutting a row of text in half. Not on a
  // phone: there the transcript runs on under the floating glass composer.
  const transcriptContentRef = useRef<HTMLDivElement>(null)
  const fadeEdges = !isMobile && !loading && messages.length > 0
  useScrollFade(scrollRef, transcriptContentRef, fadeEdges)

  // Stick to the bottom while the transcript settles. The jump on first load
  // happens before its images have loaded (no reserved size) and, on a first
  // visit, before the threads under messages arrive — both grow the content
  // afterwards and left the reader stranded mid-history. It also keeps a new
  // message or "working" line in view. Growth doesn't fire a scroll event, so
  // `atBottom` still holds unless the reader scrolled away.
  const hasTranscript = !loading && messages.length > 0
  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = transcriptContentRef.current
    if (!hasTranscript || !el || !content) return
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [hasTranscript])

  // On a phone the thread is a full-screen overlay; the native iOS tab bar
  // would otherwise sit on top of it.
  const previewChannel = usePageBack(threadOpen, () => setThreadRootId(null))
  const showingThread = threadOpen && !previewChannel
  // The full-screen channel already hides the tabs. A second overlay slot
  // would also disable the thread's native Back button.
  useNativeShellOverlay(showingThread && !floatingHeaderOffset)
  const channelTitle = channel?.name ?? intl.formatMessage({ id: 'channel.untitled', defaultMessage: 'channel' })
  const membersLabel = intl.formatMessage({ id: 'channel.manageMembers', defaultMessage: 'Manage members' })
  const botCount = memberAgents.length
    ? intl.formatMessage(
        { id: 'channel.agentCount', defaultMessage: '{count, plural, one {# bot} other {# bots}}' },
        { count: memberAgents.length },
      )
    : undefined
  const phoneTitle = {
    title: '#' + channelTitle,
    subtitle: [botCount, channel?.description].filter(Boolean).join(' · ') || undefined,
  }
  const phoneActions = channel
    ? [
        {
          id: 'channel-members',
          label: membersLabel,
          symbol: 'AgentStack',
          icon: <Users />,
          onClick: () => setMembersOpen(true),
        },
      ]
    : []

  return (
    <div className="flex h-full min-h-0">
      {/* Main area */}
      <div className="relative flex-1 flex flex-col min-h-0 min-w-0">
        {floatingHeaderOffset && onBack ? (
          <MobileHeader
            navigation={
              showingThread
                ? {
                    title: intl.formatMessage({ id: 'channel.thread.title', defaultMessage: 'Thread' }),
                    subtitle: '#' + channelTitle,
                    onBack: () => setThreadRootId(null),
                  }
                : { ...phoneTitle, onBack }
            }
            actions={showingThread ? [] : phoneActions}
          />
        ) : isMobile && onBack ? (
          <MobilePageHeader {...phoneTitle} onBack={onBack} actions={phoneActions} />
        ) : (
          <TitlebarDetail>
            {onBack && (
              <TitlebarCrumb onClick={onBack}>
                <FormattedMessage id="sidebar.channels" defaultMessage="Channels" />
              </TitlebarCrumb>
            )}
            <Hash className="size-3.5 shrink-0 text-muted-foreground/70" />
            <TitlebarTitle className="-ml-0.5">{channelTitle}</TitlebarTitle>
            <span
              className="ml-1 min-w-0 flex-1 truncate text-xs text-muted-foreground"
              title={channel?.description ?? undefined}
            >
              {channel?.description}
            </span>
            <button
              type="button"
              onClick={() => setMembersOpen(true)}
              disabled={!channel}
              className="no-drag group/members flex h-7 shrink-0 items-center gap-2 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary-hover hover:text-foreground"
              title={membersLabel}
            >
              <MemberStack agents={memberAgents} />
              {memberAgents.length === 0 ? (
                <>
                  <Users className="w-3.5 h-3.5" />
                  <span className="font-medium">
                    <FormattedMessage id="channel.addAgents" defaultMessage="Add bots" />
                  </span>
                </>
              ) : (
                <span className="font-medium tabular-nums">{memberAgents.length}</span>
              )}
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="no-drag -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary-hover hover:text-foreground"
                title={intl.formatMessage({ id: 'common.close', defaultMessage: 'Close' })}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </TitlebarDetail>
        )}

        {/* Messages */}
        <div className="flex-1 min-h-0 relative overflow-hidden">
          <div
            ref={scrollRef}
            className={`h-full overflow-y-auto overflow-x-hidden transcript-scrollbar${fadeEdges ? ' scroll-fade-y [--scroll-fade-top-size:64px] [--scroll-fade-bottom-size:64px]' : ''}`}
            style={{ paddingTop: floatingHeaderOffset, scrollPaddingTop: floatingHeaderOffset }}
            onScroll={handleScroll}
          >
            {loading ? (
              <div className="flex items-center justify-center h-24 text-xs text-muted-foreground">
                <FormattedMessage id="common.loading" defaultMessage="Loading…" />
              </div>
            ) : messages.length === 0 ? (
              <EmptyState title={<FormattedMessage id="channel.empty.noMessages" defaultMessage="No messages yet" />} />
            ) : (
              <div
                ref={transcriptContentRef}
                className="mx-auto max-w-4xl px-2 pb-6 pt-2 md:px-4"
                style={isMobile ? { paddingBottom: `${composerHeight + 16}px` } : undefined}
              >
                {loadingMore && (
                  <div className="flex items-center justify-center h-10 text-xs text-muted-foreground">
                    <FormattedMessage id="channel.loadingOlder" defaultMessage="Loading older messages…" />
                  </div>
                )}
                {messages.map((msg, idx) => {
                  const prev = messages[idx - 1]
                  const grouped =
                    !!prev &&
                    prev.senderType === msg.senderType &&
                    prev.senderId === msg.senderId &&
                    prev.senderType !== 'system' &&
                    msg.createdAt - prev.createdAt < 5 * 60 * 1000
                  return (
                    <ChannelMessageItem
                      key={msg.id}
                      message={msg}
                      agents={agents}
                      grouped={grouped}
                      onReply={handleReply}
                      tasks={tasksByMessage.get(msg.id)}
                      onOpenTask={onOpenTask}
                      highlighted={flashId === msg.id}
                      thread={threads.get(msg.id)}
                      threadUnread={msg.id === threadRootId ? 0 : (threadUnread?.[msg.id] ?? 0)}
                      onRetrySend={retrySend}
                      onDiscardSend={discardSend}
                    />
                  )
                })}
                <ChannelWorkingIndicator agents={workingAgents} />
                <div ref={bottomRef} />
              </div>
            )}
          </div>

          {/* "N new messages" pill */}
          {!atBottom && newCount > 0 && (
            <button
              onClick={scrollToBottom}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-tint text-white text-xs font-medium px-3 py-1.5 rounded-full shadow-float hover:opacity-90 transition-opacity"
              style={isMobile ? { bottom: `${composerHeight + 12}px` } : undefined}
            >
              <ChevronDown className="w-3.5 h-3.5" />
              <FormattedMessage
                id="channel.newMessages"
                defaultMessage="{count, plural, one {# new message} other {# new messages}}"
                values={{ count: newCount }}
              />
            </button>
          )}

          {/* Scroll to bottom button when not at bottom (no new msgs) */}
          {!atBottom && newCount === 0 && (
            <button
              onClick={scrollToBottom}
              className="absolute bottom-3 right-4 flex items-center justify-center w-8 h-8 bg-popover/90 border border-border/40 rounded-full shadow-card text-muted-foreground hover:text-foreground transition-colors"
              style={isMobile ? { bottom: `${composerHeight + 12}px` } : undefined}
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Input */}
        {/* Same frame as the thread composer (ComposerFrame): the input's own border is the edge. */}
        {/* The extra bottom padding is the phone keyboard (0 everywhere
                else): the shell keeps its full height with the keyboard as an
                overlay, so the composer has to make room for it itself. The
                transcript above is `flex-1`, so it gives up exactly that much. */}
        <div
          ref={composerRef}
          // With the keyboard down the home indicator, with it up the keyboard:
          // it covers that strip, so the two never stack (0 on desktop).
          // No top padding on desktop: the transcript fades into the composer
          // there, and a padded strip read as a blank band between the two.
          className="shrink-0 px-3 pt-0 phone:pt-3 pb-[calc(0.75rem+max(env(safe-area-inset-bottom),var(--keyboard-height)))] phone:absolute phone:inset-x-0 phone:bottom-0 phone:z-20"
        >
          {waitingSessions.length > 0 && (
            <div className="mx-auto mb-2 max-w-4xl">
              <SessionApprovals waiting={waitingSessions} agents={agents} />
            </div>
          )}
          {images.items.length > 0 && (
            <div className="mx-auto mb-2 max-w-4xl">
              <PendingImageStrip uploads={images} />
            </div>
          )}
          {nativeComposer ? (
            <NativeChatComposer
              active={!showingThread && !membersOpen}
              value={input}
              onChange={(text, cursor) => {
                setInput(text)
                nativeCursor.current = cursor
                const token = detectMentionToken(text, cursor)
                setMention({
                  open: !!token,
                  query: token?.query ?? '',
                  atIndex: token?.atIndex ?? -1,
                  selectedIndex: 0,
                })
              }}
              onSubmit={(text) => void handleSend(text)}
              onFiles={images.addFiles}
              hasContext={images.items.length > 0}
              keepTextOnSend
              submitting={images.uploading}
              placeholder={intl.formatMessage({
                id: 'channel.inputPlaceholderShort',
                defaultMessage: 'Message this channel…',
              })}
              icons={
                mention.open
                  ? Object.fromEntries(
                      mentionMatches.map((agent) => [`bot:${botAvatarId(agent)}`, <BotAvatar bot={agent} />]),
                    )
                  : undefined
              }
              suggestions={
                mention.open
                  ? mentionMatches.map((agent) => ({
                      id: String(agent.id),
                      title: agent.name,
                      subtitle: `${agent.provider} · ${agent.model}`,
                      icon: `bot:${botAvatarId(agent)}`,
                    }))
                  : []
              }
              onAction={(action) => {
                const agent = mentionMatches.find((item) => `suggestion:${item.id}` === action)
                if (agent) insertMention(agent)
              }}
            />
          ) : (
            <ComposerFrame className="max-w-4xl mx-auto" floating={isMobile} {...images.inputProps}>
              {mention.open && (
                <MentionPicker
                  agents={mentionMatches}
                  query={mention.query}
                  selectedIndex={mention.selectedIndex}
                  onSelect={insertMention}
                  onHoverIndex={(idx) => setMention((s) => ({ ...s, selectedIndex: idx }))}
                />
              )}
              <ComposerAttachButton onFiles={images.addFiles} />
              <textarea
                ref={textareaRef}
                value={input}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onKeyUp={updateMentionFromCaret}
                onClick={updateMentionFromCaret}
                onBlur={() => setMention((s) => ({ ...s, open: false }))}
                placeholder={intl.formatMessage({
                  id: 'channel.inputPlaceholder',
                  defaultMessage: 'Message this channel… (type @ to mention)',
                })}
                rows={1}
                className={COMPOSER_TEXTAREA_CLASS}
              />
              <ComposerSendButton disabled={!canSend} onClick={() => void handleSend()} />
            </ComposerFrame>
          )}
        </div>
      </div>

      {/* Thread — side panel at md+, full-screen overlay on phones (a narrow
          screen can't fit the conversation and the thread side by side) */}
      {/* Always mounted so it can animate: at md+ its width runs 0 ↔ the
          panel width (the content keeps its full width, pinned right, so it
          doesn't reflow mid-slide); on a phone it slides in from the right
          like a pushed page. */}
      <div
        hidden={previewChannel}
        ref={threadWrapperRef}
        aria-hidden={!threadOpen}
        // The status-bar inset only belongs to the full-screen overlay. As a side
        // panel it sits under the page's titlebar like the channel column, which
        // already cleared the status bar; padding it again pushed the thread header
        // ~24px below the channel header on iPad (desktop's inset is 0, so it hid there).
        className={cn(
          'fixed inset-0 flex flex-col min-h-0 bg-background',
          floatingHeaderOffset ? 'z-10' : 'z-50 pt-[env(safe-area-inset-top)]',
          'md:relative md:inset-auto md:z-auto md:w-[var(--thread-w)] md:shrink-0 md:overflow-hidden md:bg-transparent md:pt-0 md:translate-x-0',
          'ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          !resizingThread && 'transition-transform md:transition-[width]',
          !threadOpen && 'pointer-events-none translate-x-full',
          panelRootId == null && 'invisible',
        )}
        style={
          {
            // With the phone keyboard up, it covers the home-indicator strip, so
            // the two insets don't stack — take whichever is taller.
            paddingBottom: 'max(env(safe-area-inset-bottom), var(--keyboard-height))',
            transitionDuration: `${PANEL_ANIMATION_DURATION * 1000}ms`,
            '--thread-w': threadOpen ? `${threadWidth}px` : '0px',
            '--thread-full-w': `${threadWidth}px`,
          } as React.CSSProperties
        }
      >
        {/* Drag the left edge to resize (desktop only; phones show it full-screen). */}
        {threadOpen && (
          <div className="hidden md:contents">
            <ResizeHandle
              edge="left"
              defaultSize={THREAD_PANEL_DEFAULT_WIDTH}
              getSizeFromPointer={({ x }) => {
                const right = threadWrapperRef.current?.getBoundingClientRect().right ?? 0
                return right - x
              }}
              setSize={(next) => setThreadWidth(clampThreadWidth(next))}
              onResizingChange={setResizingThread}
            />
          </div>
        )}
        {panelRootId != null && (
          <div className="flex min-h-0 flex-1 flex-col md:absolute md:inset-y-0 md:right-0 md:w-[var(--thread-full-w)]">
            <ThreadPanel
              key={panelRootId}
              floatingHeaderOffset={floatingHeaderOffset}
              nativeComposerActive={showingThread && threadComposerReady}
              channelName={channel?.name ?? null}
              rootMessage={rootMessage}
              thread={threads.get(panelRootId)}
              replies={threadMessages}
              agents={agents}
              typingAgentIds={typingAgentIds}
              onClose={() => setThreadRootId(null)}
              onSendReply={sendThreadReply}
              onRetrySend={retrySend}
              onDiscardSend={discardSend}
              mobileKeyboardOpen={mobileKeyboardOpen}
            />
          </div>
        )}
      </div>
      {membersOpen && channel && <MemberManageDialog channel={channel} onClose={() => setMembersOpen(false)} />}
    </div>
  )
}

const STACK_DISC = 'bg-muted ring-2 ring-background transition-[box-shadow] group-hover/members:ring-secondary-hover'

function MemberStack({ agents }: { agents: Agent[] }) {
  const visible = agents.slice(0, 3)
  const extra = agents.length - visible.length
  if (agents.length === 0) return null
  return (
    // Separate overlapping avatars with a ring that follows the button hover fill.
    <div className="flex items-center -space-x-1.5">
      {visible.map((a) => (
        <AgentAvatar key={a.id} agent={a} size="sm" className={`${STACK_DISC} [&>svg]:size-5`} />
      ))}
      {extra > 0 && (
        <span
          className={`${STACK_DISC} flex size-6 flex-none items-center justify-center rounded-full text-[10px] font-semibold tabular-nums text-muted-foreground`}
        >
          +{extra}
        </span>
      )}
    </div>
  )
}

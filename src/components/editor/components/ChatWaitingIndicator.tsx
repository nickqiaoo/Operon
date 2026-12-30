import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import type { DisplayMessage } from './voice-messages'
import { cn } from '@/lib/utils'
import { ConversationItem } from '@/components/ai-elements/conversation'
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker'
import { Spinner } from '@/components/ui/spinner'
import { MessageCircleQuestionIcon } from 'lucide-react'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import type { StreamMessageMetadata } from '@operon/agent-runtime'
import { isSentText } from '@shared/sent-text'
import { formatElapsed } from './turn-duration'
import { useChatRef } from '@/lib/chat-api-context'
import { chatKey } from '@/lib/chat-ref'

/** A Bot usually ends its turn right after its last message; longer than this and it is still at work. */
const STILL_WORKING_MS = 3000

/**
 * The line is about the whole turn, not one more step of it: with the list's own gap it
 * stands 12px clear of the last step, where steps are 8px apart.
 */
const STATUS_LINE = 'mt-2 text-xs'

// Use the visible transcript so internal tool calls don't interrupt the dots.
export function BotTypingIndicator({ active, lastMessage }: { active: boolean; lastMessage?: DisplayMessage }) {
  const lastId = lastMessage?.id
  // The reply already on screen when a turn starts belongs to an earlier one: a
  // background turn stays hidden until it has something to say.
  const [startedAt, setStartedAt] = useState<string>()
  const wasActive = useRef(false)
  useEffect(() => {
    if (active && !wasActive.current) setStartedAt(lastId)
    wasActive.current = active
  }, [active, lastId])

  const shown = lastMessage?.parts.filter((part) => part.type !== 'data-approval-options') ?? []
  const lastPart = shown.at(-1)
  // Not after a question or an approval: then the Bot waits for the user.
  const spoke =
    active && lastMessage?.role === 'assistant' && lastId !== startedAt && !!lastPart && isSentText(lastPart)
  const [quietAfter, setQuietAfter] = useState<string>()
  const spokenKey = `${lastId}:${shown.length}`
  useEffect(() => {
    if (!spoke) return
    const timer = window.setTimeout(() => setQuietAfter(spokenKey), STILL_WORKING_MS)
    return () => window.clearTimeout(timer)
  }, [spoke, spokenKey])

  if (!active || !lastMessage) return null
  if (lastMessage.role !== 'user' && !(spoke && quietAfter === spokenKey)) return null
  return (
    <ConversationItem>
      <div
        role="status"
        className={cn(
          'flex w-fit items-center gap-1 rounded-xl px-3.5 py-3',
          lastMessage.botBubble === 'phone' ? 'bg-muted' : 'bg-muted/50 dark:bg-muted/40',
        )}
      >
        <span className="sr-only">
          <FormattedMessage id="editor.waiting.working" defaultMessage="Working" />
        </span>
        {[0, 150, 300].map((delay) => (
          <span
            key={delay}
            className="size-1.5 rounded-full bg-muted-foreground/60 motion-safe:animate-bounce"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </div>
    </ConversationItem>
  )
}

export function ChatWaitingIndicator({
  active,
  chatId,
  replyStartedAt,
  retry,
  reviewing = false,
}: {
  active: boolean
  chatId?: number
  replyStartedAt?: number
  retry?: StreamMessageMetadata['retry']
  /** The Auto-mode judge is deciding on a tool call. */
  reviewing?: boolean
}) {
  const chat = useChatRef(chatId)
  const key = chat ? chatKey(chat) : undefined
  const needsInput = useChatPendingInputStore(
    (s) => key != null && s.pendingByChat.get(key)?.some((request) => !request.origin) === true,
  )
  const reportedStart = useChatRunningStore((s) => (active && key != null ? s.turns.get(key)?.startedAt : undefined))
  const startedAt = Number.isFinite(reportedStart) ? reportedStart : replyStartedAt
  const startRef = useRef<number | null>(null)
  const [clock, setClock] = useState({ now: 0, elapsedMs: 0 })

  useLayoutEffect(() => {
    if (!active) {
      startRef.current = null
      return
    }
    // Keep the same origin across approvals and brief gaps in the status stream.
    // A new local send may not have a server timestamp yet.
    const start = startedAt ?? startRef.current ?? Date.now()
    startRef.current = start
    if (needsInput) return
    const tick = () => {
      const now = Date.now()
      setClock({ now, elapsedMs: now - start })
    }
    tick()
    const interval = window.setInterval(tick, 1000)
    return () => window.clearInterval(interval)
  }, [active, needsInput, startedAt])

  if (!active) return null
  if (needsInput) {
    return (
      <Marker role="status" className={STATUS_LINE}>
        <MarkerIcon>
          <MessageCircleQuestionIcon />
        </MarkerIcon>
        <MarkerContent>
          <FormattedMessage id="editor.tabs.needsInput" defaultMessage="Waiting for your input" />
        </MarkerContent>
      </Marker>
    )
  }
  const retrySeconds = retry ? Math.max(0, Math.ceil((retry.retryAt - clock.now) / 1000)) : 0

  // shadcn's live-status Marker: a spinner and shimmering text while the agent works.
  return (
    <Marker role="status" className={STATUS_LINE} title={retry?.reason}>
      {/* As wide as a step's icon, so the text starts where theirs does. */}
      <MarkerIcon className="grid place-items-center">
        <Spinner className="size-3.5" />
      </MarkerIcon>
      <MarkerContent className="shimmer">
        {retry ? (
          `${retrySeconds > 0 ? `Retrying in ${retrySeconds}s` : 'Retrying'} (${retry.attempt}/${retry.maxAttempts})`
        ) : reviewing ? (
          <FormattedMessage id="editor.waiting.reviewing" defaultMessage="Reviewing action" />
        ) : (
          <FormattedMessage id="editor.waiting.working" defaultMessage="Working" />
        )}
      </MarkerContent>
      <span className="tabular-nums text-muted-foreground">{formatElapsed(clock.elapsedMs)}</span>
    </Marker>
  )
}

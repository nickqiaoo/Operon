import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'

/**
 * Anthropic prompt caches live 5 minutes by default and 1 hour with the extended
 * TTL, which is what Claude Code sessions run on. The API never reports how much
 * lifetime a cache entry has left — `cache_read_input_tokens` only tells you
 * after the fact whether a request hit — so the only way to know a session has
 * gone cold is to time it client-side from the end of the last turn.
 */
export const CLAUDE_CACHE_TTL_MS = 60 * 60 * 1000

interface CacheExpiryNoticeOptions {
  /** Only Claude sessions have a prompt cache we can reason about. */
  isClaudeCode: boolean
  messages: readonly { role: string }[]
  isGenerating: boolean
  /**
   * Chat update time. Even a pre-created empty bot chat has this timestamp.
   */
  lastMessageAt?: number | null
}

/**
 * Warns that this conversation's prompt cache has expired while the user was
 * idle, so the next message re-reads the whole context at full price.
 *
 * The window is armed from whichever end-of-turn we know about — one observed
 * live in this mount, or `lastMessageAt` when the chat is reopened from history
 * — and disarmed the moment the next turn starts (that turn writes the cache
 * again).
 */
export function useCacheExpiryNotice({
  isClaudeCode,
  messages,
  isGenerating,
  lastMessageAt,
}: CacheExpiryNoticeOptions) {
  const enabled = isClaudeCode && messages.some((message) => message.role === 'assistant')
  const [lastTurnEndedAt, setLastTurnEndedAt] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState(false)
  // This mount watched a turn: its end is timed below, not taken from history.
  const [sawTurn, setSawTurn] = useState(isGenerating)
  if (isGenerating && !sawTurn) setSawTurn(true)

  if (!enabled || isGenerating) {
    // A new turn refreshes the cache: drop the pending timer and any notice
    // the previous idle stretch produced.
    if (lastTurnEndedAt !== null) setLastTurnEndedAt(null)
    if (dismissed) setDismissed(false)
    if (!isGenerating && sawTurn) setSawTurn(false)
  } else if (!sawTurn && lastTurnEndedAt === null && lastMessageAt != null) {
    // Seed from history so reopening an old conversation still warns. Never
    // for a turn this mount actually watched finish (that one is more precise),
    // and it stays out of the way mid-turn — the cache is being written right
    // now, and the fetched timestamp predates it anyway.
    setLastTurnEndedAt(lastMessageAt)
  }

  const wasGeneratingRef = useRef(isGenerating)
  useEffect(() => {
    const wasGenerating = wasGeneratingRef.current
    wasGeneratingRef.current = isGenerating
    if (enabled && wasGenerating && !isGenerating) setLastTurnEndedAt(Date.now())
  }, [enabled, isGenerating])

  const expiresAt = enabled && lastTurnEndedAt !== null ? lastTurnEndedAt + CLAUDE_CACHE_TTL_MS : null
  const watchClock = useCallback(
    (notify: () => void) => {
      if (expiresAt === null) return () => {}
      const timer = window.setTimeout(notify, Math.max(0, expiresAt - Date.now()))
      // Timers are throttled in background tabs and stop entirely across machine
      // sleep, so re-read the wall clock whenever the window comes back.
      document.addEventListener('visibilitychange', notify)
      window.addEventListener('focus', notify)
      return () => {
        window.clearTimeout(timer)
        document.removeEventListener('visibilitychange', notify)
        window.removeEventListener('focus', notify)
      }
    },
    [expiresAt],
  )
  const expired = useSyncExternalStore(watchClock, () => expiresAt !== null && Date.now() >= expiresAt)

  const dismiss = useCallback(() => setDismissed(true), [])

  return {
    showCacheExpiredNotice: enabled && !isGenerating && expired && !dismissed,
    dismissCacheExpiredNotice: dismiss,
  }
}

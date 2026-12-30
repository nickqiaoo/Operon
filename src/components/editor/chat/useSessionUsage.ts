import { useMemo } from 'react'
import type { UIMessage } from 'ai'
import { contextSummary } from '@/components/ai-elements/context'
import { useClaudeUsagePolling } from '../hooks/useClaudeUsagePolling'
import { useCodexUsagePolling } from '../hooks/useCodexUsagePolling'
import type { useRecentDerivedState } from '../hooks/useRecentDerivedState'
import { extractContextUsage } from '../utils/chatMetadata'
import type { ChatIdentity } from './useChatIdentity'
import type { TurnSettings } from './useTurnSettings'

export type SessionUsage = ReturnType<typeof useSessionUsage>

type Derived = Pick<ReturnType<typeof useRecentDerivedState>, 'contextUsage' | 'codexUsageDetails'>

/** How full the context window is, and what is left of the plan's quota. */
export function useSessionUsage({
  chat,
  settings,
  messages,
  derived,
  visible,
  isGenerating,
}: {
  chat: ChatIdentity
  settings: TurnSettings
  messages: UIMessage[]
  derived: Derived
  visible: boolean
  isGenerating: boolean
}) {
  const isClaude = settings.activeProviderId === 'claude-code'
  const { isCodex } = settings

  // Quota pushed onto the live stream by `rate_limit_event`, which lands the
  // moment usage steps 1% instead of on the next poll.
  //
  // Only safe to read **while the message is still streaming**. Persisted rows
  // carry the same field frozen at the time of their turn — an earlier version
  // fell back to those and the badge jumped to a weeks-old number whenever the
  // poll had nothing yet. A streaming message cannot be stale, hence the
  // `isGenerating` gate; the hook folds this into the poll's cache so nothing
  // changes on screen when the turn ends and the push stops.
  const pushedRateLimits = useMemo(() => {
    if (!isClaude || !isGenerating) return null
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'assistant') return extractContextUsage(messages[index])?.claudeRateLimits ?? null
    }
    return null
  }, [isClaude, isGenerating, messages])
  const { detailedContextUsage, claudeRateLimits } = useClaudeUsagePolling({
    chatId: chat.dbChatId,
    isClaudeCode: isClaude,
    supportsContextUsage: settings.supportsContextUsage,
    isActive: visible,
    isGenerating,
    pushedRateLimits,
  })
  const { data: codexRateLimits } = useCodexUsagePolling(isCodex && visible, isGenerating)

  const messageCodex = derived.codexUsageDetails
  const codex = useMemo(() => {
    if (!isCodex) return null
    return codexRateLimits ? { account: messageCodex?.account, rateLimits: codexRateLimits } : messageCodex
  }, [isCodex, codexRateLimits, messageCodex])

  const messageContext = derived.contextUsage
  const context = useMemo(
    () =>
      detailedContextUsage
        ? {
            usage: messageContext?.usage,
            maxTokens: detailedContextUsage.maxTokens,
            usedTokens: detailedContextUsage.totalTokens,
            detailedContextUsage,
          }
        : messageContext,
    [detailedContextUsage, messageContext],
  )

  return useMemo(() => {
    const hasContext =
      !!context &&
      ((context.maxTokens ?? 0) > 0 ||
        (context.usedTokens ?? 0) > 0 ||
        (context.usage?.inputTokens ?? 0) > 0 ||
        (context.usage?.outputTokens ?? 0) > 0)
    return {
      /** The context window, once there is anything to say about it. */
      context: hasContext ? context : null,
      usedTokens: context?.usedTokens,
      contextWindow: context ? contextSummary(context) : undefined,
      // One source on screen: the poll's cache, which the push above is folded into.
      claudeRateLimits: isClaude ? claudeRateLimits : null,
      codex,
      codexRateLimits: isCodex ? codexRateLimits : null,
    }
  }, [context, isClaude, claudeRateLimits, codex, isCodex, codexRateLimits])
}

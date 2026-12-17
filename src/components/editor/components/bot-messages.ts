import { shownBrowserUrls } from '@/lib/browser-links'
import type { DisplayMessage } from './voice-messages'
import { isAutomatedUserMessage } from './automated-turn'
import { getInjectedInput } from './steer-message'
import { isToolPart } from './toolParentUtils'
import { isSupersededPart } from '@shared/superseded-part'

// Project only the private transcript. The original parts still drive approvals,
// session state and history, and remain visible in the worker's own thread.
export function botMessages(messages: DisplayMessage[], botBubble: NonNullable<DisplayMessage['botBubble']> = 'desktop'): DisplayMessage[] {
  return messages.flatMap(message => {
    if (message.role === 'user') return isAutomatedUserMessage(message) ? [] : [{ ...message, botBubble }]
    if (message.role !== 'assistant') return []
    // Keep each text block in place even when its phase arrives at text-end.
    const parts = message.parts.filter(part => {
      if (isSupersededPart(part)) return false
      if (part.type === 'text') return !!part.text.trim() || !!part.providerMetadata?.runtime?.questions
      if (getInjectedInput(part) || part.type === 'data-approval-options') return true
      return isToolPart(part) && 'state' in part && part.state === 'approval-requested'
    })
    if (!parts.some(part => part.type !== 'data-approval-options')) return []
    const last = parts.at(-1)
    const runtime = last?.type === 'text' ? last.providerMetadata?.runtime : undefined
    const phase = runtime?.phase
    const progress = last?.type === 'text' && last.state !== 'streaming' && !runtime?.questions &&
      (phase === 'commentary' || phase === 'partial_answer' ||
        (!phase && message.parts.slice(message.parts.lastIndexOf(last) + 1).some(isToolPart)))
    return [{ ...message, parts, botBubble, botProgress: progress, browserUrls: shownBrowserUrls(message.parts) }]
  })
}

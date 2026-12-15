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
    // Providers without explicit phases may put progress text before tool calls.
    let lastTool = -1
    message.parts.forEach((part, index) => { if (isToolPart(part)) lastTool = index })
    const parts = message.parts.filter((part, index) => {
      if (isSupersededPart(part)) return false
      if (part.type === 'text') {
        const runtime = part.providerMetadata?.runtime
        return !!runtime?.questions || (!!part.text.trim() && (runtime?.phase === 'final_answer' ||
          (index > lastTool && runtime?.phase !== 'commentary')))
      }
      if (getInjectedInput(part) || part.type === 'data-approval-options') return true
      return isToolPart(part) && 'state' in part && part.state === 'approval-requested'
    })
    if (!parts.some(part => part.type !== 'data-approval-options')) return []
    return [{ ...message, parts, botBubble, browserUrls: shownBrowserUrls(message.parts) }]
  })
}

import { shownBrowserUrls } from '@/lib/browser-links'
import type { DisplayMessage } from './voice-messages'
import { isAutomatedUserMessage } from './automated-turn'
import { getWrittenInput } from './steer-message'
import { isToolPart } from './toolParentUtils'
import { isSentText } from '@shared/sent-text'
import { isSupersededPart } from '@shared/superseded-part'

// Project only the private transcript. The original parts still drive approvals,
// session state and history, and remain visible in the worker's own thread.
export function botMessages(
  messages: DisplayMessage[],
  botBubble: NonNullable<DisplayMessage['botBubble']> = 'desktop',
  generating = false,
): DisplayMessage[] {
  return messages.flatMap((message) => {
    if (message.role === 'user') return isAutomatedUserMessage(message) ? [] : [{ ...message, botBubble }]
    if (message.role !== 'assistant') return []
    // What the Bot sent with send_to_user is what it said, as soon as it is sent.
    const speaks = message.parts.some(isSentText)
    // Replies from before that tool can hold several text blocks around tool
    // calls. Only the last complete one represents the reply.
    const pending = generating && message === messages.at(-1) && !message.voiceLine
    let lastText = -1
    if (!speaks && !pending) {
      for (let i = message.parts.length - 1; i >= 0; i--) {
        const part = message.parts[i]
        if (isSupersededPart(part)) continue
        if (isToolPart(part) || getWrittenInput(part)) break
        if (part.type !== 'text' || !part.text.trim()) continue
        if (part.state !== 'streaming') lastText = i
        break
      }
    }
    const parts = message.parts.filter((part, index) => {
      if (isSupersededPart(part)) return false
      if (part.type === 'text')
        return index === lastText || isSentText(part) || !!part.providerMetadata?.runtime?.questions
      if (getWrittenInput(part) || part.type === 'data-approval-options') return true
      return isToolPart(part) && 'state' in part && part.state === 'approval-requested'
    })
    if (!parts.some((part) => part.type !== 'data-approval-options')) return []
    return [{ ...message, parts, botBubble, browserUrls: shownBrowserUrls(message.parts) }]
  })
}

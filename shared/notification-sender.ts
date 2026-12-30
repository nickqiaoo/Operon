import type { UIMessage } from 'ai'
import { isSentText } from './sent-text.js'
import { isSupersededPart } from './superseded-part.js'
import { BOT_AVATAR_IDS, BOT_EYES, botAvatarId, botAvatarParts, type BotAvatarId } from './bot-avatars.js'
import { providerLogoName, type ProviderLogo } from './provider-logo.js'

export interface NotificationBot {
  id: number
  name: string
  avatarId?: BotAvatarId
}

// Only a local artwork key crosses IPC and the push relay, never an image URL or path.
export type NotificationIcon = `ic_bot_${number}` | `ic_provider_${ProviderLogo}`

export function notificationIcon(bot?: NotificationBot, providerId?: string | null): NotificationIcon | undefined {
  if (bot) {
    const { shell, eyes } = botAvatarParts(botAvatarId(bot))
    return `ic_bot_${BOT_AVATAR_IDS.indexOf(shell) * BOT_EYES.length + BOT_EYES.indexOf(eyes)}`
  }
  const logo = providerLogoName(providerId)
  return logo ? `ic_provider_${logo}` : undefined
}

// Match the Bot transcript: the last message it sent. In replies from before
// send_to_user, and in other chats of a Bot, only a completed reply after the last tool or
// follow-up. Progress, permission prompts and replaced attempts stay private.
export function botReplyText(message: UIMessage | undefined): string | undefined {
  if (message?.role !== 'assistant') return
  const sent = message.parts.filter(isSentText).at(-1)
  if (sent?.type === 'text') return sent.text.trim()
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]
    if (isSupersededPart(part)) continue
    if (part.type.startsWith('tool-') || part.type === 'dynamic-tool' || part.type === 'data-injected-input') return
    if (part.type !== 'text' || !part.text.trim()) continue
    if (part.state === 'streaming' || part.providerMetadata?.runtime?.questions) return
    return part.text.trim()
  }
}

/** Markdown down to one plain line that fits a banner. */
export function botNotificationText(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return 'New message'
  const limit = 180
  // Read one more code point even when every character is a surrogate pair.
  const characters = Array.from(plain.slice(0, (limit + 1) * 2))
  return characters.length > limit
    ? `${characters
        .slice(0, limit - 1)
        .join('')
        .trimEnd()}…`
    : plain
}

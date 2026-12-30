import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  botAvatarId,
  botAvatarParts,
  BOT_AVATAR_IDS,
  BOT_EYES,
  composeBotAvatar,
  isBotAvatarId,
} from '@shared/bot-avatars'
import { BotAvatar } from '@/components/icons/BotAvatar'

describe('Bot avatars', () => {
  it('renders distinct vector artwork for each picker option', () => {
    const drawings = BOT_AVATAR_IDS.map((id) => {
      const html = renderToStaticMarkup(<BotAvatar bot={id} />)
      expect(html).toContain(`data-bot-avatar="${id}"`)
      expect(html).toContain('<path')
      return html.slice(html.indexOf('>') + 1)
    })
    expect(new Set(drawings).size).toBe(12)
  })

  it('round-trips every shell and expression and keeps the animated eyes', () => {
    const drawings = new Set<string>()
    for (const shell of BOT_AVATAR_IDS) {
      for (const eyes of BOT_EYES) {
        const avatarId = composeBotAvatar(shell, eyes)
        expect(isBotAvatarId(avatarId)).toBe(true)
        expect(botAvatarParts(avatarId)).toEqual({ shell, eyes })
        const html = renderToStaticMarkup(<BotAvatar bot={{ id: 1, avatarId }} />)
        expect(html).toContain('class="bot-eyes"')
        drawings.add(html.slice(html.indexOf('>') + 1))
      }
    }
    expect(drawings.size).toBe(BOT_AVATAR_IDS.length * BOT_EYES.length)
    expect(composeBotAvatar('fox', 'smile')).toBe('fox')
    expect(composeBotAvatar('saucer', 'wink')).toBe('saucer')
  })

  it('rejects malformed combinations', () => {
    for (const id of ['fox:', 'fox:unknown', 'unknown:wink', 'fox:wink:', 'fox:open:rest', null]) {
      expect(isBotAvatarId(id)).toBe(false)
    }
  })

  it('keeps the same fallback when an existing bot is renamed or the model changes', () => {
    const old = { id: 2, name: 'Pip', model: 'one' }
    const renamed = { ...old, name: 'Scout', model: 'two' }
    expect(botAvatarId(old)).toBe('fox')
    expect(botAvatarId(renamed)).toBe('fox')
    expect(botAvatarId({ id: 14 })).toBe('fox')
    expect(botAvatarId({ ...renamed, avatarId: 'bear' })).toBe('bear')
    expect(isBotAvatarId('unrecognized')).toBe(false)
  })
})

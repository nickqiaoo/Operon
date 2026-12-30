// Stable keys, in the order of the original avatar sheet.
export const BOT_AVATAR_IDS = [
  'headphones',
  'fox',
  'sprout',
  'antenna',
  'builder',
  'bunny',
  'wings',
  'astronaut',
  'wizard',
  'whale',
  'bear',
  'saucer',
] as const

export const BOT_EYES = ['open', 'smile', 'wink', 'rest', 'focused', 'dots', 'stars', 'hearts'] as const
export type BotShell = (typeof BOT_AVATAR_IDS)[number]
export type BotEyes = (typeof BOT_EYES)[number]
export type BotAvatarId = BotShell | `${BotShell}:${BotEyes}`

// Keep the original IDs for the twelve default pairings.
const defaultEyes: Record<BotShell, BotEyes> = {
  headphones: 'open',
  fox: 'smile',
  sprout: 'open',
  antenna: 'open',
  builder: 'focused',
  bunny: 'open',
  wings: 'smile',
  astronaut: 'open',
  wizard: 'open',
  whale: 'rest',
  bear: 'open',
  saucer: 'wink',
}

export function composeBotAvatar(shell: BotShell, eyes: BotEyes): BotAvatarId {
  return eyes === defaultEyes[shell] ? shell : `${shell}:${eyes}`
}

export function botAvatarParts(id: BotAvatarId) {
  const [shell, eyes] = id.split(':') as [BotShell, BotEyes?]
  return { shell, eyes: eyes ?? defaultEyes[shell] }
}

export function isBotAvatarId(value: unknown): value is BotAvatarId {
  if (typeof value !== 'string') return false
  const [shell, eyes, extra] = value.split(':')
  return (
    extra === undefined &&
    BOT_AVATAR_IDS.some((id) => id === shell) &&
    (eyes === undefined || BOT_EYES.some((id) => id === eyes))
  )
}

// Old agents have no explicit choice. Keep the original twelve defaults stable
// even if we add new options to the picker.
export function botAvatarId(bot: { id: number; avatarId?: BotAvatarId }): BotAvatarId {
  if (isBotAvatarId(bot.avatarId)) return bot.avatarId
  return BOT_AVATAR_IDS[(bot.id - 1) % 12] ?? BOT_AVATAR_IDS[0]
}

// Stable keys, in the order of the original avatar sheet.
export const BOT_AVATAR_IDS = [
  'headphones', 'fox', 'sprout', 'antenna',
  'builder', 'bunny', 'wings', 'astronaut',
  'wizard', 'whale', 'bear', 'saucer',
] as const

export type BotAvatarId = typeof BOT_AVATAR_IDS[number]

export function isBotAvatarId(value: unknown): value is BotAvatarId {
  return BOT_AVATAR_IDS.some(id => id === value)
}

// Old agents have no explicit choice. Keep the original twelve defaults stable
// even if we add new options to the picker.
export function botAvatarId(bot: { id: number; avatarId?: BotAvatarId }): BotAvatarId {
  if (isBotAvatarId(bot.avatarId)) return bot.avatarId
  return BOT_AVATAR_IDS[(bot.id - 1) % 12] ?? BOT_AVATAR_IDS[0]
}

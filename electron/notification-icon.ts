import { nativeImage } from 'electron'
import { BOT_AVATAR_IDS, BOT_EYES } from '../shared/bot-avatars.js'
import { PROVIDER_LOGOS } from '../shared/provider-logo.js'
import avatarSheet from './tray-avatars.png?inline'
import providerSheet from './notification-agents.png?inline'

let avatars: Electron.NativeImage | undefined
let providers: Electron.NativeImage | undefined

/** Resolve only the artwork shipped with the app, including for untrusted IPC payloads. */
export function senderImage(key?: string): Electron.NativeImage | undefined {
  if (typeof key !== 'string') return
  const match = /^ic_bot_(\d{1,2})$/.exec(key)
  if (match) {
    const index = Number(match[1])
    const columns = BOT_EYES.length
    if (index >= BOT_AVATAR_IDS.length * columns) return
    avatars ??= nativeImage.createFromDataURL(avatarSheet)
    const size = avatars.getSize().width / columns
    return avatars.crop({
      x: (index % columns) * size,
      y: Math.floor(index / columns) * size,
      width: size,
      height: size,
    })
  }
  const index = PROVIDER_LOGOS.findIndex((name) => key === `ic_provider_${name}`)
  if (index < 0) return
  providers ??= nativeImage.createFromDataURL(providerSheet)
  const size = providers.getSize().height
  return providers.crop({ x: index * size, y: 0, width: size, height: size })
}

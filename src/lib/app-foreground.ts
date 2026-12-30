import { App as CapacitorApp } from '@capacitor/app'
import { isNativeApp } from './native'

/** Match the freshness window of the recent conversations list. */
export const MOBILE_REFRESH_AFTER_MS = 15_000

type Listener = (awayMs: number) => void
const listeners = new Set<Listener>()
const focusListeners = new Set<() => void>()
let nativeActive = true
let stop: (() => void) | undefined

/** A native composer can take focus from the WebView while the chat stays on screen. */
export function hasAppFocus() {
  return isNativeApp() ? nativeActive : document.hasFocus()
}

// The WebView and native shell can both report the same trip to the background.
// Keep one clock and one native listener across all screens and live streams.
function listen() {
  let hiddenAt: number | undefined
  const update = (active: boolean) => {
    for (const listener of focusListeners) listener()
    if (!active) {
      hiddenAt ??= Date.now()
      return
    }
    if (hiddenAt == null) return
    const awayMs = Date.now() - hiddenAt
    hiddenAt = undefined
    for (const listener of listeners) listener(awayMs)
  }
  const visibility = () => update(document.visibilityState !== 'hidden')
  document.addEventListener('visibilitychange', visibility)
  const native = isNativeApp()
    ? CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        nativeActive = isActive
        update(isActive)
      }).catch(() => undefined)
    : undefined
  return () => {
    nativeActive = true
    document.removeEventListener('visibilitychange', visibility)
    void native?.then((handle) => handle?.remove())
  }
}

function subscribe<T>(group: Set<T>, listener: T) {
  if (typeof document === 'undefined') return () => {}
  group.add(listener)
  stop ??= listen()
  return () => {
    group.delete(listener)
    if (!listeners.size && !focusListeners.size) {
      stop?.()
      stop = undefined
    }
  }
}

/** Fires once per return, even when only the native app reports the transition. */
export function onAppForeground(listener: Listener) {
  return subscribe(listeners, listener)
}

/** Observe both leaving and returning, including a desktop window losing focus. */
export function onAppFocusChange(listener: () => void) {
  const unsubscribe = subscribe(focusListeners, listener)
  if (isNativeApp()) return unsubscribe
  window.addEventListener('focus', listener)
  window.addEventListener('blur', listener)
  return () => {
    window.removeEventListener('focus', listener)
    window.removeEventListener('blur', listener)
    unsubscribe()
  }
}

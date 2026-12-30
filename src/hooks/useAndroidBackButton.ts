import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { NativeShell, nativePlatform } from '@/lib/native'

type BackHandler = () => void
type ShowPrevious = (active: boolean) => void
type BackEntry = {
  id: string
  back: BackHandler
  /** Unset for a sheet or a dialog: on iOS those are not swiped away from the side. */
  preview?: ShowPrevious | 'blank'
}

// The native header, edge gestures and Android system back all pop the same layer.
const stack: BackEntry[] = []
const top = () => stack.at(-1)
/** The page under the finger. What it uncovers goes below it, or that would take over the drag. */
let dragged: BackEntry | undefined
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function notify() {
  for (const listener of listeners) listener()
}

let sequence = 0
const nextPageId = () => `page:${++sequence}`

/**
 * Keep the entry's position across renders, even when its callback changes.
 *
 * A whole page passes `preview`, and iOS slides it off with the finger: `show` puts the page
 * before it on screen underneath. `'blank'` is for where that page is gone until Back brings it
 * back; the plain background shows instead.
 */
export function useBackHandler(
  active: boolean,
  handler: BackHandler,
  options?: {
    fallback?: boolean
    preview?: { id?: string; show: ShowPrevious } | 'blank'
  },
): void {
  const { preview, fallback } = options ?? {}
  const back = useEffectEvent(handler)
  const id = typeof preview === 'object' ? preview.id : undefined
  const kind = typeof preview === 'object' ? 'shown' : preview

  const currentPreview = useEffectEvent(() => (typeof preview === 'object' ? preview.show : preview))

  useEffect(() => {
    if (!active) return
    const entry: BackEntry = {
      id: id ?? nextPageId(),
      back: () => back(),
      // Cleanup must restore the page that began this drag even if its ID changes.
      preview: currentPreview(),
    }
    // Child effects run first. A shell fallback must stay below a detail
    // opened in the same render (e.g. a project board deep link).
    const under = dragged ? stack.indexOf(dragged) : -1
    if (fallback) stack.unshift(entry)
    else if (under >= 0) stack.splice(under, 0, entry)
    else stack.push(entry)
    notify()
    return () => {
      stack.splice(stack.indexOf(entry), 1)
      notify()
    }
  }, [active, id, fallback, kind])
}

/** Keep the current page mounted, but show its parent under the iOS snapshot. */
export function usePageBack(active: boolean, back: BackHandler) {
  const [previewing, setPreviewing] = useState(false)
  useBackHandler(active, back, { preview: { show: setPreviewing } })
  return active && previewing
}

// Peek, don't pop. Cleanup removes the entry once its page actually closes.
export function dispatchBack(): boolean {
  const entry = top()
  if (!entry) return false
  entry.back()
  return true
}

/** Only the phone shell installs gestures. Root tabs have no target. */
export function useMobileSwipeBack() {
  const entry = useSyncExternalStore(subscribe, top, () => undefined)
  useEffect(() => {
    if (!entry) return
    const platform = nativePlatform()
    // Android already delivers edge gestures through Capacitor's backButton.
    if (platform === 'android') return
    if (platform === 'web') return listenForEdgeSwipe(entry)

    const { preview } = entry
    if (!preview) return
    const show = preview === 'blank' ? undefined : preview
    let active = true
    let gesture: string | undefined
    const listener = NativeShell.addListener('chatSwipe', (event) => {
      if (!active || top() !== entry || event.id !== entry.id) return
      if (event.phase === 'begin') {
        gesture = event.gesture
        dragged = entry
        show?.(true)
      } else if (gesture === event.gesture) {
        gesture = undefined
        dragged = undefined
        show?.(false)
        if (event.phase === 'commit') entry.back()
        // Allow WebKit to paint before UIKit removes its snapshot.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            void NativeShell.finishChatSwipe({ gesture: event.gesture }).catch(() => {})
          }),
        )
      }
    })
    void listener
      .then(() => {
        if (active) return NativeShell.setChatSwipeTarget({ id: entry.id, preview: !!show })
      })
      .catch(() => {})
    return () => {
      active = false
      if (dragged === entry) dragged = undefined
      if (gesture) show?.(false)
      void NativeShell.setChatSwipeTarget({ id: null }).catch(() => {})
      void listener.then((handle) => handle.remove()).catch(() => {})
    }
  }, [entry])
}

function listenForEdgeSwipe(entry: BackEntry) {
  let start: Touch | undefined
  let horizontal = false
  const begin = (event: TouchEvent) => {
    const touch = event.touches[0]
    start = event.touches.length === 1 && touch.clientX <= 20 ? touch : undefined
    horizontal = false
  }
  const move = (event: TouchEvent) => {
    if (!start) return
    if (event.touches.length !== 1) return cancel()
    const touch = event.touches[0]
    const dx = touch.clientX - start.clientX
    const dy = Math.abs(touch.clientY - start.clientY)
    if (!horizontal && Math.max(Math.abs(dx), dy) < 8) return
    if (dx <= dy) return cancel()
    horizontal = true
    if (event.cancelable) event.preventDefault()
  }
  const cancel = () => {
    start = undefined
  }
  const end = (event: TouchEvent) => {
    const touch = event.changedTouches[0]
    if (
      start &&
      horizontal &&
      touch.identifier === start.identifier &&
      touch.clientX - start.clientX >= Math.min(100, window.innerWidth * 0.25) &&
      top() === entry
    ) {
      entry.back()
    }
    cancel()
  }
  document.addEventListener('touchstart', begin, { capture: true, passive: true })
  document.addEventListener('touchmove', move, { capture: true, passive: false })
  document.addEventListener('touchend', end, true)
  document.addEventListener('touchcancel', cancel, true)
  return () => {
    document.removeEventListener('touchstart', begin, true)
    document.removeEventListener('touchmove', move, true)
    document.removeEventListener('touchend', end, true)
    document.removeEventListener('touchcancel', cancel, true)
  }
}

/** The shell fallback runs after every screen and overlay has had its turn. */
export function useAndroidBackButton(onFallback?: () => boolean): void {
  const fallBack = useEffectEvent(() => onFallback?.())

  useEffect(() => {
    if (nativePlatform() !== 'android') return
    const handle = CapacitorApp.addListener('backButton', () => {
      if (dispatchBack()) return
      if (fallBack()) return
      void CapacitorApp.exitApp()
    })
    return () => {
      void handle.then((h) => h.remove()).catch(() => {})
    }
  }, [])
}

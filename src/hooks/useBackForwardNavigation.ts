import { useEffect } from "react"
import { goForward, startNavigationHistory } from "@/stores/navigation-history"
import { canNavigateBack, canNavigateForward, navigateBack } from "@/lib/shortcuts/commands"

/** `MouseEvent.button` of a mouse's side buttons. */
const MOUSE_BACK = 3
const MOUSE_FORWARD = 4

/**
 * Records where the shell goes (navigation-history.ts) and adds the mouse's
 * side buttons to ⌘[ / ⌘]. Mount once, in the desktop shell.
 */
export function useBackForwardNavigation(): void {
  useEffect(() => startNavigationHistory(), [])

  useEffect(() => {
    const isSideButton = (event: MouseEvent) => event.button === MOUSE_BACK || event.button === MOUSE_FORWARD
    // On the web build the browser would take these as its own Back / Forward and leave the app.
    const swallow = (event: MouseEvent) => {
      if (isSideButton(event)) event.preventDefault()
    }
    const onMouseUp = (event: MouseEvent) => {
      if (!isSideButton(event) || !event.isTrusted) return
      event.preventDefault()
      if (event.button === MOUSE_BACK) {
        if (canNavigateBack()) navigateBack()
      } else if (canNavigateForward()) {
        goForward()
      }
    }
    window.addEventListener("mousedown", swallow, true)
    window.addEventListener("auxclick", swallow, true)
    window.addEventListener("mouseup", onMouseUp, true)
    return () => {
      window.removeEventListener("mousedown", swallow, true)
      window.removeEventListener("auxclick", swallow, true)
      window.removeEventListener("mouseup", onMouseUp, true)
    }
  }, [])
}

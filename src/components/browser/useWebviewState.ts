import { useCallback, useSyncExternalStore } from 'react'
import type { WebviewInstance, WebviewState } from './WebviewInstance'

/** What the in-app browser's page is doing, kept current: URL, title, loading, zoom and so on. */
export function useWebviewState(instance: WebviewInstance): WebviewState {
  return useSyncExternalStore(
    useCallback((notify: () => void) => instance.subscribe(notify), [instance]),
    () => instance.getState(),
  )
}

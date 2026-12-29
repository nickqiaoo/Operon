import { useCallback, useSyncExternalStore } from "react"
import { useIntl } from "react-intl"
import { formatRelativeTime } from "@/lib/format"

const MINUTE = 60_000
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

/** One timer for every label on screen. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), MINUTE)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    clearInterval(timer)
    timer = undefined
  }
}

const startOfMinute = (): number => Math.floor(Date.now() / MINUTE) * MINUTE

/** When the current minute began. Whoever reads it is drawn again each minute. */
export function useCurrentMinute(): number {
  return useSyncExternalStore(subscribe, startOfMinute)
}

/**
 * `formatRelativeTime` for components: "5m ago" keeps counting while it is on
 * screen. Calling the plain function while rendering would not: React Compiler
 * keeps its result for as long as the time passed in is the same.
 */
export function useRelativeTime() {
  const intl = useIntl()
  const minute = useCurrentMinute()
  return useCallback(
    (time: Parameters<typeof formatRelativeTime>[1], options?: Parameters<typeof formatRelativeTime>[2]) =>
      formatRelativeTime(intl, time, { ...options, now: Math.max(minute, Date.now()) }),
    [intl, minute],
  )
}

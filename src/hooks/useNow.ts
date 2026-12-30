import { useCallback, useState, useSyncExternalStore } from 'react'

function createClock() {
  let now = Date.now()
  return {
    read: () => now,
    /** Reads the time at once, then again every `every` ms. */
    start(notify: () => void, every: number) {
      const tick = () => {
        now = Date.now()
        notify()
      }
      tick()
      const timer = window.setInterval(tick, every)
      return () => window.clearInterval(timer)
    },
  }
}

const stopped = () => () => {}

/** The current time, ticking each second (or `every` ms) while `running`. */
export function useNow(running: boolean, every = 1_000): number {
  const [clock] = useState(createClock)
  const ticking = useCallback((notify: () => void) => clock.start(notify, every), [clock, every])
  return useSyncExternalStore(running ? ticking : stopped, clock.read)
}

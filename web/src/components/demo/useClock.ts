import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Milliseconds of demo time. Runs only while `running` (the demo is on screen
 * and the tab is visible), so a visitor who scrolls away and back picks up
 * where they left off. Ticks at ~20fps: everything the demo animates per frame
 * is CSS; the clock only decides which step is showing.
 */
export function useClock(running: boolean) {
  const [time, setTime] = useState(0)
  /** Demo time when the clock last stopped or was moved. */
  const base = useRef(0)
  /** performance.now() at which demo time was 0, while running. A seek moves it too. */
  const origin = useRef<number | null>(null)

  useEffect(() => {
    if (!running) return
    origin.current = performance.now() - base.current
    const id = window.setInterval(() => {
      if (origin.current === null) return
      base.current = performance.now() - origin.current
      setTime(base.current)
    }, 50)
    return () => {
      window.clearInterval(id)
      origin.current = null
    }
  }, [running])

  /** Jump to a moment (a visitor clicked ahead) or back to 0 (replay). */
  const seek = useCallback((ms: number) => {
    base.current = ms
    if (origin.current !== null) origin.current = performance.now() - ms
    setTime(ms)
  }, [])

  return { time, seek }
}

/** 0..1 progress of `time` through the span [from, to]. */
export function span(time: number, from: number, to: number) {
  if (time <= from) return 0
  if (time >= to) return 1
  return (time - from) / (to - from)
}

/** Whether the demo should run: on screen, tab visible, motion allowed. */
export function useOnScreen<T extends Element>() {
  const ref = useRef<T | null>(null)
  const [visible, setVisible] = useState(false)
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.25 })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const onChange = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  return { ref, onScreen: visible && pageVisible }
}

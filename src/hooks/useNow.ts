import { useEffect, useState } from 'react'

/** The current time, ticking each second (or `every` ms) while `running`. */
export function useNow(running: boolean, every = 1_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), every)
    return () => window.clearInterval(timer)
  }, [running, every])
  return now
}

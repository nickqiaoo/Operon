import { useEffect, useState } from 'react'

/** `value`, but only after it has stopped changing for `delayMs` (0 = immediately). */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  if (delayMs <= 0 && !Object.is(debounced, value)) setDebounced(() => value)
  useEffect(() => {
    if (delayMs <= 0) return
    const timer = window.setTimeout(() => setDebounced(() => value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

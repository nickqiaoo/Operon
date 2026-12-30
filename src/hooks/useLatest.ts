import { useInsertionEffect, useRef, type RefObject } from 'react'

/**
 * A ref that holds `value` as of the last commit, for callbacks that outlive the
 * render they were made in: listeners, timers, code after an `await`. Inside a
 * single effect, prefer `useEffectEvent`.
 *
 * It is written before any layout effect runs, so effects of the same commit
 * already see the new value. Name the result `…Ref`: that is how React Compiler
 * knows it is a ref and keeps the callbacks that read it stable.
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  useInsertionEffect(() => {
    ref.current = value
  })
  return ref
}

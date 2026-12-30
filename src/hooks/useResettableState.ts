import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import { useLatest } from './useLatest'

const resolve = <T>(action: SetStateAction<T>, current: T): T =>
  typeof action === 'function' ? (action as (current: T) => T)(current) : action

type ResettableState<T> = [T, Dispatch<SetStateAction<T>>, (action: SetStateAction<T>) => void]

/**
 * `useState` with a third function, `reset`, for changing the state while rendering
 * because something else changed (another chat, a dialog opening):
 *
 *     const [draft, setDraft, resetDraft] = useResettableState('')
 *     const [seenId, setSeenId] = useState(id)
 *     if (seenId !== id) {
 *       setSeenId(id)
 *       resetDraft('')
 *     }
 *
 * Calling a plain `setDraft('')` there can be undone. React puts off an earlier
 * `setDraft` of lower priority (a timer or a request, even one that changed nothing)
 * when a click renders first, and replays it afterwards from the state it had before.
 * What was set while rendering is not in that replay, and `seenId` says it was done.
 *
 * So a reset is kept apart, in state nothing else writes to, and what `set` stored
 * counts only if it was set after the last reset. `set` never changes.
 */
export function useResettableState<T>(initial: T | (() => T)): ResettableState<T>
export function useResettableState<T>(): ResettableState<T | undefined>
export function useResettableState<T>(initial?: T | (() => T)): ResettableState<T | undefined> {
  const [base, setBase] = useState(() => ({
    version: 0,
    value: typeof initial === 'function' ? (initial as () => T)() : initial,
  }))
  const [own, setOwn] = useState(base)
  const value = own.version === base.version ? own.value : base.value

  const latestBase = useLatest(base)
  const set = useCallback(
    (action: SetStateAction<T | undefined>) => {
      const from = latestBase.current
      setOwn((stored) => {
        const current = stored.version === from.version ? stored : from
        const next = resolve(action, current.value)
        return Object.is(next, current.value) ? current : { version: from.version, value: next }
      })
    },
    [latestBase],
  )
  const reset = (action: SetStateAction<T | undefined>) =>
    setBase((last) => ({
      version: last.version + 1,
      // A second reset in the same render goes on from the first.
      value: resolve(action, last.version === base.version ? value : last.value),
    }))

  return [value, set, reset]
}

import { useState, type Dispatch, type SetStateAction } from 'react'
import { useResettableState } from './useResettableState'

/**
 * State that starts over from `source` each time `source` changes: the draft of a
 * saved value, a choice that follows a setting until the user picks another.
 *
 * Unlike setting it from an effect, nothing is ever painted with the old value.
 * `source` is compared by identity, so pass a primitive or a stable object, not one
 * built while rendering.
 */
export function useSyncedState<T extends string | number | boolean | object | null | undefined>(
  source: T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue, resetValue] = useResettableState<T>(source)
  const [seen, setSeen] = useState<T>(source)
  if (!Object.is(seen, source)) {
    setSeen(source)
    resetValue(source)
  }
  return [value, setValue]
}

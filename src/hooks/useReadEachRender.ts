import { useSyncExternalStore } from 'react'

const never = () => () => {}

/**
 * Reads a value kept outside React, which announces no changes, on every render.
 * Called directly, React Compiler would keep the first answer. `read` returns a
 * string, number or boolean: something equal to itself when nothing changed.
 */
export function useReadEachRender<T extends string | number | boolean | null>(read: () => T): T {
  return useSyncExternalStore(never, read)
}

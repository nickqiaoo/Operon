import { useState } from 'react'

interface Rows {
  keys: readonly number[]
  next: number
}

function resize({ keys, next }: Rows, count: number): Rows {
  if (keys.length >= count) return { keys: keys.slice(0, count), next }
  const added = count - keys.length
  return { keys: [...keys, ...Array.from({ length: added }, (_, i) => next + i)], next: next + added }
}

/**
 * Stable React keys for an editable list whose items carry no id of their own
 * (key/value pairs, condition rows, env vars — persisted shapes we don't want to
 * grow an `id` field just for rendering).
 *
 * `key={index}` breaks the moment a middle row is deleted: React keeps the DOM
 * and component state of row N and hands it row N+1's props, so a focused
 * input, an open variable picker or an IME composition jumps to the wrong row.
 *
 * Keys follow the list's length (new rows get fresh keys, a list replaced from
 * outside is trimmed / extended), and `remove(i)` — called next to the
 * `onChange` that drops row `i` — takes that row's key with it, so every row
 * after it keeps its own. Rows are only ever appended or removed; there is no
 * reorder.
 */
export function useRowKeys(count: number): { keys: readonly number[]; remove: (index: number) => void } {
  const [rows, setRows] = useState(() => resize({ keys: [], next: 0 }, count))
  if (rows.keys.length !== count) setRows(resize(rows, count))
  return {
    keys: rows.keys,
    remove: (index) => setRows(({ keys, next }) => ({ keys: keys.filter((_, i) => i !== index), next })),
  }
}

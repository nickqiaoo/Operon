import { expect, it, vi } from 'vitest'
import { createDerivedStore } from './derived-store'

it('tells React only when a different state is shown, and keeps each chat apart', () => {
  const store = createDerivedStore(() => ({ state: { count: 0 }, sources: { read: 0 } }))
  const notify = vi.fn()
  const stop = store.subscribe(notify)

  const first = store.open('1')
  first.state = { count: 3 }
  store.show(first.state)
  store.show(first.state)
  notify.mockClear()

  // Same chat again: nothing to hear about, and what was read so far is kept.
  expect(store.open('1')).toBe(first)
  expect(notify).not.toHaveBeenCalled()

  store.open('2')
  expect(store.getState()).toEqual({ count: 0 })
  store.open('1')
  expect(store.getState()).toEqual({ count: 3 })
  expect(notify).toHaveBeenCalledTimes(2)

  stop()
  store.open('2')
  expect(notify).toHaveBeenCalledTimes(2)
})

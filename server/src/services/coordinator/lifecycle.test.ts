import { describe, expect, it, vi } from 'vitest'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import type { CoordinatorInbox } from './inbox.js'
import { coordinatorInbox, coordinatorLifecycle } from './lifecycle.js'

/** Just the store's close hook, which is all the lifecycle uses. */
function fakeStore() {
  const closers = new Set<() => void>()
  const store = {
    onClose(close: () => void) {
      closers.add(close)
      return () => {
        closers.delete(close)
      }
    },
    close() {
      for (const close of [...closers]) close()
      closers.clear()
    },
  }
  return store as Pick<CoordinatorStore, 'onClose' | 'close'> as CoordinatorStore
}
const fakeInbox = () => ({ dispose: vi.fn() }) as Pick<CoordinatorInbox, 'dispose'> as CoordinatorInbox

describe('coordinatorLifecycle', () => {
  it('keeps one inbox, schedule set and loop set per store', () => {
    const a = fakeStore()
    const b = fakeStore()
    const inbox = fakeInbox()
    coordinatorLifecycle(a).setInbox(inbox)
    coordinatorLifecycle(a).runningSchedules.set(7, undefined)
    expect(coordinatorInbox(a)).toBe(inbox)
    expect(coordinatorInbox(b)).toBeUndefined()
    expect(coordinatorLifecycle(b).runningSchedules.size).toBe(0)
    expect(coordinatorLifecycle(a)).toBe(coordinatorLifecycle(a))
  })

  it('stops a loop before starting it again and releases everything when the store closes', () => {
    const store = fakeStore()
    const lifecycle = coordinatorLifecycle(store)
    const first = vi.fn()
    const second = vi.fn()
    const remote = vi.fn()
    lifecycle.run('pull-monitor', first)
    lifecycle.run('pull-monitor', second)
    lifecycle.run('remote-operations', remote)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    const replaced = fakeInbox()
    const inbox = fakeInbox()
    lifecycle.setInbox(replaced)
    lifecycle.setInbox(inbox)
    expect(replaced.dispose).toHaveBeenCalledTimes(1)
    store.close()
    expect(second).toHaveBeenCalledTimes(1)
    expect(remote).toHaveBeenCalledTimes(1)
    expect(inbox.dispose).toHaveBeenCalledTimes(1)
    // A store reopened under the same object starts clean.
    expect(coordinatorInbox(store)).toBeUndefined()
    expect(coordinatorLifecycle(store)).not.toBe(lifecycle)
  })
})

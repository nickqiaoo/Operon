import type { HeartbeatResult } from './heartbeat-result.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import type { CoordinatorInbox } from './inbox.js'

type Loop = 'pull-monitor' | 'remote-operations'

/**
 * What the coordinator runtime keeps while one store is open: the report
 * inbox, the background loops and the schedules running right now. One per
 * store, so two databases in one process (tests, a reopened profile) never
 * share an inbox or stop each other's loops. Everything it starts is released
 * together, when the store closes or the runtime is disposed.
 */
export class CoordinatorLifecycle {
  readonly heartbeatResults = new Map<string, HeartbeatResult>()
  /** Bot schedules mid-run: job id → the chat it started, once known. */
  readonly runningSchedules = new Map<number, number | undefined>()
  private readonly loops = new Map<Loop, () => void>()
  private current?: CoordinatorInbox

  get inbox(): CoordinatorInbox | undefined {
    return this.current
  }

  /** Install the inbox; one already there is disposed first. */
  setInbox(inbox: CoordinatorInbox | undefined) {
    if (this.current && this.current !== inbox) this.current.dispose()
    this.current = inbox
  }

  /** Start a named background loop. Starting it again stops the previous one first. */
  run(loop: Loop, stop: () => void) {
    this.loops.get(loop)?.()
    this.loops.set(loop, stop)
  }

  stop(loop: Loop) {
    this.loops.get(loop)?.()
    this.loops.delete(loop)
  }

  dispose() {
    for (const stop of this.loops.values()) {
      try {
        stop()
      } catch (error) {
        console.warn('[coordinators] stopping a loop failed', error)
      }
    }
    this.loops.clear()
    this.current?.dispose()
  }
}

const lifecycles = new WeakMap<CoordinatorStore, CoordinatorLifecycle>()

/** The store's runtime state, created on first use and released when the store closes. */
export function coordinatorLifecycle(store: CoordinatorStore): CoordinatorLifecycle {
  let lifecycle = lifecycles.get(store)
  if (!lifecycle) {
    const created = new CoordinatorLifecycle()
    lifecycle = created
    lifecycles.set(store, created)
    store.onClose(() => {
      created.dispose()
      lifecycles.delete(store)
    })
  }
  return lifecycle
}

/** The report inbox, when the runtime has started one for this store. */
export function coordinatorInbox(store: CoordinatorStore | undefined): CoordinatorInbox | undefined {
  return store ? lifecycles.get(store)?.inbox : undefined
}

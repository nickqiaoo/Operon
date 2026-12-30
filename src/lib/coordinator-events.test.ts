import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogicalProject } from '@shared/coordinators'

type Handlers = {
  onEvent: (data: unknown) => void
  onError?: (error: unknown) => void
  onOpen?: () => void
  onUnsupported?: () => void
}
const subscriptions: { channel: string; handlers: Handlers }[] = []

vi.mock('./event-stream', () => ({
  subscribeEvents: (channel: string, handlers: Handlers) => {
    subscriptions.push({ channel, handlers })
    return { close: () => {} }
  },
}))

const { queryClient } = await import('./query-client')
const {
  applyCoordinatorChange,
  coordinatorFeedState,
  ensureCoordinatorEvents,
  resetCoordinatorEventsForTests,
  workPollInterval,
} = await import('./coordinator-events')
const { coordinatorKeys } = await import('./coordinator-queries')

const project = (version: number): LogicalProject => ({
  logicalProjectId: 'p1',
  name: 'P',
  description: '',
  instructions: '',
  archived: false,
  version,
  createdAt: 0,
  updatedAt: 0,
  coordinatorRef: { nodeId: 'n', chatId: 42, owner: { kind: 'project', logicalProjectId: 'p1' } },
  links: [],
})

let invalidated: unknown[][]

beforeEach(() => {
  subscriptions.length = 0
  invalidated = []
  queryClient.clear()
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async (filters) => {
    invalidated.push([...(filters?.queryKey ?? [])])
  })
})
afterEach(() => {
  resetCoordinatorEventsForTests()
  vi.restoreAllMocks()
})

describe('coordinator change frames', () => {
  it("reads a Coordinator's work again when it changes", () => {
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 7 })
    expect(invalidated).toEqual([[...coordinatorKeys.work(7)]])
  })

  it("reads a bot's soul again when it changes", () => {
    applyCoordinatorChange({ type: 'soul-changed', coordinatorChatId: 7 })
    expect(invalidated).toEqual([[...coordinatorKeys.soul(7)]])
  })

  it('skips a project change the cache already has', () => {
    queryClient.setQueryData(coordinatorKeys.project('p1'), project(3))
    applyCoordinatorChange({ type: 'project-changed', logicalProjectId: 'p1', version: 3 })
    expect(invalidated).toEqual([])

    applyCoordinatorChange({ type: 'project-changed', logicalProjectId: 'p1', version: 4 })
    expect(invalidated).toEqual([[...coordinatorKeys.projects()], [...coordinatorKeys.project('p1')]])
  })

  it('reads the project and its work again when its links change', () => {
    queryClient.setQueryData(coordinatorKeys.projects(), [project(1)])
    applyCoordinatorChange({ type: 'links-changed', logicalProjectId: 'p1' })
    expect(invalidated).toEqual([
      [...coordinatorKeys.projects()],
      [...coordinatorKeys.project('p1')],
      [...coordinatorKeys.work(42)],
    ])
  })
})

describe('the coordinators feed', () => {
  it('subscribes once, polls slowly while live and quickly otherwise', () => {
    ensureCoordinatorEvents()
    ensureCoordinatorEvents()
    expect(subscriptions.map((s) => s.channel)).toEqual(['coordinators'])
    const { handlers } = subscriptions[0]
    expect(workPollInterval()).toBe(5_000)

    handlers.onOpen?.()
    expect(coordinatorFeedState()).toBe('live')
    expect(workPollInterval()).toBe(60_000)

    handlers.onError?.(new Error('dropped'))
    expect(coordinatorFeedState()).toBe('down')
    expect(workPollInterval()).toBe(5_000)
  })

  it('re-reads everything on a reconnect, not on the first connect', () => {
    ensureCoordinatorEvents()
    const { handlers } = subscriptions[0]
    handlers.onOpen?.()
    expect(invalidated).toEqual([])
    handlers.onError?.(new Error('dropped'))
    handlers.onOpen?.()
    expect(invalidated).toEqual([[...coordinatorKeys.all]])
  })

  it('falls back to polling for good on a server without the channel', () => {
    ensureCoordinatorEvents()
    const { handlers } = subscriptions[0]
    handlers.onUnsupported?.()
    handlers.onError?.(new Error('later drop'))
    expect(coordinatorFeedState()).toBe('unsupported')
    expect(workPollInterval()).toBe(5_000)
  })

  it('routes frames to the matching queries', () => {
    ensureCoordinatorEvents()
    subscriptions[0].handlers.onEvent({ type: 'work-changed', coordinatorChatId: 9 })
    expect(invalidated).toEqual([[...coordinatorKeys.work(9)]])
  })
})

const { QueryObserver } = await import('@tanstack/react-query')

describe('work reads while frames keep arriving', () => {
  type Work = { state: string }
  const deferred = () => {
    let resolve!: (value: Work) => void
    const promise = new Promise<Work>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  function watch(chatId: number, fetcher: () => Promise<Work>) {
    const observer = new QueryObserver(queryClient, {
      queryKey: coordinatorKeys.work(chatId),
      queryFn: fetcher,
      staleTime: Infinity,
      retry: false,
    })
    const unsubscribe = observer.subscribe(() => {})
    return { observer, unsubscribe }
  }

  it('reuses the read in flight and reads once more after it, ending with the final state', async () => {
    const reads: ReturnType<typeof deferred>[] = []
    const fetcher = vi.fn(() => {
      const read = deferred()
      reads.push(read)
      return read.promise
    })
    const { observer, unsubscribe } = watch(7, fetcher)
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    // Ten threads switch tools while the (slow) first read is still on the way.
    for (let i = 0; i < 10; i++) applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 7 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    reads[0].resolve({ state: 'working' })
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    reads[1].resolve({ state: 'completed' })
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual({ state: 'completed' }))
    expect(fetcher).toHaveBeenCalledTimes(2)
    // An idle list reads at once.
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 7 })
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
    reads[2].resolve({ state: 'completed' })
    unsubscribe()
  })

  it('keeps coordinators independent while one read is slow', async () => {
    const slow = deferred()
    const fetchSlow = vi.fn(() => slow.promise)
    const fetchFast = vi.fn(async () => ({ state: 'idle' }))
    const a = watch(1, fetchSlow)
    const b = watch(2, fetchFast)
    await vi.waitFor(() => expect(fetchFast).toHaveBeenCalledTimes(1))
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 1 })
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 2 })
    await vi.waitFor(() => expect(fetchFast).toHaveBeenCalledTimes(2))
    expect(fetchSlow).toHaveBeenCalledTimes(1)
    slow.resolve({ state: 'working' })
    await vi.waitFor(() => expect(fetchSlow).toHaveBeenCalledTimes(2))
    a.unsubscribe()
    b.unsubscribe()
  })

  it('drops pending catch-ups on reconnect and releases its cache listener on reset', async () => {
    const cache = queryClient.getQueryCache()
    const reads: ReturnType<typeof deferred>[] = []
    const fetcher = vi.fn(() => {
      const read = deferred()
      reads.push(read)
      return read.promise
    })
    const { unsubscribe } = watch(5, fetcher)
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    reads[0].resolve({ state: 'idle' })
    ensureCoordinatorEvents()
    const { handlers } = subscriptions[0]
    handlers.onOpen?.()
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 5 })
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    // A change during that read marks it stale, then the feed drops and returns.
    applyCoordinatorChange({ type: 'work-changed', coordinatorChatId: 5 })
    handlers.onError?.(new Error('dropped'))
    handlers.onOpen?.()
    // The reconnect read replaces the stale one; no extra catch-up follows it.
    await vi.waitFor(() => expect(reads).toHaveLength(3))
    reads[2].resolve({ state: 'completed' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(fetcher).toHaveBeenCalledTimes(3)
    unsubscribe()
    resetCoordinatorEventsForTests()
    expect(cache.hasListeners()).toBe(false)
  })
})

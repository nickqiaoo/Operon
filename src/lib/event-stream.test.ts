import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handle = {
  url: () => Promise<string>
  headers?: () => Record<string, string>
  emit: (frame: unknown) => void
  fail: (error: unknown) => void
  connect: () => void
  closed: boolean
}
const handles: Handle[] = []

vi.mock('./sse', () => ({
  subscribeSse: ({
    url,
    headers,
    onEvent,
    onError,
    onOpen,
  }: {
    url: () => Promise<string>
    headers?: () => Record<string, string>
    onEvent: (e: unknown) => void
    onError?: (e: unknown) => void
    onOpen?: () => void
  }) => {
    const handle: Handle = {
      url,
      headers,
      emit: onEvent,
      fail: (error) => onError?.(error),
      connect: () => onOpen?.(),
      closed: false,
    }
    handles.push(handle)
    return {
      close: () => {
        handle.closed = true
      },
    }
  },
}))
vi.mock('./api', () => ({
  api: { eventStreamUrl: async (channels: readonly string[]) => `/events?ch=${channels.join(',')}` },
  apiFor: (nodeId: string) => ({
    eventStreamUrl: async (channels: readonly string[]) => `/remote/${nodeId}/events?ch=${channels.join(',')}`,
  }),
}))
vi.mock('./api-client', () => ({
  transportFor: (nodeId: string) => ({ authHeaders: () => ({ Authorization: `Bearer local-for-${nodeId}` }) }),
}))

const { subscribeEvents, resetEventStreamForTests } = await import('./event-stream')

const open = () => handles.filter((h) => !h.closed)

beforeEach(() => {
  vi.useFakeTimers()
  handles.length = 0
})
afterEach(() => {
  resetEventStreamForTests()
  vi.useRealTimers()
})

describe('shared event stream', () => {
  it('opens ONE connection for every channel subscribed in the same render', async () => {
    subscribeEvents('inbox', { onEvent: () => {} })
    subscribeEvents('tasks', { onEvent: () => {} })
    subscribeEvents('workflow', { onEvent: () => {} })
    expect(handles).toHaveLength(0)
    vi.runAllTimers()

    expect(open()).toHaveLength(1)
    expect(await open()[0].url()).toBe('/events?ch=inbox,tasks,workflow')
  })

  it('routes each frame to its own channel only', () => {
    const inbox: unknown[] = []
    const tasks: unknown[] = []
    subscribeEvents('inbox', { onEvent: (data) => inbox.push(data) })
    subscribeEvents('tasks', { onEvent: (data) => tasks.push(data) })
    vi.runAllTimers()

    open()[0].emit({ ch: 'inbox', data: { type: 'counts' } })
    open()[0].emit({ ch: 'tasks', data: { type: 'task_upsert' } })
    open()[0].emit({ ch: 'workflow', data: { t: 'sync' } })

    expect(inbox).toEqual([{ type: 'counts' }])
    expect(tasks).toEqual([{ type: 'task_upsert' }])
  })

  it('reconnects with the wider set when a new channel joins later', async () => {
    subscribeEvents('inbox', { onEvent: () => {} })
    vi.runAllTimers()
    subscribeEvents('chat-status', { onEvent: () => {} })
    vi.runAllTimers()

    expect(handles[0].closed).toBe(true)
    expect(open()).toHaveLength(1)
    expect(await open()[0].url()).toBe('/events?ch=chat-status,inbox')
  })

  it('does not reconnect for another subscriber of a channel already on the wire', () => {
    subscribeEvents('inbox', { onEvent: () => {} })
    vi.runAllTimers()
    subscribeEvents('inbox', { onEvent: () => {} })
    vi.runAllTimers()
    expect(handles).toHaveLength(1)
  })

  it('keeps the connection when one channel leaves, and closes it when the last does', () => {
    const inbox = subscribeEvents('inbox', { onEvent: () => {} })
    const tasks = subscribeEvents('tasks', { onEvent: () => {} })
    vi.runAllTimers()

    inbox.close()
    vi.runAllTimers()
    expect(open()).toHaveLength(1)

    tasks.close()
    vi.runAllTimers()
    expect(open()).toHaveLength(0)
  })

  it('stops delivering to a closed subscriber', () => {
    const seen: unknown[] = []
    const keep = subscribeEvents('inbox', { onEvent: () => {} })
    const gone = subscribeEvents('inbox', { onEvent: (data) => seen.push(data) })
    vi.runAllTimers()
    gone.close()
    open()[0].emit({ ch: 'inbox', data: 1 })
    expect(seen).toEqual([])
    keep.close()
  })

  it('tells every subscriber when the shared connection fails', () => {
    const errors: string[] = []
    subscribeEvents('inbox', { onEvent: () => {}, onError: () => errors.push('inbox') })
    subscribeEvents('chat-status', { onEvent: () => {}, onError: () => errors.push('chat-status') })
    vi.runAllTimers()
    open()[0].fail(new Error('dropped'))
    expect(errors.sort()).toEqual(['chat-status', 'inbox'])
  })
})

describe('one connection per machine', () => {
  it("opens another machine's channels on their own connection, through the relay", async () => {
    subscribeEvents('chat-status', { onEvent: () => {} })
    subscribeEvents('chat-status', { onEvent: () => {} }, 'node-b')
    subscribeEvents('external-agents', { onEvent: () => {} }, 'node-b')
    vi.runAllTimers()

    const urls = await Promise.all(open().map((h) => h.url()))
    expect(urls.sort()).toEqual(['/events?ch=chat-status', '/remote/node-b/events?ch=chat-status,external-agents'])
    const remote = open().find((h) => h.headers)
    expect(remote?.headers?.()).toEqual({ Authorization: 'Bearer local-for-node-b' })
    // This machine's connection keeps its plain shape (no extra headers).
    expect(open().filter((h) => !h.headers)).toHaveLength(1)
  })

  it('delivers a frame only to the machine it came from', async () => {
    const local: unknown[] = []
    const remote: unknown[] = []
    subscribeEvents('chat-status', { onEvent: (data) => local.push(data) })
    subscribeEvents('chat-status', { onEvent: (data) => remote.push(data) }, 'node-b')
    vi.runAllTimers()

    const remoteHandle = open().find((h) => h.headers)!
    const localHandle = open().find((h) => !h.headers)!
    remoteHandle.emit({ ch: 'chat-status', data: 'from b' })
    localHandle.emit({ ch: 'chat-status', data: 'from here' })
    expect(local).toEqual(['from here'])
    expect(remote).toEqual(['from b'])
  })

  it("closes a machine's connection when its last listener leaves, without touching this one", () => {
    subscribeEvents('chat-status', { onEvent: () => {} })
    const remote = subscribeEvents('chat-status', { onEvent: () => {} }, 'node-b')
    vi.runAllTimers()
    expect(open()).toHaveLength(2)

    remote.close()
    vi.runAllTimers()
    expect(open()).toHaveLength(1)
    expect(open()[0].headers).toBeUndefined()

    // Listening again opens a fresh connection to it.
    subscribeEvents('chat-status', { onEvent: () => {} }, 'node-b')
    vi.runAllTimers()
    expect(open()).toHaveLength(2)
  })

  it("reports a failure only to that machine's subscribers", () => {
    const errors: string[] = []
    subscribeEvents('chat-status', { onEvent: () => {}, onError: () => errors.push('local') })
    subscribeEvents('chat-status', { onEvent: () => {}, onError: () => errors.push('remote') }, 'node-b')
    vi.runAllTimers()

    open()
      .find((h) => h.headers)!
      .fail(new Error('relay down'))
    expect(errors).toEqual(['remote'])
  })
})

/** What `subscribeSse` throws when the server answers with a status instead of a stream. */
const refused = (status: number) => Object.assign(new Error(`SSE request failed: ${status}`), { status })

describe('channels an older server may not know', () => {
  it('drops a refused optional channel and reconnects the others without it', async () => {
    const errors: string[] = []
    const unsupported = vi.fn()
    subscribeEvents('inbox', { onEvent: () => {}, onError: () => errors.push('inbox') })
    subscribeEvents('coordinators', { onEvent: () => {}, onUnsupported: unsupported })
    vi.runAllTimers()
    expect(await open()[0].url()).toBe('/events?ch=coordinators,inbox')

    open()[0].fail(refused(400))
    vi.runAllTimers()

    expect(unsupported).toHaveBeenCalledTimes(1)
    // Handled: the feeds that work are not told about a failure.
    expect(errors).toEqual([])
    expect(open()).toHaveLength(1)
    expect(await open()[0].url()).toBe('/events?ch=inbox')
  })

  it('does not ask that machine again, and tells a later subscriber at once', async () => {
    subscribeEvents('inbox', { onEvent: () => {} })
    subscribeEvents('coordinators', { onEvent: () => {} })
    vi.runAllTimers()
    open()[0].fail(refused(400))
    vi.runAllTimers()
    const connects = handles.length

    const unsupported = vi.fn()
    subscribeEvents('coordinators', { onEvent: () => {}, onUnsupported: unsupported })
    vi.runAllTimers()
    await Promise.resolve()

    expect(unsupported).toHaveBeenCalledTimes(1)
    expect(handles).toHaveLength(connects)
    expect(await open()[0].url()).toBe('/events?ch=inbox')
  })

  it('closes the connection when the refused channel was the only one', () => {
    subscribeEvents('coordinators', { onEvent: () => {} })
    vi.runAllTimers()
    open()[0].fail(refused(400))
    vi.runAllTimers()
    expect(open()).toHaveLength(0)
  })

  it('treats a 400 without optional channels, or any other failure, as an ordinary drop', () => {
    const errors: string[] = []
    const unsupported = vi.fn()
    subscribeEvents('inbox', { onEvent: () => {}, onError: () => errors.push('inbox') })
    vi.runAllTimers()
    open()[0].fail(refused(400))
    expect(errors).toEqual(['inbox'])

    subscribeEvents('coordinators', {
      onEvent: () => {},
      onError: () => errors.push('coordinators'),
      onUnsupported: unsupported,
    })
    vi.runAllTimers()
    open()[0].fail(refused(502))
    expect(unsupported).not.toHaveBeenCalled()
    expect(errors.sort()).toEqual(['coordinators', 'inbox', 'inbox'])
  })

  it('keeps refusals per machine', async () => {
    subscribeEvents('coordinators', { onEvent: () => {} }, 'node-old')
    subscribeEvents('coordinators', { onEvent: () => {} })
    vi.runAllTimers()
    open()
      .find((h) => h.headers)!
      .fail(refused(400))
    vi.runAllTimers()
    expect(open()).toHaveLength(1)
    expect(await open()[0].url()).toBe('/events?ch=coordinators')
  })

  it('tells the channels on the wire each time the connection opens', () => {
    const opened: string[] = []
    subscribeEvents('inbox', { onEvent: () => {}, onOpen: () => opened.push('inbox') })
    subscribeEvents('coordinators', { onEvent: () => {}, onOpen: () => opened.push('coordinators') })
    vi.runAllTimers()
    open()[0].connect()
    open()[0].connect()
    expect(opened.sort()).toEqual(['coordinators', 'coordinators', 'inbox', 'inbox'])
  })
})

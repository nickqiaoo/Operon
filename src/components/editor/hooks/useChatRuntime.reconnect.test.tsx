// @vitest-environment jsdom
import { act } from 'react'
import type { UIMessage } from 'ai'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatRuntime } from './useChatRuntime'

const chatApi = { chatHistoryGet: vi.fn(async (): Promise<{ messages: UIMessage[] }> => ({ messages: [] })) }
const backend = {
  nodeId: undefined,
  authHeaders: () => ({}),
  baseUrl: async () => 'http://node.test',
}

vi.mock('@/lib/chat-api-context', () => ({
  useChatApi: () => chatApi,
  useChatTransport: () => backend,
}))
vi.mock('@/lib/chat-status-events', () => ({ subscribeChatTurnStatus: () => () => {} }))
vi.mock('@/stores/editor-store', () => ({ useEditorStore: { getState: () => ({ tabs: [] }) } }))
vi.mock('@/lib/analytics', () => ({ trackEvent: vi.fn() }))
vi.mock('@/lib/turn-settings-saves', () => ({ turnSettingsSaved: async () => {} }))
vi.mock('./useChatHistory', () => ({ normalizeHistoryMessages: async (messages: UIMessage[]) => messages }))

type Runtime = ReturnType<typeof useChatRuntime>

let root: Root
let container: HTMLDivElement
let runtime: Runtime
let visibility: DocumentVisibilityState = 'visible'
/** Answers for successive turn-stream GETs; past the end every GET fails. */
let streamAnswers: Array<'fail' | 'empty' | 'hang'> = []
const fetchMock = vi.fn<typeof fetch>()

function Probe({ refreshOnForeground = false } = {}) {
  runtime = useChatRuntime({
    chatId: 'tab-1',
    dbChatId: 42,
    refreshOnForeground,
    model: 'm',
    currentMode: 'default',
    currentServiceTier: '',
    thinkingEffort: '',
    currentWorkspaceId: null,
    setTabChatId: () => {},
  })
  return null
}

const streamCalls = () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/ai/chat/stream/')).length

/** Send a prompt whose POST is cut off, the way a backgrounded phone loses its stream. */
async function dropStream() {
  await act(async () => {
    void runtime.sendMessage({ text: 'hello' })
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(runtime.status).toBe('error')
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  streamAnswers = []
  chatApi.chatHistoryGet.mockReset().mockResolvedValue({ messages: [] })
  fetchMock.mockImplementation(async (input, init) => {
    if (!String(input).includes('/ai/chat/stream/')) throw new TypeError('Load failed')
    const answer = streamAnswers[streamCalls() - 1] ?? 'fail'
    if (answer === 'fail') throw new TypeError('Load failed')
    if (answer === 'hang') {
      // Sent just before the app was suspended: never answered, never failed.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    }
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<Probe />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
  vi.useRealTimers()
})

const reply = (id: string, text = id): UIMessage => ({ id, role: 'assistant', parts: [{ type: 'text', text }] })

async function comeBack(ms = 60_000) {
  visibility = 'hidden'
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await advance(ms)
  visibility = 'visible'
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(100)
  })
}

function stream(text: string, done: boolean) {
  const chunks = [
    { type: 'start', messageId: 'answer' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
  ]
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n\n'))
        if (done) controller.close()
      },
    }),
    { headers: { 'X-Turn-Id': 'turn', 'X-Message-Id': 'answer' } },
  )
}

describe('visible mobile chat on return from the background', () => {
  beforeEach(async () => {
    await act(async () => root.render(<Probe refreshOnForeground />))
    runtime.onHistoryLoaded()
  })

  it('catches up an idle chat without losing older pages or opening a stream', async () => {
    await act(async () => runtime.setMessages([reply('older'), reply('anchor')]))
    await comeBack(500)
    expect(chatApi.chatHistoryGet).not.toHaveBeenCalled()
    chatApi.chatHistoryGet.mockResolvedValueOnce({ messages: [reply('anchor'), reply('new')] })
    await comeBack()
    expect(chatApi.chatHistoryGet).toHaveBeenCalledOnce()
    expect(runtime.messages.map((m) => m.id)).toEqual(['older', 'anchor', 'new'])
    expect(fetchMock).not.toHaveBeenCalled()
    await act(async () => root.render(<Probe />))
    await comeBack()
    expect(chatApi.chatHistoryGet).toHaveBeenCalledOnce()
  })

  it('ignores an old history response if the user sends a new prompt meanwhile', async () => {
    let finish!: (value: { messages: UIMessage[] }) => void
    chatApi.chatHistoryGet.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await comeBack()
    expect(chatApi.chatHistoryGet).toHaveBeenCalledOnce()
    fetchMock.mockResolvedValueOnce(stream('latest', true))
    await act(async () => {
      await runtime.sendMessage({ text: 'new prompt' })
    })
    finish({ messages: [reply('old')] })
    await advance(100)
    expect(runtime.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(runtime.messages.at(-1)?.id).toBe('answer')
  })

  it('keeps the chat busy while replacing the reader, and recovers from a dropped connection', async () => {
    fetchMock.mockResolvedValueOnce(stream('partial', false))
    await act(async () => {
      void runtime.sendMessage({ text: 'hello' })
      await vi.advanceTimersByTimeAsync(100)
    })
    streamAnswers = ['hang', 'empty']
    await comeBack()
    expect(runtime.isGenerating).toBe(true)
    await advance(15_000)
    expect(runtime.reconnecting).toBe(true)
    await advance(600)
    expect(streamCalls()).toBe(2)
    expect(runtime.isGenerating).toBe(false)
    expect(runtime.status).toBe('ready')
  })

  it('still retries a known network drop even after a brief switch away', async () => {
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await dropStream()
    streamAnswers = ['empty']
    await comeBack(500)
    expect(streamCalls()).toBe(1)
    expect(runtime.status).toBe('ready')
  })

  it.each([true, false])(
    'replaces a silently stalled stream without resending the prompt (finished: %s)',
    async (finished) => {
      fetchMock.mockResolvedValueOnce(stream('partial', false))
      await act(async () => {
        void runtime.sendMessage({ text: 'hello' })
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(runtime.status).toBe('streaming')
      const prompt = runtime.messages[0]
      if (finished) {
        streamAnswers = ['empty']
        chatApi.chatHistoryGet.mockResolvedValueOnce({ messages: [prompt, reply('answer', 'complete')] })
      } else {
        fetchMock.mockResolvedValueOnce(stream('complete', true))
      }
      await comeBack()
      expect(streamCalls()).toBe(1)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(runtime.status).toBe('ready')
      expect(runtime.messages.map((m) => m.id)).toEqual([prompt.id, 'answer'])
      expect(runtime.messages.at(-1)?.parts[0]).toMatchObject({ text: 'complete' })
    },
  )
})

describe('useChatRuntime reconnect after a dropped stream', () => {
  it('keeps retrying when the first resume fails, and recovers once one gets through', async () => {
    streamAnswers = ['fail', 'empty']
    await dropStream()
    expect(runtime.reconnecting).toBe(true)

    await advance(600)
    expect(streamCalls()).toBe(1)
    expect(runtime.reconnecting).toBe(true)

    await advance(2000)
    expect(streamCalls()).toBe(2)
    expect(runtime.status).toBe('ready')
    expect(runtime.reconnecting).toBe(false)
    expect(runtime.reconnectFailed).toBe(false)
  })

  it('offers a manual retry once every automatic attempt has failed', async () => {
    await dropStream()
    for (const delay of [600, 2000, 5000]) await advance(delay)
    expect(streamCalls()).toBe(3)
    expect(runtime.reconnecting).toBe(false)
    expect(runtime.reconnectFailed).toBe(true)

    // Nothing more is attempted on its own.
    await advance(30_000)
    expect(streamCalls()).toBe(3)

    // The manual retry fails too, and starts a fresh round of backoff after it.
    await act(async () => {
      runtime.retryReconnect()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(streamCalls()).toBe(4)
    expect(runtime.reconnecting).toBe(true)
    await advance(600)
    expect(streamCalls()).toBe(5)
  })

  it('backs off after a failed attempt on returning to the foreground', async () => {
    visibility = 'hidden'
    await dropStream()
    await advance(10_000)
    expect(streamCalls()).toBe(0) // backgrounded: wait for the wake

    // The wake's attempt lands before the network is back; the next one works.
    streamAnswers = ['fail', 'empty']
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(streamCalls()).toBe(1)
    expect(runtime.reconnecting).toBe(true)

    await advance(600)
    expect(streamCalls()).toBe(2)
    expect(runtime.status).toBe('ready')
    expect(runtime.reconnecting).toBe(false)
  })

  it('gives up on a resume that never answers and tries again', async () => {
    streamAnswers = ['hang', 'empty']
    await dropStream()
    await advance(600)
    expect(streamCalls()).toBe(1)
    expect(runtime.reconnecting).toBe(true)

    // No headers in 15s: a network failure, so the backoff carries on.
    await advance(15_000)
    await advance(2000)
    expect(streamCalls()).toBe(2)
    expect(runtime.status).toBe('ready')
    expect(runtime.reconnecting).toBe(false)
  })

  it('replaces a hung resume on returning to the foreground', async () => {
    streamAnswers = ['hang', 'empty']
    await dropStream()
    await advance(600)
    expect(streamCalls()).toBe(1)

    // Suspended with that request in flight, then back.
    visibility = 'hidden'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(streamCalls()).toBe(2)
    expect(runtime.status).toBe('ready')
    expect(runtime.reconnecting).toBe(false)
    expect(runtime.reconnectFailed).toBe(false)

    // The superseded request settling later changes nothing.
    await advance(20_000)
    expect(runtime.status).toBe('ready')
    expect(streamCalls()).toBe(2)
  })

  it('stops showing "Reconnecting" after 30 seconds in front, whatever is pending', async () => {
    streamAnswers = ['hang', 'hang', 'hang', 'hang']
    await dropStream()
    await advance(29_000)
    expect(runtime.reconnecting).toBe(true)
    await advance(1_000)
    expect(runtime.reconnecting).toBe(false)
    expect(runtime.reconnectFailed).toBe(true)
  })
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryClient } from './query-client'
import { useWorkflowAgentTranscript, type WorkflowAgentTranscript } from './workflow-run-queries'

const text = (id: string, delta: string) => ({ type: 'text-delta', id, delta })

const machine = vi.hoisted(() => ({
  saved: [] as unknown[],
  emit: (_event: unknown) => {},
}))
vi.mock('./event-stream', () => ({
  subscribeEvents: (_name: string, handlers: { onEvent: (event: unknown) => void }) => {
    machine.emit = handlers.onEvent
    return { close() {} }
  },
}))
vi.mock('./api', () => ({
  api: { aiWorkflowAgentChunks: async () => ({ chunks: machine.saved, truncated: false }) },
}))

/** Each connection to the turn stream; what is written to one arrives as one piece. */
let streams: Array<{ url: string; send: (...chunks: unknown[]) => void; drop: () => void }>
let shown: WorkflowAgentTranscript
let renders: number

function Panel() {
  shown = useWorkflowAgentTranscript('run', 0, 7, { enabled: true })
  renders += 1
  return null
}
const turn = (active: boolean) =>
  act(async () => machine.emit({ type: 'turn', status: { chatId: 7, active, turnId: 'turn-1', startedAt: 1 } }))
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

let root: Root
beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  streams = []
  machine.saved = [text('s', 'Saved. ')]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.push({
            url,
            send: (...chunks) =>
              controller.enqueue(
                new TextEncoder().encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')),
              ),
            drop: () => controller.error(new Error('dropped')),
          })
        },
      })
      return new Response(body)
    }),
  )
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Panel />
      </QueryClientProvider>,
    ),
  )
  await wait(10)
})
afterEach(async () => {
  await act(async () => root.unmount())
  queryClient.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('shows a running turn after what is saved, a few times a second however fast it streams', async () => {
  expect(shown.state?.text).toBe('Saved. ')
  await turn(true)
  await wait(10)
  expect(streams.map((stream) => stream.url)).toEqual([expect.stringMatching(/\/ai\/chat\/stream\/7\?outline=1$/)])

  renders = 0
  for (let i = 0; i < 100; i += 1) {
    streams[0].send(text('t', 'x'))
    await wait(1)
  }
  await wait(60)
  expect(shown.state?.text).toBe(`Saved. ${'x'.repeat(100)}`)
  expect(renders).toBeLessThanOrEqual(4)
})

it('keeps what it shows while it reconnects', async () => {
  await turn(true)
  await wait(10)
  streams[0].send(text('t', 'Working'))
  await wait(60)
  streams[0].drop()
  await wait(500)
  expect(shown.state?.text).toBe('Saved. Working')
  await wait(1100)
  streams[1].send(text('t', 'Working'), text('t', ' on'))
  await wait(60)
  expect(shown.state?.text).toBe('Saved. Working on')
})

it('swaps an ended turn for its saved copy without showing it twice', async () => {
  await turn(true)
  await wait(10)
  streams[0].send(text('t', 'Done.'))
  await wait(60)
  const seen = new Set<string | undefined>()
  machine.saved = [...machine.saved, text('t', 'Done.')]
  await turn(false)
  for (let i = 0; i < 100; i += 1) {
    await wait(1)
    seen.add(shown.state?.text)
  }
  expect([...seen]).toEqual(['Saved. Done.'])
})

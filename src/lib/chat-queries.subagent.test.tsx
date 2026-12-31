// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { transcriptAfter, type SubagentStep, type SubagentTranscript } from '@shared/background-tasks'
import { useSubagentTranscript } from './chat-queries'

const machine = vi.hoisted(() => ({ steps: [] as SubagentStep[], finished: false, asked: [] as unknown[] }))
vi.mock('./api', () => ({
  api: {
    aiSubagentTranscript: async (_chatId: number, _toolUseId: string, after?: string) => {
      const answer = transcriptAfter({ steps: machine.steps, finished: machine.finished }, after)
      machine.asked.push([after, answer.steps.length])
      // As it comes over the network: no object is the one sent before.
      return structuredClone(answer)
    },
  },
}))
afterEach(() => vi.unstubAllGlobals())

const step = (n: number, state: SubagentStep['state'] = 'output-available'): SubagentStep => ({
  toolCallId: `call-${n}`,
  toolName: 'Read',
  input: { n },
  state,
  ...(state === 'output-available' && { output: `output ${n}` }),
})

it('reads only what a running sub-agent did since the last read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let shown: SubagentTranscript | undefined
  function Card({ revision }: { revision: string }) {
    shown = useSubagentTranscript(7, 'agent-call', true, revision)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const client = new QueryClient()
  const at = async (revision: string, steps: SubagentStep[], finished = false) => {
    Object.assign(machine, { steps, finished })
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Card revision={revision} />
        </QueryClientProvider>,
      ),
    )
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
      expect(shown).toEqual({ steps, finished })
    })
  }

  await at('running:1', [step(1, 'input-available')])
  await at('running:2', [step(1), step(2, 'input-available')])
  const first = shown!.steps[0]
  await at('running:3', [step(1), step(2), step(3, 'input-available')])
  await at('running:4', [step(1), step(2), step(3), step(4, 'input-available')])
  await at('completed:4', [step(1), step(2), step(3), step(4)], true)

  expect(machine.asked).toEqual([
    [undefined, 1],
    [undefined, 2],
    ['call-1', 2],
    ['call-2', 2],
    ['call-3', 1],
  ])
  expect(shown!.steps[0]).toBe(first)
  await act(async () => root.unmount())
})

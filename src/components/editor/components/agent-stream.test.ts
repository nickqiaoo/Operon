import { expect, it } from 'vitest'
import { foldAgentChunks, INITIAL_AGENT_STREAM_STATE, joinAgentStreams, reduceAgentChunk } from './agent-stream'

const saved = [
  { type: 'text-delta', id: 't1', delta: 'Looking. ' },
  { type: 'tool-input-available', toolCallId: 'a', toolName: 'Read', description: 'src/main.ts' },
  { type: 'tool-output-available', toolCallId: 'a' },
  { type: 'data-steer', data: { text: 'also the tests' } },
]
const running = [
  { type: 'text-delta', id: 't2', delta: 'Now ' },
  { type: 'text-delta', id: 't2', delta: 'the tests.' },
  { type: 'tool-input-available', toolCallId: 'b', toolName: 'Bash', description: 'npm test' },
  { type: 'tool-output-error', toolCallId: 'b' },
  { type: 'error', errorText: 'gave up' },
]

it('comes to the same whether the running turn is added on as it arrives or read in one go', () => {
  const whole = foldAgentChunks([...saved, ...running])
  let live = INITIAL_AGENT_STREAM_STATE
  for (const chunk of running) live = reduceAgentChunk(live, chunk)
  expect(joinAgentStreams(foldAgentChunks(saved), live)).toEqual(whole)
  expect(whole).toMatchObject({ text: 'Looking. Now the tests.', error: 'gave up' })
  expect(whole.toolCalls.map((tool) => [tool.description, tool.status])).toEqual([
    ['src/main.ts', 'done'],
    ['npm test', 'error'],
  ])
})

it('is just what was saved while nothing runs', () => {
  const state = foldAgentChunks(saved)
  expect(joinAgentStreams(state, INITIAL_AGENT_STREAM_STATE)).toBe(state)
})

it('words a tool itself for a machine that still sends the whole input', () => {
  const state = foldAgentChunks([
    { type: 'tool-input-available', toolCallId: 'a', toolName: 'Bash', input: { command: 'npm test' } },
  ])
  expect(state.toolCalls[0].description).toContain('npm test')
})

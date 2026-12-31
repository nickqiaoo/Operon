import type { UIMessageChunk } from 'ai'
import { expect, it } from 'vitest'
import { outlineChunks } from './reply-outline.js'
import { TurnStream } from './turn-stream.js'

const output = 'x'.repeat(200_000)
const turn: UIMessageChunk[] = [
  { type: 'start', messageId: 'm' },
  { type: 'start-step' },
  { type: 'reasoning-start', id: 'r' },
  { type: 'reasoning-delta', id: 'r', delta: 'thinking' },
  { type: 'reasoning-end', id: 'r' },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: 'Reading.' },
  { type: 'text-end', id: 't' },
  { type: 'tool-input-start', toolCallId: 'c1', toolName: 'Write' },
  { type: 'tool-input-available', toolCallId: 'c1', toolName: 'Write', input: { file_path: 'a.ts', content: output } },
  { type: 'tool-output-available', toolCallId: 'c1', output, preliminary: true },
  { type: 'tool-output-available', toolCallId: 'c1', output },
  { type: 'tool-input-available', toolCallId: 'c2', toolName: 'Bash', input: { command: 'ls' } },
  { type: 'tool-output-error', toolCallId: 'c2', errorText: output },
  { type: 'data-injected-input', id: 's', data: { id: 's', text: 'faster' } },
  { type: 'data-injected-input', id: 'n', data: { id: 'n', text: 'a notice', notice: true } },
]

it('keeps text, a line per tool call and what people said', () => {
  expect(outlineChunks(turn)).toEqual([
    { type: 'text-delta', id: 't', delta: 'Reading.' },
    { type: 'tool-input-available', toolCallId: 'c1', toolName: 'Write', description: 'a.ts' },
    { type: 'tool-output-available', toolCallId: 'c1' },
    { type: 'tool-input-available', toolCallId: 'c2', toolName: 'Bash', description: 'ls' },
    { type: 'tool-output-error', toolCallId: 'c2' },
    { type: 'data-steer', data: { text: 'faster' } },
  ])
})

it('is how a workflow panel attaches to a turn', async () => {
  const { turnStreamResponse } = await import('./chat-flow.js')
  const stream = new TurnStream('turn', 'm')
  for (const chunk of turn) stream.publish(chunk)
  const response = turnStreamResponse(stream, { outline: true })
  stream.publish({ type: 'text-start', id: 'u' })
  stream.publish({ type: 'text-delta', id: 'u', delta: 'Live.' })
  stream.end()
  const body = await response.text()
  expect(body.length).toBeLessThan(1_000)
  expect(body).toContain('Reading.')
  expect(body).toContain('Live.')
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import { useChatIndexState } from './useChatIndexState'

type Part = UIMessage['parts'][number]

let root: Root
let shown: ReturnType<typeof useChatIndexState>
let renders: number

function Index({ messages }: { messages: UIMessage[] }) {
  shown = useChatIndexState({ chatId: 'c1', messages, historyLoaded: true })
  renders += 1
  return null
}
const show = (...messages: UIMessage[]) => act(async () => root.render(<Index messages={messages} />))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
  renders = 0
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

const text = (value: string): Part => ({ type: 'text', text: value })
const reply = (id: string, ...parts: Part[]): UIMessage => ({ id, role: 'assistant', parts })
const question: UIMessage = { id: 'u1', role: 'user', parts: [text('hi')] }

/** A finished tool call that counts how often its output is looked at. */
function tool(toolCallId: string, output: unknown) {
  const reads = { count: 0 }
  const part = { type: 'dynamic-tool', toolName: 'Bash', toolCallId, state: 'output-available', input: {} } as const
  Object.defineProperty(part, 'output', {
    enumerable: true,
    get: () => {
      reads.count += 1
      return output
    },
  })
  return { part: part as unknown as Part, reads }
}
const launched = (taskId: string) => JSON.stringify({ status: 'async_launched', task_id: taskId })

it('looks at a finished step once, however long the reply goes on', async () => {
  const done = tool('a', 'a long output')
  await show(question, reply('r1', done.part))
  const first = done.reads.count
  expect(first).toBeGreaterThan(0)
  for (let i = 1; i <= 20; i += 1) await show(question, reply('r1', done.part, text('x'.repeat(i))))
  expect(done.reads.count).toBe(first)
})

it('finds what a step started once the step is finished', async () => {
  const running = { type: 'dynamic-tool', toolName: 'Agent', toolCallId: 'a', state: 'input-available', input: {} }
  await show(question, reply('r1', text('on it'), running as Part))
  expect(shown.backgroundTaskIds.size).toBe(0)
  await show(question, reply('r1', text('on it'), tool('a', launched('task-1')).part))
  expect([...shown.backgroundTaskIds]).toEqual(['task-1'])
})

it('keeps the last change of a reply that arrives together with the next message', async () => {
  await show(question, reply('r1', text('on it')))
  await show(
    question,
    reply('r1', text('on it'), tool('a', launched('task-1')).part),
    { ...question, id: 'u2' },
    reply('r2', tool('b', launched('task-2')).part),
  )
  expect([...shown.backgroundTaskIds].sort()).toEqual(['task-1', 'task-2'])
})

it('does not render again for text', async () => {
  await show(question, reply('r1', tool('a', launched('task-1')).part))
  const before = shown.backgroundTaskIds
  expect(before.size).toBe(1)
  renders = 0
  await show(question, reply('r1', tool('a', launched('task-1')).part, text('more')))
  expect(renders).toBe(1)
  expect(shown.backgroundTaskIds).toBe(before)
})

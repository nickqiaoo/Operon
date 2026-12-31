import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import type { ToolPartLike } from '../toolName'
import { segmentMessageParts } from './segmentParts'

const call = (toolName: string, state = 'output-available') =>
  ({ type: 'dynamic-tool', toolName, state, input: { description: 'Look around' } }) as ToolPartLike
const segments = (...parts: unknown[]) => segmentMessageParts(parts as UIMessage['parts'], new Set())

describe('sub-agent card', () => {
  it.each(['Agent', 'subagent', 'task', 'Subtask'])('keeps %s out of the work group once more follows it', (name) => {
    for (const state of ['input-available', 'output-available', 'output-error']) {
      expect(segments(call('bash'), call(name, state), call('bash'), { type: 'text', text: 'Done.' })).toEqual([
        { type: 'tool-group', partIndices: [0] },
        { type: 'single', partIndex: 1 },
        { type: 'tool-group', partIndices: [2] },
        { type: 'single', partIndex: 3 },
      ])
    }
  })
})

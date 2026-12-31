import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { isSettledPart } from './settled-part.js'

type Part = UIMessage['parts'][number]

const tool = (state: string, extra: Record<string, unknown> = {}): Part =>
  ({ type: 'dynamic-tool', toolName: 't', toolCallId: 'c', input: {}, state, ...extra }) as Part

describe('isSettledPart', () => {
  it('treats finished text, reasoning and tool results as final', () => {
    expect(isSettledPart({ type: 'text', text: 'a', state: 'done' })).toBe(true)
    expect(isSettledPart({ type: 'reasoning', text: 'a', state: 'done' })).toBe(true)
    expect(isSettledPart({ type: 'step-start' })).toBe(true)
    expect(isSettledPart(tool('output-available', { output: 1 }))).toBe(true)
    expect(isSettledPart(tool('output-error', { errorText: 'x' }))).toBe(true)
    expect(isSettledPart({ ...tool('output-denied'), type: 'tool-Read' } as Part)).toBe(true)
  })

  it('keeps anything that can still change open', () => {
    expect(isSettledPart({ type: 'text', text: 'a', state: 'streaming' })).toBe(false)
    expect(isSettledPart({ type: 'text', text: 'a' })).toBe(false)
    expect(isSettledPart(tool('input-available'))).toBe(false)
    expect(isSettledPart(tool('approval-requested'))).toBe(false)
    expect(isSettledPart(tool('output-available', { output: 1, preliminary: true }))).toBe(false)
    expect(isSettledPart({ type: 'data-injected-input', id: 'x', data: {} } as Part)).toBe(false)
  })
})

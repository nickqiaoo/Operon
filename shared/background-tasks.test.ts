import { describe, expect, it } from 'vitest'
import { lastSettledStep, transcriptAfter, withTranscriptUpdate, type SubagentStep } from './background-tasks'

const step = (toolCallId: string, state: SubagentStep['state'] = 'output-available'): SubagentStep => ({
  toolCallId,
  toolName: 'Read',
  input: {},
  state,
  ...(state === 'output-available' && { output: `out ${toolCallId}` }),
})

describe('reading a transcript in pieces', () => {
  /** What one more read of a card does, with what it got over the wire. */
  const read = (known: SubagentStep[], now: SubagentStep[], finished = false) => {
    const update = transcriptAfter({ steps: now, finished }, lastSettledStep(known))
    return { sent: update.steps.map((s) => s.toolCallId), transcript: withTranscriptUpdate(known, update) }
  }

  it('sends the steps that are new or still changing, and ends up with all of them', () => {
    let now = [step('a'), step('b', 'input-available')]
    const first = read([], now)
    expect(first).toEqual({ sent: ['a', 'b'], transcript: { steps: now, finished: false } })

    // Two calls at once: the first is still running, so both are read again.
    now = [step('a'), step('b', 'input-available'), step('c')]
    const second = read(first.transcript.steps, now)
    expect(second).toEqual({ sent: ['b', 'c'], transcript: { steps: now, finished: false } })

    now = [step('a'), step('b', 'output-error'), step('c'), step('d')]
    const third = read(second.transcript.steps, now, true)
    expect(third).toEqual({ sent: ['b', 'c', 'd'], transcript: { steps: now, finished: true } })
    // Kept, not copied: every revision in the cache shares the settled steps.
    expect(third.transcript.steps[0]).toBe(first.transcript.steps[0])

    expect(read(third.transcript.steps, now, true).sent).toEqual([])
  })

  it('reads everything from a record that no longer has the step', () => {
    const now = [step('x')]
    expect(read([step('a'), step('b')], now)).toEqual({ sent: ['x'], transcript: { steps: now, finished: false } })
  })

  it('takes all of the steps from a machine that always sends them', () => {
    const steps = [step('a'), step('b')]
    expect(withTranscriptUpdate([step('a')], { steps, finished: true })).toEqual({ steps, finished: true })
  })
})

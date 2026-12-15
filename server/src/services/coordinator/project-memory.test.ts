import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { prereadProjectMemory } from './project-memory.js'

const store = {} as Pick<CoordinatorStore, never> as CoordinatorStore

afterEach(() => { vi.useRealTimers() })

describe('prereadProjectMemory', () => {
  it('stops waiting at the budget even when the read ignores its signal, and drops the late answer', async () => {
    vi.useFakeTimers()
    let seen: AbortSignal | undefined
    let answer: (notes: { text: string; topics: string[] }) => void = () => {}
    // Never looks at the signal, like a route choice that does not listen.
    const read = vi.fn((signal: AbortSignal) => {
      seen = signal
      return new Promise<{ text: string; topics: string[] }>(done => { answer = done })
    })
    let result: string | undefined | null = null
    const pending = prereadProjectMemory(store, 7, 2_000, read).then(value => { result = value })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(result).toBeUndefined()
    expect(seen?.aborted).toBe(true)
    answer({ text: 'late notes', topics: ['late'] })
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBeUndefined()
  })

  it('injects notes that arrive in time and treats a refusal as no notes', async () => {
    const notes = await prereadProjectMemory(store, 7, 2_000, async () => ({ text: 'Use pnpm.', topics: ['tooling'] }))
    expect(notes).toBe('\n\nShared project memory:\nUse pnpm.\nTopics: tooling')
    expect(await prereadProjectMemory(store, 7, 2_000, async () => { throw new Error('revoked') })).toBeUndefined()
  })
})

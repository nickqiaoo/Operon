import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryEngine } from './engine.js'
import { memoryDb } from './memory-db.test-helper.js'
import type { FactInput } from './types.js'

const service = vi.hoisted(() => ({ engine: null as unknown }))
vi.mock('./index.js', () => ({
  MemoryService: {
    getInstance: () => {
      if (!service.engine) throw new Error('not initialised')
      return { getEngine: () => service.engine }
    },
  },
}))

const { chatMemoryPrompt, memoryOverview } = await import('./prompts.js')

let engine: MemoryEngine
beforeEach(() => {
  engine = new MemoryEngine(memoryDb())
  service.engine = engine
})

const add = (tag: string, text: string, input: Partial<FactInput> = {}) =>
  engine.addFact({ text, tags: [tag], ...input })
const url = (path: string) => ({ memory: { type: 'http' as const, url: `http://127.0.0.1:3100${path}` } })

describe('memoryOverview', () => {
  it('gives the preferences that apply and what is known about the user', async () => {
    await add('user', 'Lives in Shenzhen.')
    await add('zeta', 'Zeta is slow.')
    await add('user', 'Answer in Chinese.', { kind: 'preference' })
    await add('npm', 'Use npm.', { kind: 'preference', project: '/code/xui' })
    await add('npm', 'Use yarn.', { kind: 'preference', project: '/code/blog' })
    await add('user', 'Speaks Chinese.')
    expect(memoryOverview(engine, '/code/xui')).toBe(
      "The user's preferences:\n- #3 Answer in Chinese.\n\n" +
        'Their preferences for this project:\n- #4 Use npm.\n\n' +
        'About the user:\n- #1 Lives in Shenzhen.\n- #6 Speaks Chinese.',
    )
    const outside = memoryOverview(engine, null)
    expect(outside).toContain('Answer in Chinese.')
    expect(outside).not.toContain('Use ')
  })

  it('leaves everything else to a search, tags included', async () => {
    await add('zeta', 'Zeta is slow.')
    expect(memoryOverview(engine, null)).toBe('')
  })

  it('is empty while memory is', () => {
    expect(memoryOverview(engine, null)).toBe('')
  })
})

describe('chatMemoryPrompt', () => {
  it('comes with the memory tools, and with what is in memory', async () => {
    await add('npm', 'Use npm.', { kind: 'preference', project: '/code/my app' })
    const prompt = chatMemoryPrompt(url('/api/memory-mcp?chatId=7&project=%2Fcode%2Fmy%20app&token=t'))
    expect(prompt).toContain('memory_write')
    expect(prompt).toContain('Use npm.')
    expect(prompt).toContain('only found by searching')
    expect(chatMemoryPrompt(url('/api/memory-mcp?chatId=8&token=t'))).not.toContain('Use npm.')
  })

  it('is left out without them, for the extractor, and for a server of the user’s own', () => {
    expect(chatMemoryPrompt(undefined)).toBe('')
    expect(chatMemoryPrompt(url('/api/memory-mcp?chatId=&token=t&origin=maintenance'))).toBe('')
    expect(chatMemoryPrompt(url('/mcp'))).toBe('')
    expect(chatMemoryPrompt({ memory: { command: 'mine' } })).toBe('')
  })

  it('still explains the tools when memory cannot be read', () => {
    service.engine = null
    expect(chatMemoryPrompt(url('/api/memory-mcp'))).toContain('memory_search')
  })
})

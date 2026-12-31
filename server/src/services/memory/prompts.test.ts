import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryEngine } from './engine.js'
import { memoryDb } from './memory-db.test-helper.js'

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

async function add(page: string, text = 'x', parent?: string) {
  await engine.createPage(page, { parent })
  await engine.addFact(page, { text })
}
const url = (path: string) => ({ memory: { type: 'http' as const, url: `http://127.0.0.1:3100${path}` } })

describe('memoryOverview', () => {
  it('gives what is known about the user and the name of every page, those in a folder with it', async () => {
    await add('user', 'Lives in Shenzhen.')
    await add('zeta')
    await add('acme-voice', 'x', 'acme')
    await add('user', 'Speaks Chinese.')
    await add('acme-billing', 'x', 'acme')
    await add('mac-tunnel')
    expect(memoryOverview(engine)).toBe(
      'About the user:\n- #1 Lives in Shenzhen.\n- #4 Speaks Chinese.\n\n' +
        'Pages: acme (folder: acme-billing, acme-voice); mac-tunnel; zeta',
    )
  })

  it('stays the same when a page only gets another fact', async () => {
    await add('zeta')
    await add('acme')
    const before = memoryOverview(engine)
    await add('zeta', 'y')
    expect(memoryOverview(engine)).toBe(before)
  })

  it('is empty while memory is', () => {
    expect(memoryOverview(engine)).toBe('')
  })
})

describe('chatMemoryPrompt', () => {
  it('comes with the memory tools, and with what is in memory', async () => {
    await add('acme')
    const prompt = chatMemoryPrompt(url('/api/memory-mcp?chatId=7&token=t'))
    expect(prompt).toContain('memory_write')
    expect(prompt).toContain('acme')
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

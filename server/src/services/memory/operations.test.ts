import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryEngine } from './engine.js'
import { day, memoryDb } from './memory-db.test-helper.js'
import { dispatchMemoryTool, MEMORY_MCP_TOOLS } from './operations.js'
import * as searching from './search/hybrid.js'

let engine: MemoryEngine
beforeEach(() => {
  engine = new MemoryEngine(memoryDb())
})

const write = (args: Record<string, unknown>, source = 'chat:1') =>
  dispatchMemoryTool(engine, 'memory_write', { reason: 'The user said so', ...args }, { source })
const search = (args: Record<string, unknown>) => dispatchMemoryTool(engine, 'memory_search', args)
const history = (id: unknown) => dispatchMemoryTool(engine, 'memory_history', { id })
const facts = () => engine.listFacts({}).sort((a, b) => a.id - b.id)
/** Makes the vector search find these facts, whatever is asked. */
const nearby = (...found: { id: number; distance: number }[]) =>
  vi
    .spyOn(engine, 'findSimilarFacts')
    .mockImplementation(async () => found.map(({ id, distance }) => ({ fact: engine.getFact(id)!, distance })))

describe('memory_write', () => {
  it('writes a fact on a new page', async () => {
    const answer = await write({
      page: 'acme',
      about: 'A robot maker',
      fact: 'Acme deploys from Tokyo.',
      date: '2026-12-14',
      aliases: ['艾克米'],
    })
    expect(answer).toBe('Written: #1 acme: Acme deploys from Tokyo. (since 2026-12-14)')
    expect(facts()).toMatchObject([
      { page: 'acme', reason: 'The user said so', source: 'chat:1', since: day('2026-12-14') },
    ])
    expect(engine.getPage('acme')?.about).toBe('A robot maker')
    expect(engine.resolveSlug('艾克米')).toBe('acme')
  })

  it('writes to the page a name stands for, however it is spelled', async () => {
    await write({ page: 'Acme Corp', fact: 'Acme deploys from Tokyo.' })
    await write({ page: 'acme_corp', fact: 'Acme sells robots.' })
    expect(facts().map((fact) => fact.page)).toEqual(['Acme Corp', 'Acme Corp'])
  })

  it('says so when memory has it already', async () => {
    await write({ page: 'acme', fact: 'Acme deploys from Tokyo.' })
    expect(await write({ page: 'acme', fact: 'acme deploys from Tokyo' })).toMatch(/^Already in memory: #1 /)
    expect(facts()).toHaveLength(1)
  })

  it('asks before writing beside something close, and takes either answer', async () => {
    await write({ page: 'acme', fact: 'Voice is on by default.', date: '2026-12-01' })
    const near = nearby({ id: 1, distance: 0.05 })
    const question = await write({ page: 'acme', fact: 'Voice is off by default.' })
    expect(question).toContain('Not written yet')
    expect(question).toContain('#1 acme: Voice is on by default.')
    expect(facts()).toHaveLength(1)

    await write({ page: 'acme', fact: 'Voice is off by default.', replaces: [1], date: '2026-12-14' })
    expect(facts()).toMatchObject([{ id: 1, text: 'Voice is off by default.' }])
    expect(engine.getPast(1)).toMatchObject([{ text: 'Voice is on by default.', until: day('2026-12-14') }])

    await write({ page: 'acme', fact: 'Voice has a button.', is_new: true })
    expect(facts()).toHaveLength(2)

    near.mockRestore()
    nearby({ id: 1, distance: 0.6 })
    expect(await write({ page: 'acme', fact: 'Acme sells robots.' })).toMatch(/^Written/)
  })

  it('replaces without naming the page, and takes ids as they are shown', async () => {
    await write({ page: 'acme', fact: 'Voice is on.' })
    expect(await write({ fact: 'Voice is off.', replaces: '#1' })).toMatch(/^Written: #1 acme: .*changed once/)
    expect(await write({ fact: 'x', replaces: [7] })).toBe('Not written: there is no fact #7. Search for the right id.')
  })

  it('refuses a text too long for one fact, counting Chinese as twice as dense', async () => {
    expect(await write({ page: 'acme', fact: '记'.repeat(201) })).toContain('too long for one fact')
    expect(await write({ page: 'acme', fact: '记'.repeat(200) })).toMatch(/^Written/)
    expect(await write({ page: 'acme', fact: 'word '.repeat(60) })).toMatch(/^Written/)
    expect(await write({ page: 'acme', fact: 'word '.repeat(100) })).toContain('too long for one fact')
  })

  it('says what is wrong with the arguments', async () => {
    await expect(write({ page: 'acme' })).rejects.toThrow('fact is required')
    await expect(write({ page: 'acme', fact: 'x', reason: ' ' })).rejects.toThrow('reason is required')
    await expect(write({ fact: 'x' })).rejects.toThrow('page is required')
    await expect(write({ page: 'acme', fact: 'x', date: '2026-02-30' })).rejects.toThrow('date must be a date')
    await expect(write({ page: 'acme', fact: 'x', replaces: ['acme'] })).rejects.toThrow('must be a fact id')
    await expect(write({ page: 'user', fact: 'x', folder: 'acme' })).rejects.toThrow('is in no folder')
  })

  it('deletes a fact for good', async () => {
    await write({ page: 'acme', fact: 'Voice is on.' })
    await write({ fact: 'Voice is off.', replaces: [1] })
    expect(await write({ forget: 1 })).toBe('Forgotten, with its history: Voice is off.')
    expect(facts()).toEqual([])
    expect(await write({ forget: 1 })).toBe('There is no fact #1.')
  })
})

describe('memory_write in folders', () => {
  it('names a page after its folder, and puts a page so named in it', async () => {
    await write({ page: 'voice', folder: 'acme', fact: 'Voice is off.' })
    await write({ page: 'acme-sidebar', fact: 'The sidebar hides.' })
    expect(facts().map((fact) => fact.page)).toEqual(['acme-voice', 'acme-sidebar'])
    expect(engine.pagesIn('acme').sort()).toEqual(['acme-sidebar', 'acme-voice'])
  })

  it('does not take every page with a longer name for part of a page', async () => {
    await write({ page: 'acme', fact: 'Acme sells robots.' })
    await write({ page: 'acme-east', fact: 'Acme East is another company.' })
    expect(engine.getPage('acme-east')?.parent).toBeNull()
  })

  it('shows the pages of a folder instead of writing to it', async () => {
    await write({ page: 'voice', folder: 'acme', about: 'Speech input', fact: 'Voice is off.' })
    const answer = await write({ page: 'acme', fact: 'Acme sells robots.' })
    expect(answer).toContain('Not written: "acme" is a folder')
    expect(answer).toContain('- acme-voice: Speech input')
  })

  it('goes one level deep', async () => {
    await write({ page: 'voice', folder: 'acme', fact: 'Voice is off.' })
    await expect(write({ page: 'button', folder: 'acme-voice', fact: 'x' })).rejects.toThrow('use folder "acme"')
  })
})

describe('memory_search', () => {
  beforeEach(async () => {
    await write({ page: 'sidebar', folder: 'acme', fact: 'The sidebar shows icons.', date: '2026-11-20' })
    await write({ fact: 'It hides completely.', reason: 'Looked odd', replaces: [1], date: '2026-12-11' })
    await write({ page: 'voice', folder: 'acme', fact: 'Voice is off.', date: '2026-12-14' })
  })

  it('answers with one line a fact, and what it said before when that matched', async () => {
    expect(await search({ query: 'voice' })).toBe('#2 acme-voice: Voice is off. (since 2026-12-14)')
    expect(await search({ query: 'icons' })).toBe(
      '#1 acme-sidebar: It hides completely. (since 2026-12-11, changed once)\n' +
        '  before (2026-11-20 to 2026-12-11): The sidebar shows icons. Changed because: Looked odd',
    )
    expect(await search({ query: 'weather' })).toBe('Nothing in memory about this.')
  })

  it('says so when facts are only about the same thing, and shows three', async () => {
    const [fact] = facts()
    const hit = { fact: fact!, changes: 0, only_related: true as const }
    vi.spyOn(searching, 'memorySearch').mockResolvedValueOnce([hit, hit, hit, hit])
    const lines = (await search({ query: 'sidebar width' })).split('\n')
    expect(lines[0]).toBe('Nothing in memory answers this directly. The closest to it:')
    expect(lines).toHaveLength(4)
  })

  it('lists a folder and a page', async () => {
    expect(await search({ page: 'acme' })).toContain(
      '"acme" is a folder with these pages:\n- acme-sidebar\n- acme-voice',
    )
    expect(await search({ page: 'acme-voice' })).toContain('Voice is off.')
    expect(await search({ page: 'globex' })).toBe('There is no page "globex".')
  })

  it('searches the pages of a folder', async () => {
    await write({ page: 'globex', fact: 'Globex has voice too.' })
    expect(await search({ query: 'voice', page: 'acme' })).not.toContain('globex')
  })

  it('lists by date, the last day included', async () => {
    expect(await search({ since: '2026-12-12' })).toBe('#2 acme-voice: Voice is off. (since 2026-12-14)')
    expect(await search({ until: '2026-12-11' })).toContain('#1')
    await expect(search({ since: '2026-12-02', until: '2026-12-01' })).rejects.toThrow('must not be after')
    await expect(search({})).rejects.toThrow('query is required')
  })
})

describe('memory_history', () => {
  it('tells how a fact changed, oldest first, with the reasons', async () => {
    await write({ page: 'acme', fact: 'The sidebar shows icons.', reason: 'Saves room', date: '2026-11-20' })
    expect(await history(1)).toBe(
      '#1 acme: The sidebar shows icons. (since 2026-11-20) Because: Saves room\nIt has not changed since it was written.',
    )
    await write({ fact: 'The sidebar hides.', reason: 'Looked odd', replaces: [1], date: '2026-12-11' })
    expect(await history('#1')).toBe(
      '#1 acme: The sidebar hides. (since 2026-12-11, changed once)\nEarlier, oldest first:\n' +
        '- (2026-11-20 to 2026-12-11) The sidebar shows icons. Because: Saves room Changed because: Looked odd',
    )
    expect(await history(9)).toBe('There is no fact #9.')
  })
})

describe('MEMORY_MCP_TOOLS', () => {
  it('requires nothing by schema that only one use of a tool needs', () => {
    expect(MEMORY_MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema.required])).toEqual([
      ['memory_search', undefined],
      ['memory_history', ['id']],
      ['memory_write', undefined],
    ])
  })
})

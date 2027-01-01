import type Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryEngine } from './engine.js'
import { addProject, day, memoryDb } from './memory-db.test-helper.js'
import { dispatchMemoryTool, MEMORY_MCP_TOOLS, type MemoryToolContext } from './operations.js'
import * as searching from './search/hybrid.js'

let db: Database.Database
let engine: MemoryEngine
beforeEach(() => {
  db = memoryDb()
  engine = new MemoryEngine(db)
})

const raw = (args: Record<string, unknown>, ctx: MemoryToolContext = { source: 'chat:1' }) =>
  dispatchMemoryTool(engine, 'memory_write', args, ctx)
/** Write a fact about acme, unless told otherwise. */
const write = (args: Record<string, unknown>, ctx?: MemoryToolContext) =>
  raw({ kind: 'fact', reason: 'The user said so', tags: ['acme'], ...args }, ctx)
const prefer = (args: Record<string, unknown>, ctx?: MemoryToolContext) =>
  raw({ kind: 'preference', reason: 'The user said so', ...args }, ctx)
/** A conversation of this day, read afterwards. */
const on = (date: string): MemoryToolContext => ({ source: 'chat:1', learnedAt: day(date) })
const search = (args: Record<string, unknown>) => dispatchMemoryTool(engine, 'memory_search', args)
const history = (id: unknown) => dispatchMemoryTool(engine, 'memory_history', { id })
const facts = () => engine.listFacts({}).sort((a, b) => a.id - b.id)
/** Makes the vector search find these facts, whatever is asked. */
const nearby = (...found: { id: number; distance: number }[]) =>
  vi
    .spyOn(engine, 'findSimilarFacts')
    .mockImplementation(async () => found.map(({ id, distance }) => ({ fact: engine.getFact(id)!, distance })))

describe('memory_write', () => {
  it('does not speak of a history when only the kind changes', async () => {
    await write({ text: 'Answer in Chinese.' }, on('2026-12-14'))
    const answer = await prefer({ text: 'Answer in Chinese.', scope: 'everywhere', replaces: [1] })
    expect(answer).toBe('Updated: #1 preference, everywhere: Answer in Chinese. (noted 2026-12-14)')
    expect(engine.getPast(1)).toEqual([])
  })

  it('saves a fact at once, with its tags and where it came from', async () => {
    const answer = await write({ text: 'Acme deploys from Tokyo.', tags: ['Acme', 'release'] }, on('2026-12-14'))
    expect(answer).toBe('Saved: #1 Acme, release: Acme deploys from Tokyo. (noted 2026-12-14)')
    expect(facts()).toMatchObject([
      {
        kind: 'fact',
        tags: ['Acme', 'release'],
        reason: 'The user said so',
        source: 'chat:1',
        learned_at: day('2026-12-14'),
      },
    ])
  })

  it('needs no tags', async () => {
    expect(await write({ text: 'Acme deploys from Tokyo.', tags: undefined })).toMatch(
      /^Saved: #1 Acme deploys from Tokyo\. /,
    )
  })

  it('says so when memory has it already', async () => {
    await write({ text: 'Acme deploys from Tokyo.' })
    expect(await write({ text: 'acme deploys from Tokyo', tags: ['tokyo'] })).toMatch(/^Already in memory: #1 /)
    expect(facts()).toHaveLength(1)
  })

  it('shows what is close after saving, and takes the place of it with one short call', async () => {
    await write({ text: 'Voice is on by default.', reason: 'New users find it' }, on('2026-12-01'))
    nearby({ id: 1, distance: 0.05 })
    const answer = await write({ text: 'Voice is off by default.' }, on('2026-12-14'))
    expect(answer).toContain('Saved: #2 acme: Voice is off by default.')
    expect(answer).toContain('#1 acme: Voice is on by default. (noted 2026-12-01) Because: New users find it')
    expect(answer).toContain('id: 2 and replaces: [its id]')
    expect(answer).not.toContain('was said before')
    expect(facts()).toHaveLength(2)

    const replaced = await raw({ id: 2, replaces: [1] })
    expect(replaced).toContain('Replaced: #2 acme: Voice is off by default. (noted 2026-12-14, changed once)')
    expect(replaced).toContain('- Voice is on by default.')
    expect(facts()).toMatchObject([{ id: 2, text: 'Voice is off by default.' }])
    expect(engine.getPast(2)).toMatchObject([{ id: 1, replaced_at: day('2026-12-14') }])
  })

  it('lets what was said later stand when it reads an older conversation, and says so', async () => {
    await write({ text: 'The city is Chengdu.' }, on('2026-12-20'))
    nearby({ id: 1, distance: 0.05 })
    const answer = await write({ text: 'The city is Wuhan.' }, on('2026-12-10'))
    expect(answer).toContain('What you wrote was said before #1. If it no longer holds because of that')
    const kept = 'something that was said later, which still holds: #1 acme: The city is Chengdu. (noted 2026-12-20'
    expect(await raw({ id: 2, replaces: [1] }, on('2026-12-10'))).toContain(kept)
    expect(await write({ text: 'The city is Hangzhou.', replaces: [1] }, on('2026-12-01'))).toContain(kept)
    expect(await write({ text: 'The city is Wuhan.' }, on('2026-12-10'))).toContain(kept)
    expect(facts()).toMatchObject([{ id: 1, text: 'The city is Chengdu.' }])
    expect(engine.getPast(1)).toHaveLength(2)
  })

  it('says nothing about what is only somewhat near', async () => {
    await write({ text: 'Voice is on.' })
    nearby({ id: 1, distance: 0.6 })
    expect(await write({ text: 'Acme sells robots.' })).not.toContain('Close to it')
  })

  it('replaces in the first call when the old id is known, and takes ids as they are shown', async () => {
    await write({ text: 'Voice is on.' })
    expect(await write({ text: 'Voice is off.', replaces: '#1' })).toMatch(/^Replaced: #2 acme: .*changed once/)
    expect(await write({ text: 'x', replaces: [7] })).toBe(
      'Nothing changed: there is no fact #7. Search for the right id.',
    )
    expect(await raw({ id: 9, replaces: [1] })).toContain('no fact #9')
    expect(facts()).toHaveLength(1)
  })

  it('refuses a text too long for one fact, counting Chinese as twice as dense', async () => {
    expect(await write({ text: '记'.repeat(201) })).toContain('too long for one fact')
    expect(await write({ text: '记'.repeat(200) })).toMatch(/^Saved/)
    expect(await write({ text: 'word '.repeat(60) })).toMatch(/^Saved/)
    expect(await write({ text: 'word '.repeat(100) })).toContain('too long for one fact')
  })

  it('says what is wrong with the arguments', async () => {
    await expect(write({})).rejects.toThrow('text is required')
    await expect(write({ text: 'x', reason: ' ' })).rejects.toThrow('reason is required')
    await expect(write({ text: 'x', kind: undefined })).rejects.toThrow('kind is required')
    await expect(write({ text: 'x', tags: 'acme' })).rejects.toThrow('tags must be an array')
    await expect(write({ text: 'x', replaces: ['acme'] })).rejects.toThrow('must be a fact id')
    await write({ text: 'y' })
    await expect(write({ id: 1, text: 'x', replaces: [1] })).rejects.toThrow('id goes with replaces alone')
    await expect(raw({ id: 1 })).rejects.toThrow('replaces is required')
  })

  it('deletes a fact for good', async () => {
    await write({ text: 'Voice is on.' })
    await write({ text: 'Voice is off.', replaces: [1] })
    expect(await raw({ forget: 1 })).toBe('Forgotten, with its history: Voice is off.')
    expect(facts()).toEqual([])
    expect(await raw({ forget: 1 })).toBe('There is no fact #1.')
  })
})

describe('memory_write of a preference', () => {
  let xui: string
  beforeEach(() => {
    xui = addProject(db, 'xui')
    addProject(db, 'My Blog')
  })

  it('goes to everywhere, this project or a named one', async () => {
    const ctx = { project: xui }
    expect(await prefer({ text: 'Answer in Chinese.', scope: 'everywhere' }, ctx)).toMatch(
      /^Saved: #1 preference, everywhere: Answer in Chinese\. /,
    )
    expect(await prefer({ text: 'Use npm.', scope: 'this project' }, ctx)).toContain('preference, project xui: Use npm')
    await prefer({ text: 'Write short posts.', scope: 'my-blog' }, ctx)
    expect(facts().map((fact) => fact.project?.name ?? null)).toEqual([null, 'xui', 'My Blog'])
  })

  it('is not saved while it is unclear where it applies, and says what can be chosen', async () => {
    expect(await prefer({ text: 'Use npm.' }, { project: xui })).toBe(
      'Not written: a preference needs a scope. scope can be "everywhere", "this project", "My Blog", "xui".',
    )
    expect(await prefer({ text: 'Use npm.', scope: 'xiu' })).toContain('there is no project "xiu"')
    const outside = await prefer({ text: 'Use npm.', scope: 'this project' })
    expect(outside).toContain('this conversation is not in a project')
    expect(outside).not.toContain('"this project"')
    expect(facts()).toEqual([])
  })

  it('becomes a fact when the user drops it', async () => {
    await prefer({ text: 'Use pnpm.', scope: 'everywhere' })
    await write({ text: 'The user no longer asks for pnpm.', replaces: [1] })
    expect(facts()).toMatchObject([{ id: 2, kind: 'fact' }])
    expect(await history(1)).toContain('Use pnpm.')
  })
})

describe('memory_search', () => {
  beforeEach(async () => {
    await write({ text: 'The sidebar shows icons.', reason: 'Saves room', tags: ['acme', 'sidebar'] }, on('2026-11-20'))
    await write({ text: 'It hides completely.', reason: 'Looked odd', tags: [], replaces: [1] }, on('2026-12-11'))
    await write({ text: 'Voice is off.', reason: 'Rarely used', tags: ['acme', 'voice'] }, on('2026-12-14'))
  })

  it('answers with one line a fact and why, and what it said before when that matched', async () => {
    expect(await search({ query: 'voice' })).toBe(
      '#3 acme, voice: Voice is off. (noted 2026-12-14) Because: Rarely used',
    )
    expect(await search({ query: 'icons' })).toBe(
      '#2 acme, sidebar: It hides completely. (noted 2026-12-11, changed once) Because: Looked odd\n' +
        '  before (noted 2026-11-20): The sidebar shows icons. Changed 2026-12-11 because: Looked odd',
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

  it('lists what has a tag, and searches in it', async () => {
    await write({ text: 'Globex has voice too.', tags: ['globex', 'voice'] })
    expect((await search({ tag: 'Voice' })).split('\n')).toHaveLength(2)
    expect(await search({ query: 'voice', tag: 'acme' })).not.toContain('Globex')
    expect(await search({ tag: 'initech' })).toBe('There is no tag "initech". Search for it with a query.')
  })

  it('stops a long listing, and says so', async () => {
    for (let i = 0; i < 40; i++) await write({ text: `Robot ${i} is red.` })
    const lines = (await search({ tag: 'acme' })).split('\n')
    expect(lines).toHaveLength(41)
    expect(lines.at(-1)).toBe('These are the newest 40. Add a query to find others.')
  })

  it('lists by date, the last day included', async () => {
    expect(await search({ since: '2026-12-12' })).toMatch(/^#3 acme, voice: Voice is off\. [^\n]*$/)
    expect(await search({ until: '2026-12-11' })).toMatch(/^#2 [^\n]*$/)
    expect(await search({ until: '2026-12-10' })).toMatch(/^#2 .*\n {2}before \(noted 2026-11-20\)/)
    await expect(search({ since: '2026-02-30' })).rejects.toThrow('since must be a date')
    await expect(search({ since: '2026-12-02', until: '2026-12-01' })).rejects.toThrow('must not be after')
    await expect(search({})).rejects.toThrow('query is required')
  })
})

describe('memory_history', () => {
  it('tells how a fact changed, oldest first, with what took the place of what and why', async () => {
    await write({ text: 'The sidebar shows icons.', reason: 'Saves room' }, on('2026-11-20'))
    expect(await history(1)).toBe(
      '#1 acme: The sidebar shows icons. (noted 2026-11-20) Because: Saves room\nIt has not changed since it was written.',
    )
    await write({ text: 'The sidebar hides.', reason: 'Looked odd', replaces: [1] }, on('2026-12-11'))
    await write({ text: 'The sidebar is gone.', reason: 'Never used', replaces: [2] }, on('2026-12-15'))
    const told =
      '#3 acme: The sidebar is gone. (noted 2026-12-15, changed 2 times)\nEarlier, oldest first:\n' +
      '- #1 (noted 2026-11-20): The sidebar shows icons. Because: Saves room' +
      ' Replaced 2026-12-11 by #2 because: Looked odd\n' +
      '- #2 (noted 2026-12-11): The sidebar hides. Replaced 2026-12-15 by #3 because: Never used'
    expect(await history('#3')).toBe(told)
    expect(await history(1)).toBe(told)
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

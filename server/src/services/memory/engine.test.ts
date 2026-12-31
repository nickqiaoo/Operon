import type Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryEngine, MemoryFactNotFoundError, normalizeSlugKey } from './engine.js'
import { day, memoryDb } from './memory-db.test-helper.js'

let db: Database.Database
let engine: MemoryEngine

beforeEach(() => {
  db = memoryDb()
  engine = new MemoryEngine(db)
})

async function add(page: string, text: string, input: { reason?: string; since?: number; source?: string } = {}) {
  await engine.createPage(page)
  return (await engine.addFact(page, { text, ...input })).fact
}
const slugs = () =>
  engine
    .listPages()
    .map((page) => page.slug)
    .sort()
const texts = (page: string) => engine.listPageFacts(page).map((fact) => fact.text)
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

describe('normalizeSlugKey', () => {
  it('is the same for a name in other case, spacing and punctuation', () => {
    for (const name of ['Alice Smith', 'alice_smith', '  Alice—Smith! ']) {
      expect(normalizeSlugKey(name)).toBe('alice-smith')
    }
    expect(normalizeSlugKey('david-liu-meta')).not.toBe(normalizeSlugKey('david-liu-crustdata'))
  })

  it('keeps letters of every script', () => {
    expect(normalizeSlugKey('  大卫! ')).toBe('大卫')
  })
})

describe('page names', () => {
  it('finds a page by its slug, another spelling, and a recorded name', async () => {
    await engine.createPage('Acme Corp')
    engine.recordAlias('艾克米', 'Acme Corp')
    for (const name of ['Acme Corp', 'acme-corp', 'acme_corp', '艾克米']) {
      expect(engine.resolveSlug(name)).toBe('Acme Corp')
    }
    expect(engine.resolveSlug('acme')).toBeNull()
    expect(engine.resolveSlug('…')).toBeNull()
  })

  it('leaves a name to the page that has it', async () => {
    await engine.createPage('acme')
    await engine.createPage('globex')
    engine.recordAlias('acme', 'globex')
    engine.recordAlias('nick', 'acme')
    engine.recordAlias('nick', 'globex')
    expect(engine.resolveSlug('acme')).toBe('acme')
    expect(engine.resolveSlug('nick')).toBe('acme')
  })

  it('forgets the names of a deleted page', async () => {
    await engine.createPage('david-liu')
    engine.recordAlias('大卫', 'david-liu')
    engine.deletePage('david-liu')
    expect(engine.resolveSlug('大卫')).toBeNull()
  })
})

describe('folders', () => {
  it('makes the folder with the first page in it', async () => {
    await engine.createPage('acme-voice', { about: 'Speech input', parent: 'acme' })
    expect(engine.getPage('acme-voice')).toMatchObject({ about: 'Speech input', parent: 'acme' })
    expect(engine.pagesIn('acme')).toEqual(['acme-voice'])
  })

  it('moves the facts of a page that becomes a folder to a page inside it', async () => {
    const fact = await add('acme', 'Acme builds robots.')
    await engine.createPage('acme-voice', { parent: 'acme' })
    expect(engine.countFacts('acme')).toBe(0)
    expect(engine.getFact(fact.id)?.page).toBe('acme-general')
    expect(engine.pagesIn('acme').sort()).toEqual(['acme-general', 'acme-voice'])
  })

  it('goes when its last page does', async () => {
    const fact = await add('other', 'Other.')
    await engine.createPage('acme-voice', { parent: 'acme' })
    const { fact: voice } = await engine.addFact('acme-voice', { text: 'Voice is off.' })
    engine.deleteFact(voice.id)
    expect(slugs()).toEqual(['other'])
    engine.deleteFact(fact.id)
    expect(slugs()).toEqual([])
  })

  it('leaves its pages behind when it is deleted', async () => {
    await engine.createPage('acme-voice', { parent: 'acme' })
    engine.deletePage('acme')
    expect(engine.getPage('acme-voice')?.parent).toBeNull()
  })
})

describe('facts', () => {
  it('keeps one fact when the same words are written again', async () => {
    const first = await add('acme', 'Voice 默认关闭。')
    const again = await engine.addFact('acme', { text: 'voice默认关闭' })
    expect(again).toMatchObject({ added: false, fact: { id: first.id } })
  })

  it('turns what a fact said into its past', async () => {
    const fact = await add('acme', 'The sidebar shows icons.', { reason: 'Saves room', since: day('2026-11-20') })
    const changed = await engine.replaceFacts([fact.id], {
      text: 'The sidebar hides completely.',
      reason: 'The icons looked odd',
      since: day('2026-12-11'),
      source: 'chat:7',
    })
    expect(changed).toMatchObject({ id: fact.id, text: 'The sidebar hides completely.', source: 'chat:7' })
    await engine.replaceFacts([fact.id], { text: 'The sidebar never hides.', reason: 'Lost it' })
    expect(engine.getPast(fact.id)).toMatchObject([
      {
        text: 'The sidebar shows icons.',
        reason: 'Saves room',
        since: day('2026-11-20'),
        until: day('2026-12-11'),
        replaced_because: 'The icons looked odd',
      },
      { text: 'The sidebar hides completely.', since: day('2026-12-11'), until: null, replaced_because: 'Lost it' },
    ])
    expect(engine.countChanges([fact.id])).toEqual(new Map([[fact.id, 2]]))
  })

  it('joins several facts into the first, with the past of all', async () => {
    const a = await add('acme', 'Voice needs a chat.', { since: day('2026-12-01') })
    const b = await add('globex', 'Voice starts by hand.', { since: day('2026-12-02') })
    await engine.replaceFacts([b.id], { text: 'Voice starts with a click.', since: day('2026-12-03') })
    const joined = await engine.replaceFacts([a.id, b.id], { text: 'Voice starts by itself.' })
    expect(joined).toMatchObject({ id: a.id, page: 'acme' })
    expect(engine.getPast(a.id).map((past) => past.text)).toEqual([
      'Voice needs a chat.',
      'Voice starts by hand.',
      'Voice starts with a click.',
    ])
    expect(engine.getFact(b.id)).toBeNull()
    expect(slugs()).toEqual(['acme'])
  })

  it('only moves a fact whose words stay the same', async () => {
    const fact = await add('acme', 'Voice is off.', { reason: 'Rarely used', since: day('2026-12-14') })
    await engine.createPage('acme-voice')
    const moved = await engine.replaceFacts([fact.id], { text: 'Voice is off.' }, 'acme-voice')
    expect(moved).toMatchObject({ page: 'acme-voice', reason: 'Rarely used', since: day('2026-12-14') })
    expect(engine.getPast(fact.id)).toEqual([])
    expect(slugs()).toEqual(['acme-voice'])
  })

  it('changes nothing when one of the facts to replace is gone', async () => {
    const fact = await add('acme', 'Voice is off.')
    await expect(engine.replaceFacts([fact.id, 99], { text: 'Voice is on.' })).rejects.toThrow(MemoryFactNotFoundError)
    expect(texts('acme')).toEqual(['Voice is off.'])
  })

  it('leaves no trace of a deleted fact', async () => {
    const fact = await add('acme', 'The token is hunter2.')
    await engine.replaceFacts([fact.id], { text: 'The token is hunter3.' })
    expect(engine.deleteFact(fact.id)).toBe(true)
    for (const table of ['memory_fact', 'memory_fact_past', 'memory_fact_fts', 'memory_fact_past_fts', 'memory_page']) {
      expect(count(table)).toBe(0)
    }
  })

  it('never gives the id of a deleted fact to another', async () => {
    const first = await add('acme', 'One.')
    engine.deleteFact(first.id)
    expect((await add('acme', 'Two.')).id).toBeGreaterThan(first.id)
  })
})

describe('searchText', () => {
  it('finds facts by what they say, by their page and folder, and by other names of the page', async () => {
    await engine.createPage('acme-voice', { parent: 'acme' })
    const { fact } = await engine.addFact('acme-voice', { text: '语音按钮默认关闭。' })
    engine.recordAlias('dictation', 'acme-voice')
    for (const query of ['语音', 'acme', 'dictation']) {
      expect(engine.searchText(query, 5).now).toEqual([{ fact_id: fact.id }])
    }
    expect(engine.searchText('sidebar', 5)).toEqual({ now: [], past: [] })
  })

  it('finds a fact by what it said before and why that changed', async () => {
    const fact = await add('acme', 'The sidebar shows icons.')
    await engine.replaceFacts([fact.id], { text: 'It hides completely.', reason: 'Looked odd' })
    const [past] = engine.getPast(fact.id)
    for (const query of ['icons', 'odd']) {
      expect(engine.searchText(query, 5)).toEqual({ now: [], past: [{ fact_id: fact.id, past_id: past!.id }] })
    }
  })

  it('applies a date filter to the statement that matched', async () => {
    const fact = await add('acme', 'The sidebar shows icons.', { since: day('2026-11-20') })
    await engine.replaceFacts([fact.id], { text: 'The sidebar hides.', since: day('2026-12-11') })
    const november = { since: day('2026-11-01'), until: day('2026-11-30') }
    expect(engine.searchText('sidebar', 5, november)).toMatchObject({ now: [], past: [{ fact_id: fact.id }] })
  })

  it('is filled for rows a migration made', async () => {
    const fact = await add('acme', 'Acme builds robots.')
    db.exec('DELETE FROM memory_fact_fts')
    expect(new MemoryEngine(db).searchText('robots', 5).now).toEqual([{ fact_id: fact.id }])
  })
})

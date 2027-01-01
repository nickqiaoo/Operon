import type Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryEngine, MemoryFactNotFoundError, nameKey } from './engine.js'
import { addProject, day, memoryDb } from './memory-db.test-helper.js'
import type { FactInput } from './types.js'

let db: Database.Database
let engine: MemoryEngine

beforeEach(() => {
  db = memoryDb()
  engine = new MemoryEngine(db)
})

/** Add a fact with these tags, "acme, voice" being two. */
async function add(tags: string, text: string, input: Partial<FactInput> = {}) {
  return (await engine.addFact({ text, tags: tags.split(', '), ...input })).fact
}
const names = () => engine.listTags().map((tag) => tag.name)
const texts = () => engine.listFacts({}).map((fact) => fact.text)
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

describe('nameKey', () => {
  it('is the same for a name in other case, spacing and punctuation', () => {
    for (const name of ['Alice Smith', 'alice_smith', '  Alice—Smith! ']) expect(nameKey(name)).toBe('alice-smith')
    expect(nameKey('operon')).not.toBe(nameKey('operon-agents'))
  })

  it('keeps letters of every script', () => {
    expect(nameKey('  大卫! ')).toBe('大卫')
  })
})

describe('tags', () => {
  it('are kept in the order given', async () => {
    const fact = await add('operon, voice', 'Voice is off.')
    expect(fact.tags).toEqual(['operon', 'voice'])
    await add('operon', 'Operon is an app.')
    expect(engine.listTags()).toMatchObject([
      { name: 'operon', facts: 2 },
      { name: 'voice', facts: 1 },
    ])
  })

  it('are the same however they are spelled', async () => {
    await add('MacBook Air', 'The Air is slow.')
    await add('macbook_air', 'The Air is old.')
    expect(engine.listTags()).toMatchObject([{ name: 'MacBook Air', facts: 2 }])
    expect(engine.findTag('macbook-air')?.name).toBe('MacBook Air')
    expect(engine.findTag('mac')).toBeNull()
    expect(engine.findTag('…')).toBeNull()
  })

  it('may be left out, and stay as they are when a change leaves them out', async () => {
    const { fact } = await engine.addFact({ text: 'Voice is off.' })
    expect(fact.tags).toEqual([])
    const tagged = await engine.replaceFacts([fact.id], { text: 'Voice is off.', tags: ['voice'] })
    expect(tagged.tags).toEqual(['voice'])
    expect((await engine.replaceFacts([fact.id], { text: 'Voice is on.' })).tags).toEqual(['voice'])
  })

  it('go with the last fact that has them', async () => {
    const fact = await add('acme, voice', 'Voice is off.')
    await add('acme', 'Acme builds robots.')
    engine.deleteFact(fact.id)
    expect(names()).toEqual(['acme'])
  })
})

describe('projects', () => {
  it('tells a preference apart by the project it is for', async () => {
    const xui = addProject(db, 'xui')
    const everywhere = await add('npm', 'Use npm.', { kind: 'preference' })
    const here = await add('npm', 'Use npm.', { kind: 'preference', project: xui })
    expect(here.id).not.toBe(everywhere.id)
    expect(here.project).toEqual({ name: 'xui', path: xui })
    expect(engine.listFacts({ kind: 'preference', project: null }).map((fact) => fact.id)).toEqual([everywhere.id])
    expect(engine.listFacts({ kind: 'preference', project: xui }).map((fact) => fact.id)).toEqual([here.id])
  })

  it('keeps a preference for a project that left the list, for when it comes back', async () => {
    const xui = addProject(db, 'My App', '/code/my-app')
    await add('npm', 'Use npm.', { kind: 'preference', project: xui })
    db.exec('DELETE FROM projects')
    expect(engine.listFacts({ project: xui })[0]?.project).toEqual({ name: 'my-app', path: xui })
  })

  it('finds the project a chat works in', () => {
    const path = addProject(db, 'xui')
    db.exec(`
      INSERT INTO workspaces (id, project_id, name, branch_name, worktree_path, created_at, updated_at)
        VALUES (5, 1, 'fix', 'fix', '/worktrees/fix', 1, 1);
      INSERT INTO chats (id, workspace_id, title, updated_at) VALUES (7, 5, 'a', 1), (8, NULL, 'b', 1);`)
    expect(engine.projectOfChat(7)).toBe(path)
    expect(engine.projectOfChat(8)).toBeNull()
  })
})

describe('facts', () => {
  it('keeps one fact when the same words are written again, whatever the tags', async () => {
    const first = await add('acme', 'Voice 默认关闭。')
    const again = await engine.addFact({ text: 'voice默认关闭', tags: ['voice'] })
    expect(again).toMatchObject({ added: false, fact: { id: first.id } })
  })

  it('links what a fact said before to what took its place', async () => {
    const icons = await add('acme', 'The sidebar shows icons.', { reason: 'Saves room', learned_at: day('2026-11-20') })
    const hidden = await engine.replaceFacts([icons.id], {
      text: 'The sidebar hides completely.',
      reason: 'The icons looked odd',
      learned_at: day('2026-12-11'),
      source: 'chat:7',
    })
    expect(hidden).toMatchObject({ text: 'The sidebar hides completely.', tags: ['acme'], source: 'chat:7' })
    expect(hidden.id).not.toBe(icons.id)
    const again = await engine.replaceFacts([hidden.id], {
      text: 'The sidebar shows icons.',
      learned_at: day('2026-12-20'),
    })
    expect(engine.getPast(again.id)).toMatchObject([
      {
        id: icons.id,
        text: 'The sidebar shows icons.',
        reason: 'Saves room',
        learned_at: day('2026-11-20'),
        replaced_by: hidden.id,
        replaced_at: day('2026-12-11'),
        replaced_because: 'The icons looked odd',
      },
      { id: hidden.id, replaced_by: again.id, replaced_at: day('2026-12-20'), replaced_because: null },
    ])
    expect(engine.countChanges([again.id])).toEqual(new Map([[again.id, 2]]))
    expect(texts()).toEqual(['The sidebar shows icons.'])
  })

  it('takes now for what is written without a time', async () => {
    const before = Date.now()
    const fact = await add('acme', 'Voice is on.')
    expect(fact.learned_at).toBeGreaterThanOrEqual(before)
    expect(fact.learned_at).toBeLessThanOrEqual(Date.now())
  })

  it('leads from the id of what was replaced to what holds now', async () => {
    const first = await add('acme', 'Voice is on.')
    const second = await engine.replaceFacts([first.id], { text: 'Voice is off.' })
    const third = await engine.replaceFacts([first.id], { text: 'Voice is gone.' })
    expect(engine.getFact(first.id)?.id).toBe(third.id)
    expect(engine.getPast(third.id).map((past) => past.replaced_by)).toEqual([second.id, third.id])
  })

  it('tells of several facts that one took the place of why each changed', async () => {
    const a = await add('acme', 'Backups run at home.', { reason: 'Cheap', learned_at: day('2026-12-01') })
    const b = await add('globex', 'Backups are kept a week.', { reason: 'Small disk', learned_at: day('2026-12-05') })
    const joined = await engine.replaceFacts([b.id, a.id], {
      text: 'Backups go to the cloud for a month.',
      reason: 'The disk died',
      learned_at: day('2026-12-10'),
    })
    expect(joined.tags).toEqual(['globex'])
    expect(engine.getPast(joined.id)).toMatchObject([
      { id: a.id, replaced_by: joined.id, replaced_because: 'The disk died' },
      { id: b.id, replaced_by: joined.id, replaced_because: 'The disk died' },
    ])
    expect(names()).toEqual(['globex'])
  })

  it('keeps what was said last when an older conversation is read after it', async () => {
    const first = await add('acme', 'The city is Hangzhou.', { learned_at: day('2026-12-01') })
    const last = await engine.replaceFacts([first.id], {
      text: 'The city is Chengdu.',
      learned_at: day('2026-12-20'),
    })
    const wuhan = { text: 'The city is Wuhan.', tags: ['travel'], learned_at: day('2026-12-10') }
    expect(await engine.replaceFacts([last.id], wuhan)).toMatchObject({ id: last.id, tags: ['acme'] })
    expect(texts()).toEqual(['The city is Chengdu.'])
    expect(engine.getPast(last.id).map((past) => [past.text, past.replaced_by])).toEqual([
      ['The city is Hangzhou.', last.id],
      ['The city is Wuhan.', last.id],
    ])
    expect(names()).toEqual(['acme'])
  })

  it('does the same for a fact that was written first and then compared', async () => {
    const last = await add('acme', 'The city is Chengdu.', { learned_at: day('2026-12-20') })
    const late = await add('acme', 'The city is Wuhan.', { learned_at: day('2026-12-10') })
    expect(await engine.replaceWithFact([last.id], late.id)).toMatchObject({ id: last.id })
    expect(texts()).toEqual(['The city is Chengdu.'])
  })

  it('does not take up again what has been replaced since it was said', async () => {
    const hangzhou = { text: 'The city is Hangzhou.', learned_at: day('2026-12-01') }
    const { fact: first } = await engine.addFact(hangzhou)
    const last = await engine.replaceFacts([first.id], { text: 'The city is Chengdu.', learned_at: day('2026-12-20') })
    expect(await engine.addFact(hangzhou)).toMatchObject({ added: false, fact: { id: last.id } })
    expect(count('memory_fact')).toBe(2)
    // Said after that, it is a change back.
    expect(await engine.addFact({ text: hangzhou.text })).toMatchObject({ added: true })
  })

  it('goes by the order of writing within one moment', async () => {
    const at = { learned_at: day('2026-12-01') }
    let fact = await add('acme', 'v1', at)
    for (const text of ['v2', 'v3']) fact = await engine.replaceFacts([fact.id], { text, ...at })
    expect(texts()).toEqual(['v3'])
    expect(engine.getPast(fact.id).map((past) => past.text)).toEqual(['v1', 'v2'])
  })

  it('lets a fact just written take the place of an older one', async () => {
    const old = await add('macbook-air', 'The Air checks releases.', { learned_at: day('2026-12-03') })
    const written = await add('acme, release', 'CI checks releases.', {
      reason: 'The Air is slow',
      learned_at: day('2026-12-12'),
    })
    expect(await engine.replaceWithFact([old.id], written.id)).toMatchObject({
      id: written.id,
      reason: 'The Air is slow',
      tags: ['acme', 'release'],
    })
    expect(texts()).toEqual(['CI checks releases.'])
    expect(engine.getPast(written.id)).toMatchObject([{ id: old.id, replaced_by: written.id }])
    expect(names()).toEqual(['acme', 'release'])
    // The same call again has nothing left to do.
    expect(await engine.replaceWithFact([old.id], written.id)).toMatchObject({ id: written.id })
    expect(engine.getPast(written.id)).toHaveLength(1)
  })

  it('turns a dropped preference into a fact', async () => {
    const wish = await add('npm', 'Use pnpm.', { kind: 'preference', project: addProject(db, 'xui') })
    const dropped = await engine.replaceFacts([wish.id], { text: 'pnpm is no longer asked for.', kind: 'fact' })
    expect(dropped).toMatchObject({ kind: 'fact', project: null, tags: ['npm'] })
    expect(engine.listFacts({ kind: 'preference' })).toEqual([])
  })

  it('changes the rest of a fact whose words stay the same without adding to its past', async () => {
    const fact = await add('acme', 'Voice is off.', { reason: 'Rarely used', learned_at: day('2026-12-14') })
    const moved = await engine.replaceFacts([fact.id], { text: 'Voice is off.', tags: ['voice'] })
    expect(moved).toMatchObject({
      id: fact.id,
      tags: ['voice'],
      reason: 'Rarely used',
      learned_at: day('2026-12-14'),
    })
    expect(engine.getPast(fact.id)).toEqual([])
    expect(names()).toEqual(['voice'])
  })

  it('takes what memory says already for the new statement, as of when it was said again', async () => {
    const off = await add('acme', 'Voice is off.', { learned_at: day('2026-12-01') })
    const on = await add('acme', 'Voice is on.', { learned_at: day('2026-12-05') })
    const again = await engine.replaceFacts([on.id], { text: 'Voice is off.', learned_at: day('2026-12-09') })
    expect(again).toMatchObject({ id: off.id, learned_at: day('2026-12-09') })
    expect(texts()).toEqual(['Voice is off.'])
  })

  it('changes nothing when one of the facts to replace is gone', async () => {
    const fact = await add('acme', 'Voice is off.')
    await expect(engine.replaceFacts([fact.id, 99], { text: 'Voice is on.' })).rejects.toThrow(MemoryFactNotFoundError)
    await expect(engine.replaceWithFact([fact.id], 99)).rejects.toThrow(MemoryFactNotFoundError)
    expect(texts()).toEqual(['Voice is off.'])
  })

  it('leaves no trace of a deleted fact', async () => {
    const fact = await add('acme', 'The token is hunter2.')
    await engine.replaceFacts([fact.id], { text: 'The token is hunter3.' })
    expect(engine.deleteFact(fact.id)).toBe(true)
    expect(engine.deleteFact(fact.id)).toBe(false)
    for (const table of ['memory_fact', 'memory_fact_fts', 'memory_fact_tag', 'memory_tag']) {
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
  it('finds facts by what they say, not by their tags', async () => {
    const fact = await add('acme, voice', '语音按钮默认关闭。')
    expect(engine.searchText('语音', 5)).toEqual([{ id: fact.id, fact_id: fact.id }])
    expect(engine.searchText('acme', 5)).toEqual([])
  })

  it('finds a fact by what it said before and why that changed', async () => {
    const before = await add('acme', 'The sidebar shows icons.')
    const now = await engine.replaceFacts([before.id], { text: 'It hides completely.', reason: 'Looked odd' })
    for (const query of ['icons', 'odd']) {
      expect(engine.searchText(query, 5)).toEqual([{ id: before.id, fact_id: now.id }])
    }
  })

  it('applies the time to the statement that matched, and the rest to what holds now', async () => {
    const before = await add('acme', 'The sidebar shows icons.', { learned_at: day('2026-11-20') })
    await add('globex', 'Globex has a sidebar.')
    const now = await engine.replaceFacts([before.id], { text: 'The sidebar hides.', learned_at: day('2026-12-11') })
    const november = { since: day('2026-11-01'), until: day('2026-11-30') }
    expect(engine.searchText('sidebar', 5, november)).toEqual([{ id: before.id, fact_id: now.id }])
    const acme = { tag: engine.findTag('acme')!.id }
    expect(
      engine
        .searchText('sidebar', 5, acme)
        .map((hit) => hit.id)
        .sort(),
    ).toEqual([before.id, now.id])
  })

  it('is filled for rows a migration made', async () => {
    const fact = await add('acme', 'Acme builds robots.')
    db.exec('DELETE FROM memory_fact_fts')
    expect(new MemoryEngine(db).searchText('robots', 5)).toEqual([{ id: fact.id, fact_id: fact.id }])
  })
})

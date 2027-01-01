/** Which facts a search returns, and how the vector index follows the memory tables. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchResult, SqliteVecStore } from '../../vector/sqlite-vec-store.js'
import { MemoryEngine } from '../engine.js'
import { day, memoryDb } from '../memory-db.test-helper.js'
import type { MemoryFact } from '../types.js'
import { memoryBrowse, memorySearch, similarFacts } from './hybrid.js'

const models = vi.hoisted(() => ({
  enabled: true,
  embed: vi.fn(async (_text: string, _kind: string): Promise<number[] | null> => [1]),
  /** What the reranker says about a text; null while it cannot be used. */
  score: null as ((text: string) => number) | null,
}))

vi.mock('../../vector/embeddings.js', () => ({
  getEmbeddingConfig: () => ({ enabled: models.enabled }),
  generateEmbedding: models.embed,
}))
vi.mock('../../vector/reranker.js', () => ({
  rerank: async (_query: string, texts: string[]) => (models.score ? texts.map(models.score) : null),
}))

/** Keeps the rows; every search answers with the distances a test sets by id. */
class FakeStore {
  rows = new Map<string, Record<string, string>>()
  distances: Record<string, number> = {}
  insert(_collection: string, id: string, _vector: number[], fields: Record<string, string>) {
    this.rows.set(id, fields)
  }
  delete(_collection: string, id: string) {
    this.rows.delete(id)
  }
  textHashes() {
    return new Map([...this.rows].map(([id, fields]) => [id, fields.text_hash ?? '']))
  }
  search(): SearchResult[] {
    return Object.entries(this.distances)
      .filter(([id]) => this.rows.has(id))
      .map(([id, score]) => ({ id, score, fields: this.rows.get(id)! }))
      .sort((a, b) => a.score - b.score)
  }
}

let store: FakeStore
let engine: MemoryEngine

const add = (tag: string, text: string, learned?: string) =>
  engine.addFact({ text, tags: [tag], learned_at: learned ? day(learned) : undefined })

/** Fact 1 about acme, fact 2 about globex. */
beforeEach(async () => {
  models.enabled = true
  models.score = null
  models.embed.mockReset().mockResolvedValue([1])
  store = new FakeStore()
  engine = new MemoryEngine(memoryDb(), () => store as unknown as SqliteVecStore)
  await add('acme', 'The company moved to Munich.', '2026-03-01')
  await add('globex', 'The company sells paint.', '2026-04-01')
  await engine.syncVectors()
})

const found = async (query: string, opts?: Parameters<typeof memorySearch>[2]) =>
  (await memorySearch(engine, query, opts)).map((hit) => hit.fact.tags[0])

describe('memorySearch with the reranker', () => {
  it('returns what answers the query, the best first', async () => {
    models.score = (text) => (text.includes('Munich') ? 0.5 : 0.9)
    expect(await found('company')).toEqual(['globex', 'acme'])
    models.score = (text) => (text.includes('Munich') ? 0.5 : 0.1)
    expect(await found('company')).toEqual(['acme'])
  })

  it('brings the earlier statement along when that is what matched', async () => {
    await engine.replaceFacts([1], {
      text: 'Acme has no office.',
      reason: 'All work from home',
      learned_at: day('2026-05-01'),
    })
    models.score = (text) => (text.includes('Munich') ? 0.8 : 0)
    const [hit, ...rest] = await memorySearch(engine, 'munich')
    expect(rest).toEqual([])
    expect(hit).toMatchObject({
      fact: { id: 3, text: 'Acme has no office.' },
      changes: 1,
      matched_past: { id: 1, text: 'The company moved to Munich.', replaced_at: day('2026-05-01') },
    })
  })

  it('leaves the earlier statement out when what holds now fits better', async () => {
    await engine.replaceFacts([1], { text: 'The company moved to Berlin.' })
    models.score = (text) => (text.includes('Berlin') ? 0.9 : 0.6)
    const hit = (await memorySearch(engine, 'where did the company move'))[0]
    expect(hit?.fact.id).toBe(3)
    expect(hit?.matched_past).toBeUndefined()
  })

  it('falls back to what is about the same thing when nothing answers, and says so', async () => {
    models.score = () => 0.1
    store.distances = { 'fact:1': 0.25, 'fact:2': 0.5 }
    expect(await memorySearch(engine, 'moving')).toMatchObject([{ fact: { id: 1 }, only_related: true }])
    models.score = (text) => (text.includes('paint') ? 0.5 : 0.1)
    const answers = await memorySearch(engine, 'moving')
    expect(answers.map((hit) => [hit.fact.id, hit.only_related])).toEqual([[2, undefined]])
    models.score = () => 0.1
    store.distances = { 'fact:1': 0.4, 'fact:2': 0.5 }
    expect(await memorySearch(engine, 'weather')).toEqual([])
    models.score = () => 0.001
    store.distances = { 'fact:1': 0.25, 'fact:2': 0.3 }
    expect(await memorySearch(engine, 'moving')).toEqual([])
  })

  it('returns no more than asked for', async () => {
    models.score = () => 0.9
    for (let i = 0; i < 10; i++) await add('acme', `The company has robot ${i}.`)
    expect(await found('company')).toHaveLength(5)
    expect(await found('company', { limit: 8 })).toHaveLength(8)
  })
})

describe('memorySearch without the reranker', () => {
  it('drops a fact that only shares a common word when its meaning is far', async () => {
    store.distances = { 'fact:1': 0.2, 'fact:2': 0.5 }
    expect(await found('where did the company move')).toEqual(['acme'])
  })

  it('keeps a fact that has every word, however far its meaning', async () => {
    store.distances = { 'fact:1': 0.2, 'fact:2': 0.5 }
    expect((await found('sells paint')).sort()).toEqual(['acme', 'globex'])
  })

  it('answers nothing when nothing is close', async () => {
    store.distances = { 'fact:1': 0.4, 'fact:2': 0.5 }
    expect(await found('the weather tomorrow')).toEqual([])
  })

  it('keeps every keyword hit while some vectors are missing', async () => {
    models.embed.mockResolvedValueOnce(null)
    await add('globex', 'The company closed its shop.')
    store.distances = { 'fact:1': 0.2 }
    expect((await found('company')).sort()).toEqual(['acme', 'globex', 'globex'])
  })

  it('works by keywords alone when the models are off', async () => {
    models.enabled = false
    models.score = () => 0
    expect(await found('munich')).toEqual(['acme'])
  })
})

describe('memoryBrowse', () => {
  it('lists what has a tag, the newest first', async () => {
    await add('acme', 'Acme hired a chef.', '2026-06-01')
    const facts = memoryBrowse(engine, { tag: engine.findTag('acme')!.id }).map((hit) => hit.fact.text)
    expect(facts).toEqual(['Acme hired a chef.', 'The company moved to Munich.'])
  })

  it('lists what was learned in a time, also what changed since', async () => {
    await engine.replaceFacts([1], { text: 'The company moved to Berlin.', learned_at: day('2026-07-01') })
    const march = { since: day('2026-03-01'), until: day('2026-03-31') }
    expect(memoryBrowse(engine, march)).toMatchObject([
      { fact: { text: 'The company moved to Berlin.' }, matched_past: { text: 'The company moved to Munich.' } },
    ])
    expect(memoryBrowse(engine, { since: day('2026-07-01') })).toHaveLength(1)
  })
})

describe('MemoryEngine.syncVectors', () => {
  it('makes a vector from the text alone', async () => {
    await engine.replaceFacts([1], { text: 'The company moved to Berlin.', tags: ['initech'] })
    expect(models.embed).toHaveBeenCalledWith('The company moved to Berlin.', 'document')
  })

  it('has nothing to do after ordinary writes', async () => {
    await engine.replaceFacts([1], { text: 'The company moved to Berlin.' })
    expect([...store.rows.keys()].sort()).toEqual(['fact:2', 'fact:3', 'past:1'])
    expect(await engine.syncVectors()).toEqual({ added: 0, removed: 0 })
  })

  it('makes what is missing or outdated and drops what is gone', async () => {
    store.rows.delete('fact:1')
    store.rows.get('fact:2')!.text_hash = 'old'
    store.insert('memory', 'fact:99', [1], {})
    expect(await engine.syncVectors()).toEqual({ added: 2, removed: 1 })
    expect(store.rows.has('fact:99')).toBe(false)
  })

  it('stays incomplete when the model cannot be used, and picks up later', async () => {
    store.rows.clear()
    models.embed.mockResolvedValueOnce([1]).mockResolvedValueOnce(null)
    await engine.syncVectors()
    expect(engine.vectorsComplete).toBe(false)
    await engine.syncVectors()
    expect(engine.vectorsComplete).toBe(true)
    expect(store.rows.size).toBe(2)
  })

  it('drops the vectors of a deleted fact, earlier statements included', async () => {
    await engine.replaceFacts([1], { text: 'The company moved to Berlin.' })
    engine.deleteFact(1)
    expect([...store.rows.keys()]).toEqual(['fact:2'])
  })
})

describe('similarFacts', () => {
  let written: MemoryFact
  beforeEach(async () => {
    written = (await add('globex', 'The company sells ink.')).fact
  })
  const similar = async () => (await similarFacts(engine, written, 5)).map((fact) => fact.id)

  it('takes what the reranker finds alike, of the other facts that are near', async () => {
    store.distances = { 'fact:1': 0.1, 'fact:2': 0.18, 'fact:3': 0 }
    models.score = (text) => (text.includes('paint') ? 0.97 : 0.4)
    expect(await similar()).toEqual([2])

    store.distances = { 'fact:2': 0.25 }
    expect(await similar()).toEqual([])
  })

  it('goes by a shorter distance when there is no reranker', async () => {
    store.distances = { 'fact:1': 0.1, 'fact:2': 0.18 }
    expect(await similar()).toEqual([1])
  })
})

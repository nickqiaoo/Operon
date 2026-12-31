/**
 * MemoryEngine — storage of memory: pages, facts and what facts said before.
 *
 * All reads and writes of the memory tables live here, with the keyword index and
 * the vectors made from them. How a search combines the two is in ./search/hybrid.ts.
 */

import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { buildFtsQuery, toFtsText } from './search/fts-tokenizer.js'
import type { SqliteVecStore } from '../vector/sqlite-vec-store.js'
import { generateEmbedding } from '../vector/embeddings.js'
import { createRuntimeLogger } from '@operon/agent-runtime'
import {
  USER_SLUG,
  type FactInput,
  type MemoryFact,
  type MemoryFactHistory,
  type MemoryPage,
  type MemoryPageSummary,
  type PastStatement,
} from './types.js'

const logger = createRuntimeLogger('memory-engine')

/** Vector-store collection name for memory. */
export const VECTOR_COLLECTION = 'memory'

/**
 * Vector candidates to pull when a filter applies. The index has no time or page
 * column, so filtering happens after the KNN scan and needs a wider window.
 */
const FILTERED_VECTOR_K = 500

/** Exact restrictions on a memory read. Absent fields do not restrict. */
export interface MemoryReadFilter {
  /** Inclusive epoch-ms bounds on the day a statement became true, or was written when that is unknown. */
  since?: number
  until?: number
  /** Only facts on these pages, by slug. */
  pages?: string[]
}

export function hasTimeBounds(filter: MemoryReadFilter): boolean {
  return filter.since !== undefined || filter.until !== undefined
}

/** A statement that matched a search: what a fact says now, or, with `past_id`, what it said before. */
export interface StatementHit {
  fact_id: number
  past_id?: number
  /** Cosine distance to the query, lower is closer. Only on vector hits. */
  distance?: number
}

export interface SimilarFact {
  fact: MemoryFact
  /** Cosine distance, lower is more similar. */
  distance: number
}

export interface VectorSyncResult {
  added: number
  removed: number
}

/** A page and every name it goes by. */
export interface PageNames {
  slug: string
  parent: string | null
  aliases: string[]
}

export class MemoryFactNotFoundError extends Error {
  constructor(ids: number[]) {
    super(`no fact with id ${ids.join(', ')}`)
    this.name = 'MemoryFactNotFoundError'
  }
}

// =============================================================================
// Rows and SQL
// =============================================================================

interface PageRow {
  slug: string
  about: string
  updated_at: number
  parent_slug: string | null
}

interface FactRow {
  id: number
  page_slug: string
  text: string
  reason: string | null
  source: string | null
  since: number | null
  created_at: number
  updated_at: number
}

type PastRow = Omit<PastStatement, 'replaced_because'>

const PAGE_COLUMNS = 'p.slug, p.about, p.updated_at, p.parent_slug'
const FACT_COLUMNS = 'f.id, f.page_slug, f.text, f.reason, f.source, f.since, f.created_at, f.updated_at'

const marks = (values: readonly unknown[]): string => values.map(() => '?').join(',')

/** WHERE fragments over `memory_fact f`, with the statement's own time given as an SQL expression. */
function filterSql(filter: MemoryReadFilter, time: string): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filter.pages?.length) {
    clauses.push(`f.page_slug IN (${marks(filter.pages)})`)
    params.push(...filter.pages)
  }
  if (filter.since !== undefined) {
    clauses.push(`${time} >= ?`)
    params.push(filter.since)
  }
  if (filter.until !== undefined) {
    clauses.push(`${time} <= ?`)
    params.push(filter.until)
  }
  return { clauses, params }
}

const FACT_TIME = 'COALESCE(f.since, f.created_at)'
const PAST_TIME = 'COALESCE(h.since, h.until, f.created_at)'

// =============================================================================
// Engine
// =============================================================================

export class MemoryEngine {
  private readonly db: Database.Database
  /** Asked for each time: the store opens and closes with the switch in Settings. */
  private readonly vectorStore: () => SqliteVecStore | null
  private vectorSync: Promise<VectorSyncResult> | null = null
  private allVectors = false

  constructor(db: Database.Database, vectorStore: () => SqliteVecStore | null = () => null) {
    this.db = db
    this.vectorStore = vectorStore
    this.fillKeywordIndex()
  }

  private get vectors(): SqliteVecStore | null {
    return this.vectorStore()
  }

  /** Whether every statement has a vector, so that no close hit means nothing is close. */
  get vectorsComplete(): boolean {
    return this.allVectors
  }

  // ---------------------------------------------------------------------------
  // Pages
  // ---------------------------------------------------------------------------

  getPage(slug: string): MemoryPage | null {
    const row = this.db.prepare(`SELECT ${PAGE_COLUMNS} FROM memory_page p WHERE p.slug = ?`).get(slug) as
      PageRow | undefined
    return row ? toPage(row) : null
  }

  /** Every page, the one touched last first. */
  listPages(): MemoryPageSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ${PAGE_COLUMNS}, (SELECT COUNT(*) FROM memory_fact f WHERE f.page_slug = p.slug) AS facts
           FROM memory_page p ORDER BY p.updated_at DESC, p.id DESC`,
      )
      .all() as (PageRow & { facts: number })[]
    return rows.map((row) => ({ ...toPage(row), facts: row.facts }))
  }

  /** The pages in a folder, the one touched last first. Empty for a page that is no folder. */
  pagesIn(slug: string): string[] {
    return (
      this.db
        .prepare('SELECT slug FROM memory_page WHERE parent_slug = ? ORDER BY updated_at DESC, id DESC')
        .all(slug) as { slug: string }[]
    ).map((row) => row.slug)
  }

  countFacts(slug: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM memory_fact WHERE page_slug = ?').get(slug) as { n: number }).n
  }

  /**
   * Make a page. With a parent, the page goes in that folder, which is made too when
   * there is none by that name. A page that becomes a folder this way hands its facts
   * to a page inside it, so a folder never holds any.
   */
  async createPage(slug: string, opts: { about?: string; parent?: string } = {}): Promise<void> {
    const moved = this.db.transaction(() => {
      const now = Date.now()
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO memory_page (slug, about, updated_at, parent_slug) VALUES (?, ?, ?, ?)',
      )
      if (opts.parent) insert.run(opts.parent, '', now, null)
      insert.run(slug, opts.about?.trim() ?? '', now, opts.parent ?? null)
      return opts.parent ? this.makeFolder(opts.parent, now) : []
    })()
    await this.storeVectors(moved)
  }

  /** Put an existing page in a folder. */
  async setParent(slug: string, parent: string): Promise<void> {
    const moved = this.db.transaction(() => {
      this.db.prepare('UPDATE memory_page SET parent_slug = ? WHERE slug = ?').run(parent, slug)
      for (const id of this.factIdsOf(slug)) this.indexFactText(id)
      return this.makeFolder(parent, Date.now())
    })()
    await this.storeVectors(moved)
  }

  setAbout(slug: string, about: string): void {
    this.db.prepare('UPDATE memory_page SET about = ? WHERE slug = ?').run(about.trim(), slug)
  }

  /** Move the facts a new folder still holds to a page inside it. Returns the facts moved. */
  private makeFolder(slug: string, now: number): number[] {
    const ids = this.factIdsOf(slug)
    if (ids.length === 0) return []
    const inside = `${slug}-general`
    this.db
      .prepare('INSERT OR IGNORE INTO memory_page (slug, updated_at, parent_slug) VALUES (?, ?, ?)')
      .run(inside, now, slug)
    this.db.prepare('UPDATE memory_fact SET page_slug = ? WHERE page_slug = ?').run(inside, slug)
    for (const id of ids) this.indexFactText(id)
    return ids
  }

  private factIdsOf(slug: string): number[] {
    return (this.db.prepare('SELECT id FROM memory_fact WHERE page_slug = ?').all(slug) as { id: number }[]).map(
      (row) => row.id,
    )
  }

  /** Delete a page with its facts and their past. Pages in a deleted folder become pages of their own. */
  deletePage(slug: string): boolean {
    if (!this.getPage(slug)) return false
    const removed = this.db.transaction(() => {
      const records = this.factIdsOf(slug).flatMap((id) => this.removeFact(id))
      this.db.prepare('UPDATE memory_page SET parent_slug = NULL WHERE parent_slug = ?').run(slug)
      this.dropPage(slug)
      return records
    })()
    this.dropVectors(removed)
    return true
  }

  private dropPage(slug: string): void {
    const parent = this.getPage(slug)?.parent
    this.db.prepare('DELETE FROM memory_alias WHERE page_slug = ?').run(slug)
    this.db.prepare('DELETE FROM memory_page WHERE slug = ?').run(slug)
    if (parent) this.dropPageIfEmpty(parent)
  }

  /** A page nothing is left on goes, and so does the folder it leaves empty. */
  private dropPageIfEmpty(slug: string): void {
    if (this.countFacts(slug) === 0 && this.pagesIn(slug).length === 0) this.dropPage(slug)
  }

  // ---------------------------------------------------------------------------
  // Page names
  // ---------------------------------------------------------------------------

  /**
   * The page a name stands for, or null. In order: the slug itself, a slug that
   * differs only in case and separators, a name recorded for a page.
   */
  resolveSlug(name: string): string | null {
    const clean = name.trim()
    if (!clean) return null
    if (this.getPage(clean)) return clean

    const key = normalizeSlugKey(clean)
    if (!key) return null
    const slugs = this.db.prepare('SELECT slug FROM memory_page').all() as { slug: string }[]
    const same = slugs.find((row) => normalizeSlugKey(row.slug) === key)
    if (same) return same.slug

    const alias = this.db.prepare('SELECT page_slug FROM memory_alias WHERE alias_key = ?').get(key) as
      { page_slug: string } | undefined
    return alias && this.getPage(alias.page_slug) ? alias.page_slug : null
  }

  /**
   * Record another name for a page, which is then found by it too. Does nothing when
   * the name is another page's, or already recorded: the first page keeps it.
   */
  recordAlias(name: string, slug: string): void {
    const key = normalizeSlugKey(name)
    if (!key || !this.getPage(slug)) return
    const slugs = this.db.prepare('SELECT slug FROM memory_page').all() as { slug: string }[]
    if (slugs.some((row) => normalizeSlugKey(row.slug) === key)) return

    this.db.transaction(() => {
      const added = this.db
        .prepare('INSERT OR IGNORE INTO memory_alias (alias_key, page_slug, created_at) VALUES (?, ?, ?)')
        .run(key, slug, Date.now())
      if (added.changes > 0) for (const id of this.factIdsOf(slug)) this.indexFactText(id)
    })()
  }

  /** Every page with the names it goes by. */
  listNames(): PageNames[] {
    const aliases = this.db.prepare('SELECT alias_key, page_slug FROM memory_alias ORDER BY alias_key').all() as {
      alias_key: string
      page_slug: string
    }[]
    const pages = this.db.prepare('SELECT slug, parent_slug FROM memory_page ORDER BY slug').all() as {
      slug: string
      parent_slug: string | null
    }[]
    return pages.map((page) => ({
      slug: page.slug,
      parent: page.parent_slug,
      aliases: aliases.flatMap((alias) => (alias.page_slug === page.slug ? [alias.alias_key] : [])),
    }))
  }

  // ---------------------------------------------------------------------------
  // Facts: reading
  // ---------------------------------------------------------------------------

  getFacts(ids: number[]): MemoryFact[] {
    if (ids.length === 0) return []
    const rows = this.db
      .prepare(`SELECT ${FACT_COLUMNS} FROM memory_fact f WHERE f.id IN (${marks(ids)})`)
      .all(...ids) as FactRow[]
    const byId = new Map(rows.map((row) => [row.id, toFact(row)]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  getFact(id: number): MemoryFact | null {
    return this.getFacts([id])[0] ?? null
  }

  /** What a fact said before, oldest first, each with why it was replaced. */
  getPast(factId: number): PastStatement[] {
    const rows = this.db
      .prepare(
        `SELECT id, fact_id, text, reason, source, since, until FROM memory_fact_past
          WHERE fact_id = ? ORDER BY COALESCE(since, until, 0), id`,
      )
      .all(factId) as PastRow[]
    const now = this.getFact(factId)
    return rows.map((row, i) => ({ ...row, replaced_because: (rows[i + 1] ?? now)?.reason ?? null }))
  }

  /** The facts of a page with their past, the newest first. */
  listPageFacts(slug: string): MemoryFactHistory[] {
    return this.listFacts({ pages: [slug] }).map((fact) => ({ ...fact, past: this.getPast(fact.id) }))
  }

  /** Facts that pass a filter by what they say now, the newest first. */
  listFacts(filter: MemoryReadFilter, limit = -1): MemoryFact[] {
    const { clauses, params } = filterSql(filter, FACT_TIME)
    const rows = this.db
      .prepare(
        `SELECT ${FACT_COLUMNS} FROM memory_fact f
          ${clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''}
          ORDER BY ${FACT_TIME} DESC, f.id DESC LIMIT ?`,
      )
      .all(...params, limit) as FactRow[]
    return rows.map(toFact)
  }

  /** Earlier statements that pass a filter by the day they became true, the newest first. */
  listPast(filter: MemoryReadFilter, limit: number): PastStatement[] {
    const { clauses, params } = filterSql(filter, PAST_TIME)
    const rows = this.db
      .prepare(
        `SELECT h.id, h.fact_id FROM memory_fact_past h JOIN memory_fact f ON f.id = h.fact_id
          ${clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''}
          ORDER BY ${PAST_TIME} DESC, h.id DESC LIMIT ?`,
      )
      .all(...params, limit) as { id: number; fact_id: number }[]
    return rows.flatMap((row) => this.getPast(row.fact_id).find((past) => past.id === row.id) ?? [])
  }

  /** How many times each fact has changed. */
  countChanges(ids: number[]): Map<number, number> {
    if (ids.length === 0) return new Map()
    const rows = this.db
      .prepare(`SELECT fact_id, COUNT(*) AS n FROM memory_fact_past WHERE fact_id IN (${marks(ids)}) GROUP BY fact_id`)
      .all(...ids) as { fact_id: number; n: number }[]
    return new Map(rows.map((row) => [row.fact_id, row.n]))
  }

  /** The facts one source (e.g. "chat:123") wrote or changed last, oldest first. */
  listFactsBySource(source: string, updatedSince = 0): MemoryFact[] {
    const rows = this.db
      .prepare(`SELECT ${FACT_COLUMNS} FROM memory_fact f WHERE f.source = ? AND f.updated_at >= ? ORDER BY f.id`)
      .all(source, updatedSince) as FactRow[]
    return rows.map(toFact)
  }

  // ---------------------------------------------------------------------------
  // Facts: writing
  // ---------------------------------------------------------------------------

  /** The fact of a page that says this in the same words, spacing and punctuation aside. */
  findSameFact(page: string, text: string): MemoryFact | undefined {
    const wanted = textKey(text)
    return this.listFacts({ pages: [page] }).find((fact) => textKey(fact.text) === wanted)
  }

  /** Add a fact to a page. A page that already says the same in the same words keeps its one fact. */
  async addFact(page: string, input: FactInput): Promise<{ fact: MemoryFact; added: boolean }> {
    const { id, added } = this.db.transaction(() => {
      const same = this.findSameFact(page, input.text)
      if (same) return { id: same.id, added: false }
      const now = Date.now()
      const inserted = this.db
        .prepare(
          `INSERT INTO memory_fact (page_slug, text, reason, source, since, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(page, input.text, orNull(input.reason), orNull(input.source), input.since ?? null, now, now)
      const id = Number(inserted.lastInsertRowid)
      this.indexFactText(id)
      this.touchPage(page, now)
      return { id, added: true }
    })()
    if (added) await this.storeVectors([id])
    return { fact: this.getFact(id)!, added }
  }

  /**
   * Make facts say something else, on another page when one is given. What they said
   * becomes the past of the first one, which is the one that stays; repeating what it
   * says now only moves it.
   */
  async replaceFacts(ids: number[], input: FactInput, page?: string): Promise<MemoryFact> {
    const unique = [...new Set(ids)]
    const { kept, removed } = this.db.transaction(() => {
      const facts = this.getFacts(unique)
      const missing = unique.filter((id) => !facts.some((fact) => fact.id === id))
      if (missing.length > 0 || !facts[0]) throw new MemoryFactNotFoundError(missing)

      const now = Date.now()
      const kept = facts[0]
      const addPast = this.db.prepare(
        'INSERT INTO memory_fact_past (fact_id, text, reason, source, since, until) VALUES (?, ?, ?, ?, ?, ?)',
      )
      const removed: string[] = []
      for (const fact of facts) {
        if (fact.id !== kept.id) {
          this.db.prepare('UPDATE memory_fact_past SET fact_id = ? WHERE fact_id = ?').run(kept.id, fact.id)
          removed.push(...this.removeFact(fact.id))
        }
        if (textKey(fact.text) === textKey(input.text)) continue
        addPast.run(kept.id, fact.text, fact.reason, fact.source, fact.since, input.since ?? null)
      }

      const same = textKey(kept.text) === textKey(input.text)
      this.db
        .prepare(
          `UPDATE memory_fact SET page_slug = ?, text = ?, reason = ?, source = ?, since = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(
          page ?? kept.page,
          input.text,
          orNull(input.reason) ?? (same ? kept.reason : null),
          orNull(input.source) ?? (same ? kept.source : null),
          input.since ?? (same ? kept.since : null),
          now,
          kept.id,
        )
      this.indexFactText(kept.id)
      this.touchPage(page ?? kept.page, now)
      for (const fact of facts) this.dropPageIfEmpty(fact.page)
      return { kept: kept.id, removed }
    })()
    this.dropVectors(removed)
    await this.storeVectors([kept])
    return this.getFact(kept)!
  }

  /** Delete a fact and its past for good. */
  deleteFact(id: number): boolean {
    const fact = this.getFact(id)
    if (!fact) return false
    const removed = this.db.transaction(() => {
      const records = this.removeFact(id)
      this.dropPageIfEmpty(fact.page)
      return records
    })()
    this.dropVectors(removed)
    return true
  }

  /** Delete the rows of a fact, inside the caller's transaction. Returns the ids of its vectors. */
  private removeFact(id: number): string[] {
    const past = this.getPast(id).map((row) => row.id)
    for (const row of past) this.db.prepare('DELETE FROM memory_fact_past_fts WHERE rowid = ?').run(row)
    this.db.prepare('DELETE FROM memory_fact_past WHERE fact_id = ?').run(id)
    this.db.prepare('DELETE FROM memory_fact_fts WHERE rowid = ?').run(id)
    this.db.prepare('DELETE FROM memory_fact WHERE id = ?').run(id)
    return [vectorId('fact', id), ...past.map((row) => vectorId('past', row))]
  }

  private touchPage(slug: string, now: number): void {
    this.db.prepare('UPDATE memory_page SET updated_at = ? WHERE slug = ?').run(now, slug)
  }

  // ---------------------------------------------------------------------------
  // Keyword index (FTS tables holding text split by search/fts-tokenizer.ts)
  // ---------------------------------------------------------------------------

  /** Index a fact under the names of its page and folder and what it says, and what it said before. */
  private indexFactText(id: number): void {
    const fact = this.getFact(id)
    if (!fact) return
    const aliases = this.db.prepare('SELECT alias_key FROM memory_alias WHERE page_slug = ?').all(fact.page) as {
      alias_key: string
    }[]
    const folder = this.getPage(fact.page)?.parent ?? ''
    const names = [fact.page, folder, ...aliases.map((alias) => alias.alias_key)].join(' ')
    this.db.prepare('DELETE FROM memory_fact_fts WHERE rowid = ?').run(id)
    this.db
      .prepare('INSERT INTO memory_fact_fts (rowid, name, text) VALUES (?, ?, ?)')
      .run(id, toFtsText(names), toFtsText(fact.text))
    for (const past of this.getPast(id)) {
      this.db.prepare('DELETE FROM memory_fact_past_fts WHERE rowid = ?').run(past.id)
      this.db
        .prepare('INSERT INTO memory_fact_past_fts (rowid, text) VALUES (?, ?)')
        .run(past.id, toFtsText(pastText(past)))
    }
  }

  /** Fill the keyword index when it does not cover every row: a migration leaves it empty. */
  private fillKeywordIndex(): void {
    const count = (table: string) => (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
    const covers = (table: string) => count(table) === count(`${table}_fts`)
    if (covers('memory_fact') && covers('memory_fact_past')) return
    this.db.transaction(() => {
      this.db.exec('DELETE FROM memory_fact_fts; DELETE FROM memory_fact_past_fts;')
      for (const { id } of this.db.prepare('SELECT id FROM memory_fact').all() as { id: number }[]) {
        this.indexFactText(id)
      }
    })()
  }

  /** A page's name says more about what a fact is about than one word of it. */
  private static readonly BM25_NAME_WEIGHT = 3.0

  /** Statements that hold words of the query, the best first: what facts say now, and what they said before. */
  searchText(
    query: string,
    limit: number,
    filter: MemoryReadFilter = {},
    words: 'any' | 'all' = 'any',
  ): { now: StatementHit[]; past: StatementHit[] } {
    const ftsQuery = buildFtsQuery(query, words)
    if (!ftsQuery) return { now: [], past: [] }

    const now = filterSql(filter, FACT_TIME)
    const past = filterSql(filter, PAST_TIME)
    return {
      now: this.db
        .prepare(
          `SELECT f.id AS fact_id FROM memory_fact_fts JOIN memory_fact f ON f.id = memory_fact_fts.rowid
            WHERE ${['memory_fact_fts MATCH ?', ...now.clauses].join(' AND ')}
            ORDER BY bm25(memory_fact_fts, ?, 1.0) LIMIT ?`,
        )
        .all(ftsQuery, ...now.params, MemoryEngine.BM25_NAME_WEIGHT, limit) as StatementHit[],
      past: this.db
        .prepare(
          `SELECT h.fact_id, h.id AS past_id FROM memory_fact_past_fts
             JOIN memory_fact_past h ON h.id = memory_fact_past_fts.rowid
             JOIN memory_fact f ON f.id = h.fact_id
            WHERE ${['memory_fact_past_fts MATCH ?', ...past.clauses].join(' AND ')}
            ORDER BY bm25(memory_fact_past_fts) LIMIT ?`,
        )
        .all(ftsQuery, ...past.params, limit) as StatementHit[],
    }
  }

  // ---------------------------------------------------------------------------
  // Vectors (one per statement)
  // ---------------------------------------------------------------------------

  /** Statements close in meaning to the query, the closest first. */
  async searchVector(query: string, limit: number, filter: MemoryReadFilter = {}): Promise<StatementHit[]> {
    if (!this.vectors) return []
    const vec = await generateEmbedding(query, 'query')
    if (!vec) return []

    const filtered = hasTimeBounds(filter) || !!filter.pages?.length
    const hits = this.vectors.search(VECTOR_COLLECTION, vec, filtered ? Math.max(limit, FILTERED_VECTOR_K) : limit)
    const found: StatementHit[] = []
    for (const hit of hits) {
      const statement = this.statementOf(String(hit.fields.category), Number(hit.fields.source_id), filter)
      if (!statement) continue
      found.push({ ...statement, distance: hit.score })
      if (found.length >= limit) break
    }
    return found
  }

  /** The statement a vector was made from, when it still exists and passes the filter. */
  private statementOf(kind: string, rowId: number, filter: MemoryReadFilter): StatementHit | undefined {
    const isPast = kind === 'past'
    const { clauses, params } = filterSql(filter, isPast ? PAST_TIME : FACT_TIME)
    return this.db
      .prepare(
        isPast
          ? `SELECT h.fact_id, h.id AS past_id FROM memory_fact_past h JOIN memory_fact f ON f.id = h.fact_id
              WHERE ${['h.id = ?', ...clauses].join(' AND ')}`
          : `SELECT f.id AS fact_id FROM memory_fact f WHERE ${['f.id = ?', ...clauses].join(' AND ')}`,
      )
      .get(rowId, ...params) as StatementHit | undefined
  }

  /** Facts that say something close to a text, the closest first. Empty without vectors. */
  async findSimilarFacts(text: string, page: string, limit = 5): Promise<SimilarFact[]> {
    if (!this.vectors) return []
    const vec = await generateEmbedding(text, 'document', page)
    if (!vec) return []
    return this.vectors.search(VECTOR_COLLECTION, vec, limit, { category: 'fact' }).flatMap((hit) => {
      const fact = this.getFact(Number(hit.fields.source_id))
      return fact ? [{ fact, distance: hit.score }] : []
    })
  }

  private vectorRecords(factIds: number[]): VectorRecord[] {
    return this.getFacts(factIds).flatMap((fact) => [
      { id: vectorId('fact', fact.id), kind: 'fact' as const, rowId: fact.id, title: fact.page, text: fact.text },
      ...this.getPast(fact.id).map((past) => ({
        id: vectorId('past', past.id),
        kind: 'past' as const,
        rowId: past.id,
        title: fact.page,
        text: pastText(past),
      })),
    ])
  }

  /**
   * Index what a write changed. The vectors are only an index: a failure here does
   * not fail the write, and `syncVectors` fills the gap later.
   */
  private async storeVectors(factIds: number[]): Promise<void> {
    if (!this.vectors) {
      this.allVectors = false
      return
    }
    try {
      for (const record of this.vectorRecords(factIds)) await this.putVector(record)
    } catch (err) {
      this.allVectors = false
      logger.warn(`vector write failed; keyword search still works: ${err instanceof Error ? err.message : err}`)
    }
  }

  /** Whether the vector was stored. */
  private async putVector(record: VectorRecord): Promise<boolean> {
    const vec = await generateEmbedding(record.text, 'document', record.title)
    if (!vec || !this.vectors) {
      this.allVectors = false
      return false
    }
    this.vectors.insert(VECTOR_COLLECTION, record.id, vec, {
      category: record.kind,
      source_id: String(record.rowId),
      text_hash: recordHash(record),
    })
    return true
  }

  private dropVectors(ids: string[]): void {
    for (const id of ids) this.vectors?.delete(VECTOR_COLLECTION, id)
  }

  /**
   * Make the vector store match the memory tables: embed what is missing or was made
   * from an older text, drop what no longer exists. This is what fills the store after
   * a model change, or after writes made while vectors were off. Calls that overlap
   * share one run.
   */
  syncVectors(): Promise<VectorSyncResult> {
    this.vectorSync ??= this.runVectorSync().finally(() => {
      this.vectorSync = null
    })
    return this.vectorSync
  }

  private async runVectorSync(): Promise<VectorSyncResult> {
    this.allVectors = false
    const result: VectorSyncResult = { added: 0, removed: 0 }
    const stored = this.vectors?.textHashes(VECTOR_COLLECTION)
    if (!stored) return result

    const factIds = (this.db.prepare('SELECT id FROM memory_fact').all() as { id: number }[]).map((row) => row.id)
    const wanted = new Map(this.vectorRecords(factIds).map((record) => [record.id, record]))
    for (const id of stored.keys()) {
      if (wanted.has(id)) continue
      this.vectors?.delete(VECTOR_COLLECTION, id)
      result.removed += 1
    }
    for (const record of wanted.values()) {
      if (stored.get(record.id) === recordHash(record)) continue
      // A write in the meantime has stored its own.
      if (!this.isCurrent(record)) continue
      // Switched off or the model is not usable: the next sync picks up from here.
      if (!(await this.putVector(record))) return result
      result.added += 1
    }
    this.allVectors = true
    return result
  }

  private isCurrent(record: VectorRecord): boolean {
    const factId =
      record.kind === 'fact'
        ? record.rowId
        : (
            this.db.prepare('SELECT fact_id FROM memory_fact_past WHERE id = ?').get(record.rowId) as
              { fact_id: number } | undefined
          )?.fact_id
    if (factId === undefined) return false
    return this.vectorRecords([factId]).some(
      (now) => now.id === record.id && now.text === record.text && now.title === record.title,
    )
  }
}

// =============================================================================
// Rows to objects
// =============================================================================

const toPage = (row: PageRow): MemoryPage => ({
  slug: row.slug,
  about: row.about,
  updated_at: row.updated_at,
  parent: row.parent_slug,
})

const toFact = ({ page_slug, ...row }: FactRow): MemoryFact => ({ ...row, page: page_slug })

const orNull = (text: string | undefined): string | null => text?.trim() || null

// =============================================================================
// Text identity
// =============================================================================

const BETWEEN_WORDS = /[\s\p{P}]+/gu
const SPACE_BESIDE_CJK = /(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu

/** The words of a text, whatever the spacing, punctuation and letter case. */
function textKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(BETWEEN_WORDS, ' ').replace(SPACE_BESIDE_CJK, '').trim()
}

/**
 * What a page name is known by: lowercase, any run of other characters than letters
 * and digits a single dash. "Alice Smith" and "alice_smith" are one page. Letters of
 * every script count, so "大卫" and "José" are names too.
 */
export function normalizeSlugKey(slug: string): string {
  return slug
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
}

export function isUserPage(name: string): boolean {
  return normalizeSlugKey(name) === USER_SLUG
}

/** What an earlier statement is found by: what it said, and why that changed. */
export function pastText(past: PastStatement): string {
  return past.replaced_because ? `${past.text}\n${past.replaced_because}` : past.text
}

// =============================================================================
// Vector records
// =============================================================================

interface VectorRecord {
  id: string
  kind: 'fact' | 'past'
  rowId: number
  title: string
  text: string
}

const vectorId = (kind: VectorRecord['kind'], rowId: number): string => `${kind}:${rowId}`

const recordHash = (record: VectorRecord): string =>
  createHash('sha1').update(`${record.title}\n${record.text}`).digest('hex')

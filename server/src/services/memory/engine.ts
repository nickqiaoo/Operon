/**
 * MemoryEngine — storage of memory: facts, what led to them, and their tags.
 *
 * All reads and writes of the memory tables live here, with the keyword index and
 * the vectors made from them. How a search combines the two is in ./search/hybrid.ts.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { buildFtsQuery, toFtsText } from './search/fts-tokenizer.js'
import type { SqliteVecStore } from '../vector/sqlite-vec-store.js'
import { generateEmbedding } from '../vector/embeddings.js'
import { createRuntimeLogger } from '@operon/agent-runtime'
import type {
  FactInput,
  MemoryFact,
  MemoryFactHistory,
  MemoryKind,
  MemoryProject,
  MemoryTag,
  PastStatement,
} from './types.js'

const logger = createRuntimeLogger('memory-engine')

/** Vector-store collection name for memory. */
export const VECTOR_COLLECTION = 'memory'

/**
 * Vector candidates to pull when a filter applies. The index has no time or tag
 * column, so filtering happens after the KNN scan and needs a wider window.
 */
const FILTERED_VECTOR_K = 500

/** Exact restrictions on a memory read. Absent fields do not restrict. */
export interface MemoryReadFilter {
  /** Inclusive epoch-ms bounds on when a statement was learned. */
  since?: number
  until?: number
  /** Only facts with this tag, by id. */
  tag?: number
  kind?: MemoryKind
  /** Only what is for this project, by root path; null for what is for everywhere. */
  project?: string | null
}

export function hasTimeBounds(filter: MemoryReadFilter): boolean {
  return filter.since !== undefined || filter.until !== undefined
}

/** A statement that matched a search. */
export interface StatementHit {
  id: number
  /** The fact that holds now in its place: itself, unless it was replaced. */
  fact_id: number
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

export class MemoryFactNotFoundError extends Error {
  constructor(ids: number[]) {
    super(`no fact with id ${ids.join(', ')}`)
    this.name = 'MemoryFactNotFoundError'
  }
}

// =============================================================================
// Rows and SQL
// =============================================================================

interface FactRow {
  id: number
  kind: MemoryKind
  project: string | null
  project_name: string | null
  /** The names, a line each. */
  tags: string | null
  text: string
  reason: string | null
  source: string | null
  learned_at: number
}

const FACT_COLUMNS = `f.id, f.kind, f.project, f.text, f.reason, f.source, f.learned_at,
  (SELECT name FROM projects WHERE root_path = f.project ORDER BY updated_at DESC LIMIT 1) AS project_name,
  (SELECT group_concat(name, char(10)) FROM (
     SELECT t.name FROM memory_fact_tag l JOIN memory_tag t ON t.id = l.tag_id
      WHERE l.fact_id = f.id ORDER BY l.id)) AS tags`

const marks = (values: readonly unknown[]): string => values.map(() => '?').join(',')

/**
 * The statements that lead to facts that hold now, and those facts themselves, each with the
 * id of that fact. `which` narrows the facts down, as SQL over `memory_fact`.
 */
const statements = (which = 'TRUE'): string => `(
  WITH RECURSIVE led(id, fact_id) AS (
    SELECT id, id FROM memory_fact WHERE replaced_by IS NULL AND ${which}
    UNION ALL
    SELECT f.id, led.fact_id FROM memory_fact f JOIN led ON f.replaced_by = led.id
  )
  SELECT led.fact_id, s.* FROM led JOIN memory_fact s ON s.id = led.id)`

/**
 * WHERE fragments over a statement and `memory_fact f`, the fact that holds now in its place.
 * The time is the statement's own; the rest is what it is now.
 */
function filterSql(filter: MemoryReadFilter, statement: 's' | 'f'): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filter.tag !== undefined) {
    clauses.push('f.id IN (SELECT fact_id FROM memory_fact_tag WHERE tag_id = ?)')
    params.push(filter.tag)
  }
  if (filter.kind !== undefined) {
    clauses.push('f.kind = ?')
    params.push(filter.kind)
  }
  if (filter.project !== undefined) {
    clauses.push('f.project IS ?')
    params.push(filter.project)
  }
  if (filter.since !== undefined) {
    clauses.push(`${statement}.learned_at >= ?`)
    params.push(filter.since)
  }
  if (filter.until !== undefined) {
    clauses.push(`${statement}.learned_at <= ?`)
    params.push(filter.until)
  }
  return { clauses, params }
}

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
  // Tags
  // ---------------------------------------------------------------------------

  /** Every tag, in alphabetical order. */
  listTags(): MemoryTag[] {
    return this.db
      .prepare(
        `SELECT t.id, t.name, (SELECT COUNT(*) FROM memory_fact_tag l WHERE l.tag_id = t.id) AS facts
           FROM memory_tag t ORDER BY t.name`,
      )
      .all() as MemoryTag[]
  }

  /** The tag with a name, whatever its case and separators, or null. */
  findTag(name: string): MemoryTag | null {
    const key = nameKey(name)
    return (key && this.listTags().find((tag) => nameKey(tag.name) === key)) || null
  }

  /** Give a fact these tags and no others, inside the caller's transaction. */
  private setTags(factId: number, names: string[]): void {
    this.removeTags(factId)
    const link = this.db.prepare('INSERT OR IGNORE INTO memory_fact_tag (fact_id, tag_id) VALUES (?, ?)')
    for (const name of names.map((name) => name.trim()).filter(nameKey)) {
      const id =
        this.findTag(name)?.id ??
        Number(this.db.prepare('INSERT INTO memory_tag (name) VALUES (?)').run(name).lastInsertRowid)
      link.run(factId, id)
    }
  }

  private removeTags(factId: number): void {
    this.db.prepare('DELETE FROM memory_fact_tag WHERE fact_id = ?').run(factId)
  }

  /** A tag no fact has any more goes, inside the caller's transaction. */
  private dropUnusedTags(): void {
    this.db.exec('DELETE FROM memory_tag WHERE id NOT IN (SELECT tag_id FROM memory_fact_tag)')
  }

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  /** The projects in Operon, one per folder, the one used last first. */
  listProjects(): MemoryProject[] {
    const rows = this.db
      .prepare('SELECT root_path AS path, name FROM projects ORDER BY updated_at DESC, id DESC')
      .all() as MemoryProject[]
    return rows.filter((row, i) => rows.findIndex((other) => other.path === row.path) === i)
  }

  /** The root path of the project a chat works in, or null for a chat outside any. */
  projectOfChat(chatId: number): string | null {
    const row = this.db
      .prepare(
        `SELECT p.root_path AS path
           FROM chats c JOIN workspaces w ON w.id = c.workspace_id JOIN projects p ON p.id = w.project_id
          WHERE c.id = ?`,
      )
      .get(chatId) as { path: string } | undefined
    return row?.path ?? null
  }

  // ---------------------------------------------------------------------------
  // Facts: reading
  // ---------------------------------------------------------------------------

  /** The facts with these ids, those that hold now. */
  getFacts(ids: number[]): MemoryFact[] {
    if (ids.length === 0) return []
    const rows = this.db
      .prepare(`SELECT ${FACT_COLUMNS} FROM memory_fact f WHERE f.replaced_by IS NULL AND f.id IN (${marks(ids)})`)
      .all(...ids) as FactRow[]
    const byId = new Map(rows.map((row) => [row.id, toFact(row)]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  /** The fact with an id, or what holds now in its place. An old conversation may still name the old one. */
  getFact(id: number): MemoryFact | null {
    const now = this.db
      .prepare(
        `WITH RECURSIVE step(id, next) AS (
           SELECT id, replaced_by FROM memory_fact WHERE id = ?
           UNION ALL
           SELECT f.id, f.replaced_by FROM memory_fact f JOIN step ON f.id = step.next
         )
         SELECT id FROM step WHERE next IS NULL`,
      )
      .get(id) as { id: number } | undefined
    return now ? (this.getFacts([now.id])[0] ?? null) : null
  }

  /** What led to a fact that holds now, the earliest first. */
  getPast(factId: number): PastStatement[] {
    return this.getPasts([factId]).get(factId) ?? []
  }

  /** The same for several facts, or for all of them. A fact that never changed is not in it. */
  private getPasts(factIds?: number[]): Map<number, PastStatement[]> {
    const rows = this.db
      .prepare(
        `SELECT s.fact_id, s.id, s.text, s.reason, s.source, s.learned_at, s.replaced_by,
                next.learned_at AS replaced_at, next.reason AS replaced_because
           FROM ${statements(factIds && `id IN (${marks(factIds)})`)} s
           JOIN memory_fact next ON next.id = s.replaced_by
          ORDER BY s.learned_at, s.id`,
      )
      .all(...(factIds ?? [])) as (PastStatement & { fact_id: number })[]
    const pasts = new Map<number, PastStatement[]>()
    for (const { fact_id, ...past } of rows) {
      const known = pasts.get(fact_id)
      if (known) known.push(past)
      else pasts.set(fact_id, [past])
    }
    return pasts
  }

  /** Facts that pass a filter, with their past, the newest first. */
  listFactHistories(filter: MemoryReadFilter = {}): MemoryFactHistory[] {
    const pasts = this.getPasts()
    return this.listFacts(filter).map((fact) => ({ ...fact, past: pasts.get(fact.id) ?? [] }))
  }

  /** Facts that pass a filter by what they say now, the newest first. */
  listFacts(filter: MemoryReadFilter, limit = -1): MemoryFact[] {
    const { clauses, params } = filterSql(filter, 'f')
    const rows = this.db
      .prepare(
        `SELECT ${FACT_COLUMNS} FROM memory_fact f
          WHERE ${['f.replaced_by IS NULL', ...clauses].join(' AND ')}
          ORDER BY f.learned_at DESC, f.id DESC LIMIT ?`,
      )
      .all(...params, limit) as FactRow[]
    return rows.map(toFact)
  }

  /** Earlier statements that pass a filter by when they were learned, the newest first, each with what holds now. */
  listPast(filter: MemoryReadFilter, limit: number): { fact: MemoryFact; past: PastStatement }[] {
    const { clauses, params } = filterSql(filter, 's')
    const rows = this.db
      .prepare(
        `SELECT s.id, s.fact_id FROM ${statements()} s JOIN memory_fact f ON f.id = s.fact_id
          WHERE ${['s.replaced_by IS NOT NULL', ...clauses].join(' AND ')}
          ORDER BY s.learned_at DESC, s.id DESC LIMIT ?`,
      )
      .all(...params, limit) as StatementHit[]
    return rows.flatMap((row) => {
      const fact = this.getFact(row.fact_id)
      const past = this.getPast(row.fact_id).find((past) => past.id === row.id)
      return fact && past ? [{ fact, past }] : []
    })
  }

  /** How many times each fact has changed. */
  countChanges(ids: number[]): Map<number, number> {
    return new Map([...this.getPasts(ids)].map(([id, past]) => [id, past.length]))
  }

  /** The facts that hold now and come from one source, e.g. "chat:123", the first written first. */
  listFactsBySource(source: string): MemoryFact[] {
    const rows = this.db
      .prepare(`SELECT ${FACT_COLUMNS} FROM memory_fact f WHERE f.replaced_by IS NULL AND f.source = ? ORDER BY f.id`)
      .all(source) as FactRow[]
    return rows.map(toFact)
  }

  /** How many statements one source has written, whether they still hold or not. */
  countWrittenBy(source: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM memory_fact WHERE source = ?').get(source) as { n: number }).n
  }

  // ---------------------------------------------------------------------------
  // Facts: writing
  // ---------------------------------------------------------------------------

  /** The fact that says this already in the same words, spacing and punctuation aside, for the same project. */
  findSameFact(input: Pick<FactInput, 'text' | 'kind' | 'project'>): MemoryFact | undefined {
    const wanted = textKey(input.text)
    return this.listFacts({ kind: input.kind ?? 'fact', project: input.project ?? null }).find(
      (fact) => textKey(fact.text) === wanted,
    )
  }

  /**
   * What holds now in the place of a fact that said the same, when that was replaced after
   * this was said: an older conversation tells again what has changed since.
   */
  private findReplacedSince({ text, learned_at }: FactInput): MemoryFact | null {
    if (learned_at === undefined) return null
    const wanted = textKey(text)
    for (const [factId, past] of this.getPasts()) {
      if (past.some((said) => said.replaced_at > learned_at && textKey(said.text) === wanted))
        return this.getFact(factId)
    }
    return null
  }

  /**
   * Add a fact, and return what holds now. It is not added when memory says the same in the
   * same words, or did until something that was said later took its place.
   */
  async addFact(input: FactInput): Promise<{ fact: MemoryFact; added: boolean }> {
    const known = this.findSameFact(input) ?? this.findReplacedSince(input)
    if (known) return { fact: known, added: false }
    const id = this.db.transaction(() => {
      const id = this.insertFact(input)
      this.indexText([id])
      return id
    })()
    await this.storeVectors([id])
    return { fact: this.getFact(id)!, added: true }
  }

  /** Add the rows of a fact, inside the caller's transaction. */
  private insertFact(input: FactInput): number {
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO memory_fact (kind, project, text, reason, source, learned_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        input.kind ?? 'fact',
        input.project ?? null,
        input.text,
        orNull(input.reason),
        orNull(input.source),
        input.learned_at ?? Date.now(),
      )
    const id = Number(lastInsertRowid)
    this.setTags(id, input.tags ?? [])
    return id
  }

  /**
   * Write a fact that takes the place of others, and return what holds now: the new one,
   * or, when a fact it was to replace was learned later, that one (see `takePlace`).
   * Repeating what a fact says now changes the rest of it and adds nothing to its past.
   */
  async replaceFacts(ids: number[], input: FactInput): Promise<MemoryFact> {
    return this.replace(ids, (facts) => {
      const same = facts.find((fact) => textKey(fact.text) === textKey(input.text)) ?? this.findSameFact(input)
      if (!same) return this.insertFact(input)
      // Said again, it is as new as that: otherwise a fact learned in between would count as later.
      const again = facts.some((fact) => fact.id !== same.id)
      const learnedAt = again ? Math.max(same.learned_at, input.learned_at ?? Date.now()) : same.learned_at
      this.db
        .prepare(
          `UPDATE memory_fact
              SET kind = ?, project = ?, text = ?, reason = coalesce(?, reason), source = coalesce(?, source), learned_at = ?
            WHERE id = ?`,
        )
        .run(
          input.kind ?? 'fact',
          input.project ?? null,
          input.text,
          orNull(input.reason),
          orNull(input.source),
          learnedAt,
          same.id,
        )
      if (input.tags?.length) this.setTags(same.id, input.tags)
      return same.id
    })
  }

  /** Let a fact that is there already take the place of others. Returns what holds now. */
  async replaceWithFact(ids: number[], writtenId: number): Promise<MemoryFact> {
    return this.replace(ids, () => {
      const written = this.getFact(writtenId)
      if (!written) throw new MemoryFactNotFoundError([writtenId])
      return written.id
    })
  }

  /** Replace what holds now under these ids by the fact that `write` leaves, and index what that changed. */
  private async replace(ids: number[], write: (facts: MemoryFact[]) => number): Promise<MemoryFact> {
    const { now, touched } = this.db.transaction(() => {
      const facts = ids.map((id) => this.getFact(id))
      const missing = ids.filter((_, i) => !facts[i])
      if (missing.length > 0) throw new MemoryFactNotFoundError(missing)
      const old = this.getFacts([...new Set(facts.map((fact) => fact!.id))])

      const written = write(old)
      this.takePlace(
        written,
        old.filter((fact) => fact.id !== written),
      )
      this.dropUnusedTags()
      const now = this.getFact(written)!
      // Why a fact is so is also why what it replaced changed, so its whole past is indexed again.
      const touched = [now.id, ...this.getPast(now.id).map((past) => past.id)]
      this.indexText(touched)
      return { now: now.id, touched }
    })()
    await this.storeVectors(touched)
    return this.getFact(now)!
  }

  /**
   * Link a fact to those that cannot hold together with it, inside the caller's transaction.
   * What the conversations said last holds, whichever was written down first: what was
   * learned before this fact is replaced by it, and a fact learned after it replaces it.
   * Without tags of its own, it takes those of what it replaces.
   */
  private takePlace(id: number, others: MemoryFact[]): void {
    const fact = this.getFact(id)!
    const link = (from: MemoryFact, to: MemoryFact) => {
      this.db.prepare('UPDATE memory_fact SET replaced_by = ? WHERE id = ?').run(to.id, from.id)
      this.removeTags(from.id)
    }
    const earlier = others.filter((other) => other.learned_at <= fact.learned_at)
    for (const other of earlier) link(other, fact)
    if (fact.tags.length === 0) this.setTags(fact.id, earlier.find((other) => other.tags.length > 0)?.tags ?? [])

    const later = others.filter((other) => other.learned_at > fact.learned_at)
    if (later.length > 0)
      link(
        fact,
        later.reduce((a, b) => (b.learned_at > a.learned_at ? b : a)),
      )
  }

  /** Delete a fact for good, with everything that led to it. */
  deleteFact(id: number): boolean {
    const fact = this.getFact(id)
    if (!fact) return false
    const ids = [fact.id, ...this.getPast(fact.id).map((past) => past.id)]
    this.db.transaction(() => {
      for (const id of ids) {
        this.db.prepare('DELETE FROM memory_fact_fts WHERE rowid = ?').run(id)
        this.db.prepare('DELETE FROM memory_fact WHERE id = ?').run(id)
        this.removeTags(id)
      }
      this.dropUnusedTags()
    })()
    this.dropVectors(ids.flatMap((id) => [vectorId('fact', id), vectorId('past', id)]))
    return true
  }

  // ---------------------------------------------------------------------------
  // Keyword index (an FTS table holding text split by search/fts-tokenizer.ts)
  // ---------------------------------------------------------------------------

  /** What statements are found by, those with these ids or all. */
  private searchable(ids?: number[]): Searchable[] {
    return this.db
      .prepare(
        `SELECT s.id, s.text, CASE WHEN next.id IS NULL THEN 'fact' ELSE 'past' END AS kind, next.reason AS replaced_because
           FROM memory_fact s LEFT JOIN memory_fact next ON next.id = s.replaced_by
          ${ids ? `WHERE s.id IN (${marks(ids)})` : ''}`,
      )
      .all(...(ids ?? []))
      .map((row) => {
        const { id, kind, ...statement } = row as { id: number; kind: Searchable['kind'] } & Said
        return { id, kind, text: kind === 'past' ? pastText(statement) : statement.text }
      })
  }

  /** Index statements anew, inside the caller's transaction. */
  private indexText(ids?: number[]): void {
    for (const { id, text } of this.searchable(ids)) {
      this.db.prepare('DELETE FROM memory_fact_fts WHERE rowid = ?').run(id)
      this.db.prepare('INSERT INTO memory_fact_fts (rowid, text) VALUES (?, ?)').run(id, toFtsText(text))
    }
  }

  /** Fill the keyword index when it does not cover every row: a migration leaves it empty. */
  private fillKeywordIndex(): void {
    const count = (table: string) => (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
    if (count('memory_fact') === count('memory_fact_fts')) return
    this.db.transaction(() => {
      this.db.exec('DELETE FROM memory_fact_fts')
      this.indexText()
    })()
  }

  /** Statements that hold words of the query, the best first. */
  searchText(
    query: string,
    limit: number,
    filter: MemoryReadFilter = {},
    words: 'any' | 'all' = 'any',
  ): StatementHit[] {
    const ftsQuery = buildFtsQuery(query, words)
    if (!ftsQuery) return []
    const { clauses, params } = filterSql(filter, 's')
    return this.db
      .prepare(
        `SELECT s.id, s.fact_id
           FROM memory_fact_fts
           JOIN ${statements()} s ON s.id = memory_fact_fts.rowid
           JOIN memory_fact f ON f.id = s.fact_id
          WHERE ${['memory_fact_fts MATCH ?', ...clauses].join(' AND ')}
          ORDER BY bm25(memory_fact_fts) LIMIT ?`,
      )
      .all(ftsQuery, ...params, limit) as StatementHit[]
  }

  // ---------------------------------------------------------------------------
  // Vectors (one per statement)
  // ---------------------------------------------------------------------------

  /** Statements close in meaning to the query, the closest first. */
  async searchVector(query: string, limit: number, filter: MemoryReadFilter = {}): Promise<StatementHit[]> {
    if (!this.vectors) return []
    const vec = await generateEmbedding(query, 'query')
    if (!vec) return []

    const filtered = Object.values(filter).some((value) => value !== undefined)
    const hits = this.vectors.search(VECTOR_COLLECTION, vec, filtered ? Math.max(limit, FILTERED_VECTOR_K) : limit)
    const passing = this.passing(
      hits.map((hit) => Number(hit.fields.source_id)),
      filter,
    )
    return hits
      .flatMap((hit) => {
        const statement = passing.get(Number(hit.fields.source_id))
        return statement ? [{ ...statement, distance: hit.score }] : []
      })
      .slice(0, limit)
  }

  /** Those of these statements that still exist and pass the filter, by id. */
  private passing(ids: number[], filter: MemoryReadFilter): Map<number, StatementHit> {
    const { clauses, params } = filterSql(filter, 's')
    const rows = this.db
      .prepare(
        `SELECT s.id, s.fact_id FROM ${statements()} s JOIN memory_fact f ON f.id = s.fact_id
          WHERE ${[`s.id IN (${marks(ids)})`, ...clauses].join(' AND ')}`,
      )
      .all(...ids, ...params) as StatementHit[]
    return new Map(rows.map((row) => [row.id, row]))
  }

  /** Other facts that say something close to a fact, the closest first. Empty without vectors. */
  async findSimilarFacts(fact: MemoryFact, limit = 5): Promise<SimilarFact[]> {
    if (!this.vectors) return []
    const vec = await generateEmbedding(fact.text, 'document')
    if (!vec) return []
    const hits = this.vectors.search(VECTOR_COLLECTION, vec, limit + 1, { category: 'fact' })
    return hits
      .flatMap((hit) => {
        const [other] = this.getFacts([Number(hit.fields.source_id)])
        return other && other.id !== fact.id ? [{ fact: other, distance: hit.score }] : []
      })
      .slice(0, limit)
  }

  /**
   * Index what a write changed. The vectors are only an index: a failure here does
   * not fail the write, and `syncVectors` fills the gap later.
   */
  private async storeVectors(ids: number[]): Promise<void> {
    if (!this.vectors) {
      this.allVectors = false
      return
    }
    try {
      for (const statement of this.searchable(ids)) {
        // A fact that was just replaced is still stored as one that holds.
        if (statement.kind === 'past') this.dropVectors([vectorId('fact', statement.id)])
        await this.putVector(statement)
      }
    } catch (err) {
      this.allVectors = false
      logger.warn(`vector write failed; keyword search still works: ${err instanceof Error ? err.message : err}`)
    }
  }

  /** Whether the vector was stored. */
  private async putVector(statement: Searchable): Promise<boolean> {
    const vec = await generateEmbedding(statement.text, 'document')
    if (!vec || !this.vectors) {
      this.allVectors = false
      return false
    }
    this.vectors.insert(VECTOR_COLLECTION, vectorId(statement.kind, statement.id), vec, {
      category: statement.kind,
      source_id: String(statement.id),
      text_hash: textHash(statement),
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

    const wanted = new Map(
      this.searchable().map((statement) => [vectorId(statement.kind, statement.id), statement] as const),
    )
    for (const id of stored.keys()) {
      if (wanted.has(id)) continue
      this.vectors?.delete(VECTOR_COLLECTION, id)
      result.removed += 1
    }
    for (const [id, statement] of wanted) {
      if (stored.get(id) === textHash(statement)) continue
      // A write in the meantime has stored its own.
      const [now] = this.searchable([statement.id])
      if (now?.kind !== statement.kind || now.text !== statement.text) continue
      // Switched off or the model is not usable: the next sync picks up from here.
      if (!(await this.putVector(statement))) return result
      result.added += 1
    }
    this.allVectors = true
    return result
  }
}

// =============================================================================
// Rows to objects
// =============================================================================

const toFact = ({ project, project_name, tags, ...row }: FactRow): MemoryFact => ({
  ...row,
  // A project taken off the list still has its folder's name.
  project: project === null ? null : { path: project, name: project_name ?? path.basename(project) },
  tags: tags?.split('\n') ?? [],
})

const orNull = (text: string | undefined): string | null => text?.trim() || null

// =============================================================================
// Text identity
// =============================================================================

const BETWEEN_WORDS = /[\s\p{P}]+/gu
const SPACE_BESIDE_CJK = /(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu

/** The words of a text, whatever the spacing, punctuation and letter case. */
export function textKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(BETWEEN_WORDS, ' ').replace(SPACE_BESIDE_CJK, '').trim()
}

/**
 * What a name is known by: lowercase, any run of other characters than letters and
 * digits a single dash. "MacBook Air" and "macbook-air" are one name. Letters of every
 * script count, so "大卫" and "José" are names too.
 */
export function nameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
}

type Said = Pick<PastStatement, 'text' | 'replaced_because'>

/** What an earlier statement is found by: what it said, and why that changed. */
export function pastText(past: Said): string {
  return past.replaced_because ? `${past.text}\n${past.replaced_because}` : past.text
}

// =============================================================================
// What the two indexes are made from
// =============================================================================

/** A statement as both indexes hold it. */
interface Searchable {
  id: number
  /** 'past' once something has taken its place. */
  kind: 'fact' | 'past'
  text: string
}

const vectorId = (kind: Searchable['kind'], id: number): string => `${kind}:${id}`

const textHash = (statement: Searchable): string => createHash('sha1').update(statement.text).digest('hex')

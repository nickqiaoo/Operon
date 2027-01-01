/**
 * Memory search. What comes back is facts, few and only when they fit:
 *
 *   1. candidates — by keywords and by meaning, over what facts say now and what
 *      they said before, fused by rank (Reciprocal Rank Fusion)
 *   2. a reranker reads the query with each candidate and says how well it answers;
 *      what scores too low is dropped
 *   3. when nothing answers, the facts about the same thing, marked as such. A bare
 *      topic like "tennis" asks nothing, so the reranker finds that no fact answers it
 *
 * What is about the same thing is decided by the distance of the vectors. That is also
 * how it goes without the reranker (its model is not here, or it failed), and without
 * vectors everything found by keyword fits.
 */

import { hasTimeBounds, pastText, type MemoryEngine, type MemoryReadFilter, type StatementHit } from '../engine.js'
import type { MemoryFact, MemoryFactHit, PastStatement } from '../types.js'
import { getEmbeddingConfig } from '../../vector/embeddings.js'
import { rerank } from '../../vector/reranker.js'

export interface MemorySearchOpts {
  filter?: MemoryReadFilter
  /** Most facts to return. */
  limit?: number
}

const DEFAULT_LIMIT = 5
const RRF_K = 60
/** How many hits each search brings in. */
const HITS_PER_SOURCE = 30
/** How many facts the reranker reads. It takes about 12 ms each. */
const RERANK_CANDIDATES = 20

/**
 * A fact scoring lower does not answer the query. Measured with hs-rerank-1 on
 * real questions; another model needs another number.
 */
const MIN_RERANK_SCORE = 0.3

/**
 * A fact about the same thing scores low but not nothing. Distance alone cannot tell:
 * in a memory about one product everything is near.
 */
const MIN_RELATED_SCORE = 0.003

/**
 * A vector hit is about the same thing as the query when it is close by itself and not
 * far behind the closest one. Measured with EmbeddingGemma 2.
 */
const MAX_VECTOR_DISTANCE = 0.33
const MAX_BEHIND_CLOSEST = 0.1

/** A fact some statement of which matched. */
interface Candidate {
  fact: MemoryFact
  /** Its earlier statements that matched, the best first. */
  past: PastStatement[]
  /** Whether what it says now matched better than what it said before. */
  nowFirst: boolean
}

export async function memorySearch(
  engine: MemoryEngine,
  query: string,
  opts: MemorySearchOpts = {},
): Promise<MemoryFactHit[]> {
  const limit = opts.limit ?? DEFAULT_LIMIT
  const filter = opts.filter ?? {}
  const useModels = getEmbeddingConfig().enabled

  const keyword = engine.searchText(query, HITS_PER_SOURCE, filter)
  const vector = useModels ? await engine.searchVector(query, HITS_PER_SOURCE, filter) : []
  const hits = fuseByRank([keyword, vector])

  const candidates = toCandidates(engine, hits).slice(0, Math.max(RERANK_CANDIDATES, limit))
  const ranked = useModels ? await rankCandidates(query, candidates) : null
  let found: Found[]
  if (!ranked) {
    found = withoutReranker(engine, query, filter, candidates, vector)
  } else {
    found = ranked.filter((hit) => hit.score >= MIN_RERANK_SCORE)
    if (found.length === 0) {
      const near = sameTopic(engine, query, filter, vector)
      found = ranked
        .filter((hit) => hit.score >= MIN_RELATED_SCORE && near.has(hit.fact.id))
        .map((hit) => ({ ...hit, only_related: true }))
    }
  }

  const top = found.slice(0, limit)
  const changes = engine.countChanges(top.map((hit) => hit.fact.id))
  return top.map((hit) => ({ ...hit, changes: changes.get(hit.fact.id) ?? 0 }))
}

type Found = Omit<MemoryFactHit, 'changes'>

function toCandidates(engine: MemoryEngine, hits: StatementHit[]): Candidate[] {
  const order = [...new Set(hits.map((hit) => hit.fact_id))]
  return engine.getFacts(order).map((fact) => {
    const own = hits.filter((hit) => hit.fact_id === fact.id)
    const said = own.some((hit) => hit.id !== fact.id) ? engine.getPast(fact.id) : []
    return {
      fact,
      past: own.flatMap((hit) => said.find((past) => past.id === hit.id) ?? []),
      nowFirst: own[0]?.id === fact.id,
    }
  })
}

/**
 * Score each fact by its best statement, the best first. When that is an earlier one,
 * it comes along: without it the fact would look unrelated to the query. Null when the
 * reranker cannot be used.
 */
async function rankCandidates(query: string, candidates: Candidate[]): Promise<(Found & { score: number })[] | null> {
  if (candidates.length === 0) return []
  const statements = candidates.flatMap(({ fact, past }) => [
    { fact, past: undefined, text: fact.text },
    ...past.map((earlier) => ({ fact, past: earlier, text: pastText(earlier) })),
  ])
  const scores = await rerank(
    query,
    statements.map((statement) => statement.text),
  )
  if (!scores) return null

  const best = new Map<number, { score: number; past?: PastStatement; fact: MemoryFact }>()
  statements.forEach(({ fact, past }, i) => {
    const score = scores[i]!
    const known = best.get(fact.id)
    if (!known || score > known.score) best.set(fact.id, { fact, past, score })
  })
  return [...best.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ fact, past, score }) => ({ fact, score, ...(past && { matched_past: past }) }))
}

/**
 * What fits, in the order it was found. A date or tag filter already says what is
 * wanted, and without all vectors distance cannot tell.
 */
function withoutReranker(
  engine: MemoryEngine,
  query: string,
  filter: MemoryReadFilter,
  candidates: Candidate[],
  vector: StatementHit[],
): Found[] {
  const all = vector.length === 0 || !engine.vectorsComplete || hasTimeBounds(filter) || filter.tag !== undefined
  const near = all ? null : sameTopic(engine, query, filter, vector)
  return candidates
    .filter(({ fact }) => !near || near.has(fact.id))
    .map(({ fact, past, nowFirst }) => ({ fact, ...(!nowFirst && past[0] && { matched_past: past[0] }) }))
}

/**
 * The ids of the facts about the same thing as the query. Some word of a query is in
 * many facts, so a keyword hit says little by itself: it needs a close meaning or
 * every word.
 */
function sameTopic(engine: MemoryEngine, query: string, filter: MemoryReadFilter, vector: StatementHit[]): Set<number> {
  const max = Math.min(MAX_VECTOR_DISTANCE, (vector[0]?.distance ?? 0) + MAX_BEHIND_CLOSEST)
  const everyWord = engine.searchText(query, HITS_PER_SOURCE, filter, 'all')
  return new Set([...vector.filter((hit) => hit.distance! <= max), ...everyWord].map((hit) => hit.fact_id))
}

/**
 * What counts as close to a fact: near in distance, and the reranker finds it fitting as
 * an answer. Distance alone cannot tell, facts of one product are all near each other.
 * Measured on 45 facts that had really changed: 43 are found, and a fact that changes
 * nothing comes with two others on average. Having a tag in common told nothing more.
 */
const SIMILAR_CANDIDATES = 10
const SIMILAR_DISTANCE = 0.2
const SIMILAR_SCORE = 0.75
/** The distance that has to do without the reranker. */
const SIMILAR_DISTANCE_ALONE = 0.15

/** Facts that may be about the same thing as one just written, the likeliest first. */
export async function similarFacts(engine: MemoryEngine, fact: MemoryFact, limit: number): Promise<MemoryFact[]> {
  const near = await engine.findSimilarFacts(fact, SIMILAR_CANDIDATES)
  const scores =
    near.length > 0
      ? await rerank(
          fact.text,
          near.map((found) => found.fact.text),
        )
      : null
  const similar = scores
    ? near
        .map((found, i) => ({ ...found, score: scores[i]! }))
        .filter(({ distance, score }) => distance <= SIMILAR_DISTANCE && score >= SIMILAR_SCORE)
        .sort((a, b) => b.score - a.score)
    : near.filter(({ distance }) => distance <= SIMILAR_DISTANCE_ALONE)
  return similar.slice(0, limit).map((found) => found.fact)
}

/** Most facts a listing returns. */
const LISTED = 100

/**
 * List by filter alone, with no query to rank against: the newest first. With dates,
 * what was learned then and has been replaced since comes after, with what holds now.
 */
export function memoryBrowse(engine: MemoryEngine, filter: MemoryReadFilter): MemoryFactHit[] {
  const found: Found[] = engine.listFacts(filter, LISTED).map((fact) => ({ fact }))
  if (hasTimeBounds(filter)) {
    for (const { fact, past } of engine.listPast(filter, LISTED)) {
      if (!found.some((hit) => hit.fact.id === fact.id)) found.push({ fact, matched_past: past })
    }
  }
  const changes = engine.countChanges(found.map((hit) => hit.fact.id))
  return found.map((hit) => ({ ...hit, changes: changes.get(hit.fact.id) ?? 0 }))
}

/** Reciprocal Rank Fusion over ranked lists: each hit scores Σ 1 / (k + rank). Best first. */
function fuseByRank(lists: StatementHit[][]): StatementHit[] {
  const fused = new Map<number, { hit: StatementHit; score: number }>()
  for (const hits of lists) {
    hits.forEach((hit, rank) => {
      const score = (fused.get(hit.id)?.score ?? 0) + 1 / (RRF_K + rank + 1)
      fused.set(hit.id, { hit, score })
    })
  }
  return [...fused.values()].sort((a, b) => b.score - a.score).map(({ hit }) => hit)
}

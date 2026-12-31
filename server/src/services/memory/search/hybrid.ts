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
  // Keywords first, then with the vectors, so the two ways of searching weigh the same.
  const hits = fuseByRank([fuseByRank([keyword.now, keyword.past]), vector])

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
    const said = own.some((hit) => hit.past_id !== undefined) ? engine.getPast(fact.id) : []
    return {
      fact,
      past: own.flatMap((hit) => said.find((past) => past.id === hit.past_id) ?? []),
      nowFirst: own[0]?.past_id === undefined,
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
    { fact, past: undefined, text: `${fact.page}: ${fact.text}` },
    ...past.map((earlier) => ({ fact, past: earlier, text: `${fact.page}: ${pastText(earlier)}` })),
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
 * What fits, in the order it was found. A date or page filter already says what is
 * wanted, and without all vectors distance cannot tell.
 */
function withoutReranker(
  engine: MemoryEngine,
  query: string,
  filter: MemoryReadFilter,
  candidates: Candidate[],
  vector: StatementHit[],
): Found[] {
  const all = vector.length === 0 || !engine.vectorsComplete || hasTimeBounds(filter) || Boolean(filter.pages?.length)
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
  return new Set(
    [...vector.filter((hit) => hit.distance! <= max), ...everyWord.now, ...everyWord.past].map((hit) => hit.fact_id),
  )
}

/**
 * What counts as close when a fact is written: near in distance, and the reranker finds
 * it as fitting as an answer. Distance alone cannot tell, facts of one product are all
 * near each other. Measured on 45 facts that had really changed: 41 are found, and a
 * fact that changes nothing is still asked about six times in ten.
 */
const SIMILAR_CANDIDATES = 10
const SIMILAR_DISTANCE = 0.2
const SIMILAR_SCORE = 0.9
/** The distance that has to do without the reranker. */
const SIMILAR_DISTANCE_ALONE = 0.15

/** Facts that may be about the same thing as a new one, the likeliest first. */
export async function similarFacts(
  engine: MemoryEngine,
  text: string,
  page: string,
  limit: number,
): Promise<MemoryFact[]> {
  const near = await engine.findSimilarFacts(text, page, SIMILAR_CANDIDATES)
  const scores =
    near.length > 0
      ? await rerank(
          text,
          near.map(({ fact }) => fact.text),
        )
      : null
  const similar = scores
    ? near
        .map((found, i) => ({ ...found, score: scores[i]! }))
        .filter(({ distance, score }) => distance <= SIMILAR_DISTANCE && score >= SIMILAR_SCORE)
        .sort((a, b) => b.score - a.score)
    : near.filter(({ distance }) => distance <= SIMILAR_DISTANCE_ALONE)
  return similar.slice(0, limit).map(({ fact }) => fact)
}

/** Most facts a listing returns. */
const LISTED = 100

/**
 * List by filter alone, with no query to rank against: the newest first. With dates,
 * facts that became something else since come after, with what they said then.
 */
export function memoryBrowse(engine: MemoryEngine, filter: MemoryReadFilter): MemoryFactHit[] {
  const found: Found[] = engine.listFacts(filter, LISTED).map((fact) => ({ fact }))
  if (hasTimeBounds(filter)) {
    for (const past of engine.listPast(filter, LISTED)) {
      if (found.some((hit) => hit.fact.id === past.fact_id)) continue
      const fact = engine.getFact(past.fact_id)
      if (fact) found.push({ fact, matched_past: past })
    }
  }
  const changes = engine.countChanges(found.map((hit) => hit.fact.id))
  return found.map((hit) => ({ ...hit, changes: changes.get(hit.fact.id) ?? 0 }))
}

/** Reciprocal Rank Fusion over ranked lists: each hit scores Σ 1 / (k + rank). Best first. */
function fuseByRank(lists: StatementHit[][]): StatementHit[] {
  const fused = new Map<string, { hit: StatementHit; score: number }>()
  for (const hits of lists) {
    hits.forEach((hit, rank) => {
      const key = `${hit.fact_id}:${hit.past_id ?? ''}`
      const known = fused.get(key)
      const score = (known?.score ?? 0) + 1 / (RRF_K + rank + 1)
      fused.set(key, { hit, score })
    })
  }
  return [...fused.values()].sort((a, b) => b.score - a.score).map(({ hit }) => hit)
}

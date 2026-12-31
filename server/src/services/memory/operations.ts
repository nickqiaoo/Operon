/**
 * The memory tools agents get: search, history, write.
 *
 * Conversations and the background extractor both reach them through the memory MCP
 * server (`routes/memory-mcp.ts`), which calls `dispatchMemoryTool` below. What the
 * tools answer is plain text, one line a fact: a model reads it, no program does.
 */

import { hasTimeBounds, isUserPage, normalizeSlugKey, type MemoryEngine, type MemoryReadFilter } from './engine.js'
import { memoryBrowse, memorySearch, similarFacts } from './search/hybrid.js'
import { USER_SLUG, type MemoryFact, type MemoryFactHit, type PastStatement } from './types.js'

// =============================================================================
// Arguments
// =============================================================================

const DAY_MS = 86_400_000

/** A day a model gives, "2025-07-16", as epoch ms at UTC midnight. Undefined when left out. */
function parseDay(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const day = typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value.trim())?.[0] : undefined
  const time = day ? Date.parse(`${day}T00:00:00Z`) : NaN
  // Date.parse turns 02-30 into 03-02.
  if (Number.isNaN(time) || formatDay(time) !== day) {
    throw new Error(`${field} must be a date like "2025-07-16", got ${JSON.stringify(value)}`)
  }
  return time
}

function parseText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function parseTexts(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`${field} must be an array of strings`)
  }
  return value.map((item) => item.trim()).filter(Boolean)
}

/** Fact ids as the tools show them: 12, "12" or "#12", one or several. */
function parseIds(value: unknown, field: string): number[] {
  if (value === undefined || value === null) return []
  const ids = (Array.isArray(value) ? value : [value]).map((item) => Number(String(item).replace(/^#/, '')))
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new Error(`${field} must be a fact id from memory_search, e.g. 12`)
  }
  return ids
}

// =============================================================================
// Answers
// =============================================================================

const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** "#12 acme-voice: The voice button is off by default. (since 2026-12-14, changed once)" */
function factLine(fact: MemoryFact, changes = 0): string {
  const notes = [
    fact.since === null ? `noted ${formatDay(fact.created_at)}` : `since ${formatDay(fact.since)}`,
    changes > 0 && `changed ${changes === 1 ? 'once' : `${changes} times`}`,
  ].filter(Boolean)
  return `#${fact.id} ${fact.page}: ${fact.text} (${notes.join(', ')})`
}

function period({ since, until }: Pick<PastStatement, 'since' | 'until'>): string {
  if (since !== null && until !== null) return ` (${formatDay(since)} to ${formatDay(until)})`
  if (until !== null) return ` (until ${formatDay(until)})`
  return since !== null ? ` (from ${formatDay(since)})` : ''
}

function pastLine(past: PastStatement): string {
  return `  before${period(past)}: ${past.text}${past.replaced_because ? ` Changed because: ${past.replaced_because}` : ''}`
}

function hitLines({ fact, changes, matched_past }: MemoryFactHit): string {
  return [factLine(fact, changes), ...(matched_past ? [pastLine(matched_past)] : [])].join('\n')
}

const NOTHING = 'Nothing in memory about this.'

/** Above facts that do not answer the query, so that they are not taken for an answer. */
const ONLY_RELATED = 'Nothing in memory answers this directly. The closest to it:'
const RELATED_SHOWN = 3

// =============================================================================
// memory_search
// =============================================================================

export async function execMemorySearch(
  engine: MemoryEngine,
  args: { query?: unknown; page?: unknown; since?: unknown; until?: unknown },
): Promise<string> {
  const query = parseText(args.query)
  const page = parseText(args.page)
  const lastDay = parseDay(args.until, 'until')
  const filter: MemoryReadFilter = {
    since: parseDay(args.since, 'since'),
    // The last day counts to its end.
    until: lastDay === undefined ? undefined : lastDay + DAY_MS - 1,
  }
  if (!query && !page && !hasTimeBounds(filter)) {
    throw new Error('query is required unless page, since or until is given')
  }
  if (filter.since !== undefined && filter.until !== undefined && filter.since > filter.until) {
    throw new Error('since must not be after until')
  }

  if (page) {
    const slug = engine.resolveSlug(page)
    if (!slug) return `There is no page "${page}".`
    const inside = engine.pagesIn(slug)
    if (inside.length > 0 && !query && !hasTimeBounds(filter)) return describeFolder(engine, slug, inside)
    filter.pages = inside.length > 0 ? inside : [slug]
  }

  const hits = query ? await memorySearch(engine, query, { filter }) : memoryBrowse(engine, filter)
  if (hits.length === 0) return NOTHING
  if (hits[0]!.only_related) return [ONLY_RELATED, ...hits.slice(0, RELATED_SHOWN).map(hitLines)].join('\n')
  return hits.map(hitLines).join('\n')
}

function describeFolder(engine: MemoryEngine, slug: string, inside: string[]): string {
  const pages = [...inside].sort().map((name) => {
    const about = engine.getPage(name)?.about
    return `- ${name}${about ? `: ${about}` : ''}`
  })
  return [`"${slug}" is a folder with these pages:`, ...pages].join('\n')
}

// =============================================================================
// memory_history
// =============================================================================

export function execMemoryHistory(engine: MemoryEngine, args: { id?: unknown }): string {
  const [id] = parseIds(args.id, 'id')
  if (id === undefined) throw new Error('id is required: a fact id from memory_search')
  const fact = engine.getFact(id)
  if (!fact) return `There is no fact #${id}.`

  const past = engine.getPast(id)
  const first = (past[0] ?? fact).reason
  return [
    `${factLine(fact, past.length)}${past.length === 0 && fact.reason ? ` Because: ${fact.reason}` : ''}`,
    ...(past.length === 0 ? ['It has not changed since it was written.'] : ['Earlier, oldest first:']),
    ...past.map((statement, i) => {
      const because = i === 0 && first ? ` Because: ${first}` : ''
      const changed = statement.replaced_because ? ` Changed because: ${statement.replaced_because}` : ''
      return `-${period(statement)} ${statement.text}${because}${changed}`
    }),
  ].join('\n')
}

// =============================================================================
// memory_write
// =============================================================================

/**
 * How many close facts a write asks about first. Closeness only finds what to ask
 * about: whether the new fact replaces one, repeats it or stands beside it is for the
 * agent to say.
 */
const SIMILAR_SHOWN = 3

/** Past this a text is no single fact. Chinese says about twice as much per character. */
const MAX_FACT_LENGTH = 200
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

function factLength(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0
  return cjk + (text.length - cjk) / 2
}

/** Caller-side facts about a write that the model does not (and should not) supply. */
export interface MemoryToolContext {
  /** Where the write came from, e.g. "chat:123". */
  source?: string
}

interface WriteArgs {
  page?: unknown
  fact?: unknown
  reason?: unknown
  date?: unknown
  replaces?: unknown
  is_new?: unknown
  folder?: unknown
  about?: unknown
  aliases?: unknown
  forget?: unknown
}

export async function execMemoryWrite(
  engine: MemoryEngine,
  args: WriteArgs,
  ctx: MemoryToolContext = {},
): Promise<string> {
  const [forget] = parseIds(args.forget, 'forget')
  if (forget !== undefined) {
    const fact = engine.getFact(forget)
    if (!fact || !engine.deleteFact(forget)) return `There is no fact #${forget}.`
    return `Forgotten, with its history: ${fact.text}`
  }

  const text = parseText(args.fact)
  if (!text) throw new Error('fact is required')
  const reason = parseText(args.reason)
  if (!reason) throw new Error('reason is required')
  if (factLength(text) > MAX_FACT_LENGTH) {
    return (
      'Not written: this is too long for one fact. A fact is one sentence about one thing. Write each thing as a ' +
      'fact of its own, keep what is true now, and leave out how it came about.'
    )
  }

  const input = { text, reason, source: ctx.source, since: parseDay(args.date, 'date') }
  const replaces = parseIds(args.replaces, 'replaces')
  const page = parseText(args.page)
  if (!page && replaces.length === 0) throw new Error('page is required: the page the fact belongs on')
  const known = engine.getFacts(replaces)
  const unknown = replaces.filter((id) => !known.some((fact) => fact.id === id))
  if (unknown.length > 0) return `Not written: there is no fact #${unknown.join(', #')}. Search for the right id.`

  const target = page ? choosePage(engine, page, parseText(args.folder)) : null
  if (target && 'answer' in target) return target.answer

  if (replaces.length === 0 && target) {
    const same = target.exists ? engine.findSameFact(target.slug, text) : undefined
    if (same) return `Already in memory: ${factLine(same)}`
    if (args.is_new !== true) {
      const similar = await similarFacts(engine, text, target.slug, SIMILAR_SHOWN)
      if (similar.length > 0) return askAboutSimilar(similar)
    }
  }

  if (target) {
    if (!target.exists) await engine.createPage(target.slug, { about: parseText(args.about), parent: target.folder })
    else if (target.folder) await engine.setParent(target.slug, target.folder)
    for (const alias of parseTexts(args.aliases, 'aliases')) engine.recordAlias(alias, target.slug)
  }
  if (replaces.length > 0) {
    const fact = await engine.replaceFacts(replaces, input, target?.slug)
    return `Written: ${factLine(fact, engine.getPast(fact.id).length)}`
  }
  const { fact } = await engine.addFact(target!.slug, input)
  return `Written: ${factLine(fact)}`
}

function askAboutSimilar(facts: MemoryFact[]): string {
  return [
    'Not written yet. Memory already has something close:',
    ...facts.map((fact) => factLine(fact)),
    'If one of these already says it, leave it at that. If the new fact and one of these cannot both be true, call ' +
      'again with replaces set to its id. If both are true, call again with is_new: true.',
  ].join('\n')
}

type PageChoice =
  | {
      slug: string
      exists: boolean
      /** The folder to put it in, when it is not there yet. */
      folder?: string
    }
  | { answer: string }

/** The page a write goes to, or what to tell the agent when that is not clear. */
function choosePage(engine: MemoryEngine, name: string, folderName: string): PageChoice {
  if (isUserPage(name)) {
    if (folderName) throw new Error(`"${USER_SLUG}" is in no folder. Leave folder out.`)
    return { slug: USER_SLUG, exists: engine.getPage(USER_SLUG) !== null }
  }

  const folder = folderName ? chooseFolder(engine, folderName) : undefined
  if (folder && normalizeSlugKey(name) === normalizeSlugKey(folder)) {
    throw new Error('page must name a page in the folder, not the folder itself')
  }
  const wanted = folder ? insideName(folder, name) : name
  const slug = engine.resolveSlug(wanted)
  if (!slug) return { slug: wanted, exists: false, folder: folder ?? folderByName(engine, wanted) }

  const inside = engine.pagesIn(slug)
  if (inside.length > 0) {
    return {
      answer: `Not written: ${describeFolder(engine, slug, inside)}\nCall again with one of them as page, or with a short new name and folder: "${slug}".`,
    }
  }
  return { slug, exists: true, folder: folder === engine.getPage(slug)?.parent ? undefined : folder }
}

function chooseFolder(engine: MemoryEngine, name: string): string {
  const slug = engine.resolveSlug(name) ?? name
  if (isUserPage(slug)) throw new Error(`"${USER_SLUG}" is no folder. Leave folder out.`)
  const parent = engine.getPage(slug)?.parent
  if (parent) throw new Error(`"${slug}" is a page in "${parent}". Folders are one level deep: use folder "${parent}".`)
  return slug
}

/** A page in a folder starts with the folder's name, so "voice" of two projects are two pages. */
function insideName(folder: string, name: string): string {
  return normalizeSlugKey(name).startsWith(`${normalizeSlugKey(folder)}-`) ? name : `${folder}-${name}`
}

/** The folder a new page belongs in by its name: "acme-voice" goes in "acme". */
function folderByName(engine: MemoryEngine, name: string): string | undefined {
  const key = normalizeSlugKey(name)
  return engine
    .listNames()
    .filter(({ slug }) => key.startsWith(`${normalizeSlugKey(slug)}-`) && engine.pagesIn(slug).length > 0)
    .sort((a, b) => b.slug.length - a.slug.length)[0]?.slug
}

// =============================================================================
// Tool list
// =============================================================================

export interface MemoryMcpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const MEMORY_MCP_TOOLS: MemoryMcpTool[] = [
  {
    name: 'memory_search',
    description:
      'Search long-term memory by keywords and by meaning. Returns the few facts that answer the query, one line each: its id, the page it is on, what is true now, since when, and how often it changed. When what a fact said before is what matched, that comes with it as "before". When nothing answers the query, up to three facts about the same thing are shown and said to be only that. With page and no query, everything on that page is listed; with since or until and no query, what became true in that time.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'One question in plain words, or keywords, in the language the user speaks. Search for separate things separately.',
        },
        page: { type: 'string', description: 'Only this page, or the pages in this folder.' },
        since: { type: 'string', description: 'Only what became true on or after this day, "YYYY-MM-DD".' },
        until: { type: 'string', description: 'Only what became true on or before this day, "YYYY-MM-DD".' },
      },
    },
  },
  {
    name: 'memory_history',
    description:
      'How one fact came to be what it is: everything it said before, from when to when, and why it changed. Use it when a fact from memory_search has changed and the question is about the change.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: 'The fact id from memory_search.' } },
      required: ['id'],
    },
  },
  {
    name: 'memory_write',
    description:
      'Write one fact to long-term memory, or change one. A fact is one sentence about one thing that is true now; several things are several calls. When something changed, pass the id of the old fact in replaces: it is then rewritten, and what it said stays in its history. If memory already has something close, nothing is written yet and you are asked which of the two it is.',
    inputSchema: {
      type: 'object',
      properties: {
        page: {
          type: 'string',
          description:
            'The page the fact belongs on: "user" for the person themselves and what they want everywhere, otherwise the name of its subject, a project, person, service, account or device, or a lasting part of one ("acme-voice"). Named after what stays the same, never after what happened.',
        },
        fact: {
          type: 'string',
          description:
            'What is true now, in one sentence that names its subject and makes sense on its own, in the language the user speaks. For something that ended, say that it ended.',
        },
        reason: {
          type: 'string',
          description:
            "Why it is so, or why it changed, in one short sentence: the user's own words, or what was observed. Not why it is worth remembering.",
        },
        date: {
          type: 'string',
          description:
            'The day it became true or was decided, "YYYY-MM-DD". Work it out from the conversation; leave it out only when it cannot be known.',
        },
        replaces: {
          type: 'array',
          items: { type: 'number' },
          description:
            'Ids of the facts this one takes the place of, because they cannot be true together with it or say the same. Not for facts that are still true.',
        },
        is_new: {
          type: 'boolean',
          description: 'true after you were shown close facts and the new one is true beside them.',
        },
        folder: {
          type: 'string',
          description: 'For a page about one part of something big: the folder that gathers its parts, e.g. "acme".',
        },
        about: { type: 'string', description: 'For a new page: what it is for, in one line.' },
        aliases: {
          type: 'array',
          items: { type: 'string' },
          description: 'Other names the user calls the subject of the page by, such as in another language.',
        },
        forget: {
          type: 'number',
          description:
            'The id of a fact to delete for good, history included. Only when the user asks to forget it; used alone.',
        },
      },
    },
  },
]

export async function dispatchMemoryTool(
  engine: MemoryEngine,
  name: string,
  args: Record<string, unknown>,
  ctx: MemoryToolContext = {},
): Promise<string> {
  switch (name) {
    case 'memory_search':
      return execMemorySearch(engine, args)
    case 'memory_history':
      return execMemoryHistory(engine, args)
    case 'memory_write':
      return execMemoryWrite(engine, args, ctx)
    default:
      throw new Error(`Unknown memory tool: ${name}`)
  }
}

/**
 * The memory tools agents get: search, history, write.
 *
 * Conversations and the background extractor both reach them through the memory MCP
 * server (`routes/memory-mcp.ts`), which calls `dispatchMemoryTool` below. What the
 * tools answer is plain text, one line a fact: a model reads it, no program does.
 */

import { hasTimeBounds, nameKey, textKey, type MemoryEngine, type MemoryReadFilter } from './engine.js'
import { memoryBrowse, memorySearch, similarFacts } from './search/hybrid.js'
import type { MemoryFact, MemoryFactHit, MemoryKind, PastStatement } from './types.js'

// =============================================================================
// Arguments
// =============================================================================

/** The start of a day a model gives, "2025-07-16", or of the day after it. Undefined when left out. */
function parseDay(value: unknown, field: string, after = 0): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const day = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim()) : null
  const start = (add: number) => new Date(Number(day![1]), Number(day![2]) - 1, Number(day![3]) + add).getTime()
  // 02-30 would be taken for 03-02.
  if (!day || formatDay(start(0)) !== day[0]) {
    throw new Error(`${field} must be a date like "2025-07-16", got ${JSON.stringify(value)}`)
  }
  return start(after)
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

/** The day a moment was where the user is, "2025-07-16". */
function formatDay(ms: number): string {
  const date = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** What a fact is listed under: where a preference applies, or the tags of a fact. */
function heading(fact: MemoryFact): string {
  if (fact.kind === 'preference') return `preference, ${fact.project ? `project ${fact.project.name}` : EVERYWHERE}: `
  return fact.tags.length > 0 ? `${fact.tags.join(', ')}: ` : ''
}

/** "#12 acme, voice: The voice button is off by default. (noted 2026-12-14, changed once)" */
function factLine(fact: MemoryFact, changes = 0): string {
  const changed = changes > 0 ? `, changed ${changes === 1 ? 'once' : `${changes} times`}` : ''
  return `#${fact.id} ${heading(fact)}${fact.text} (noted ${formatDay(fact.learned_at)}${changed})`
}

const because = (reason: string | null): string => (reason ? ` Because: ${reason}` : '')

function pastLine(past: PastStatement): string {
  const changed = ` Changed ${formatDay(past.replaced_at)}${past.replaced_because ? ` because: ${past.replaced_because}` : '.'}`
  return `  before (noted ${formatDay(past.learned_at)}): ${past.text}${changed}`
}

function hitLines({ fact, changes, matched_past }: MemoryFactHit): string {
  const now = `${factLine(fact, changes)}${because(fact.reason)}`
  return matched_past ? `${now}\n${pastLine(matched_past)}` : now
}

const NOTHING = 'Nothing in memory about this.'

/** Above facts that do not answer the query, so that they are not taken for an answer. */
const ONLY_RELATED = 'Nothing in memory answers this directly. The closest to it:'
const RELATED_SHOWN = 3

/** Most facts a listing without a query shows. */
const LISTED_SHOWN = 40

// =============================================================================
// memory_search
// =============================================================================

export async function execMemorySearch(
  engine: MemoryEngine,
  args: { query?: unknown; tag?: unknown; since?: unknown; until?: unknown },
): Promise<string> {
  const query = parseText(args.query)
  const tagName = parseText(args.tag)
  const dayAfter = parseDay(args.until, 'until', 1)
  const filter: MemoryReadFilter = {
    since: parseDay(args.since, 'since'),
    // The last day counts to its end.
    until: dayAfter === undefined ? undefined : dayAfter - 1,
  }
  if (!query && !tagName && !hasTimeBounds(filter)) {
    throw new Error('query is required unless tag, since or until is given')
  }
  if (filter.since !== undefined && filter.until !== undefined && filter.since > filter.until) {
    throw new Error('since must not be after until')
  }

  if (tagName) {
    const tag = engine.findTag(tagName)
    if (!tag) return `There is no tag "${tagName}". Search for it with a query.`
    filter.tag = tag.id
  }

  const hits = query ? await memorySearch(engine, query, { filter }) : memoryBrowse(engine, filter)
  if (hits.length === 0) return NOTHING
  if (hits[0]!.only_related) return [ONLY_RELATED, ...hits.slice(0, RELATED_SHOWN).map(hitLines)].join('\n')
  return [
    ...hits.slice(0, LISTED_SHOWN).map(hitLines),
    ...(hits.length > LISTED_SHOWN ? [`These are the newest ${LISTED_SHOWN}. Add a query to find others.`] : []),
  ].join('\n')
}

// =============================================================================
// memory_history
// =============================================================================

export function execMemoryHistory(engine: MemoryEngine, args: { id?: unknown }): string {
  const [id] = parseIds(args.id, 'id')
  if (id === undefined) throw new Error('id is required: a fact id from memory_search')
  const fact = engine.getFact(id)
  if (!fact) return `There is no fact #${id}.`

  const past = engine.getPast(fact.id)
  if (past.length === 0) {
    return `${factLine(fact)}${because(fact.reason)}\nIt has not changed since it was written.`
  }
  // Why a statement was so is told where it took the place of another.
  const began = (statement: PastStatement) =>
    past.some((other) => other.replaced_by === statement.id) ? '' : because(statement.reason)
  return [
    factLine(fact, past.length),
    'Earlier, oldest first:',
    ...past.map(
      (statement) =>
        `- #${statement.id} (noted ${formatDay(statement.learned_at)}): ${statement.text}${began(statement)}` +
        ` Replaced ${formatDay(statement.replaced_at)} by #${statement.replaced_by}` +
        (statement.replaced_because ? ` because: ${statement.replaced_because}` : '.'),
    ),
  ].join('\n')
}

// =============================================================================
// memory_write
// =============================================================================

/**
 * How many close facts a write shows. Closeness only finds what to look at: whether one
 * of them no longer holds is for the agent to say.
 */
const CLOSE_SHOWN = 5

/** Past this a text is no single fact. Chinese says about twice as much per character. */
const MAX_FACT_LENGTH = 200
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu

function factLength(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0
  return cjk + (text.length - cjk) / 2
}

/** The two scopes that are no project's name. */
const EVERYWHERE = 'everywhere'
const THIS_PROJECT = 'this project'

/** Caller-side facts about a write that the model does not (and should not) supply. */
export interface MemoryToolContext {
  /** Where the write came from, e.g. "chat:123". */
  source?: string
  /** The root path of the project that conversation works in. */
  project?: string | null
  /** When the conversation said it, for one that is read afterwards. Now, when left out. */
  learnedAt?: number
}

interface WriteArgs {
  text?: unknown
  reason?: unknown
  kind?: unknown
  scope?: unknown
  tags?: unknown
  replaces?: unknown
  id?: unknown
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

  const text = parseText(args.text)
  const [written] = parseIds(args.id, 'id')
  const replaces = parseIds(args.replaces, 'replaces').filter((id) => id !== written)
  const missing = [...replaces, ...(written === undefined ? [] : [written])].filter((id) => !engine.getFact(id))
  if (missing.length > 0) return `Nothing changed: there is no fact #${missing.join(', #')}. Search for the right id.`

  const before = replaces.flatMap((id) => engine.getFact(id) ?? [])
  if (written !== undefined) {
    if (text) throw new Error('id goes with replaces alone. To change a fact, put its id in replaces and leave id out')
    if (replaces.length === 0) throw new Error('replaces is required with id: the facts that no longer hold')
    const said = engine.getFact(written)!.text
    return replaced(engine, said, await engine.replaceWithFact(replaces, written), before)
  }

  if (!text) throw new Error('text is required')
  const reason = parseText(args.reason)
  if (!reason) throw new Error('reason is required')
  const kind = parseKind(args.kind)
  if (factLength(text) > MAX_FACT_LENGTH) {
    return (
      'Not written: this is too long for one fact. A fact is one sentence about one thing. Write each thing as a ' +
      'fact of its own, keep what is true now, and leave out how it came about.'
    )
  }
  const scope = kind === 'preference' ? chooseScope(engine, parseText(args.scope), ctx.project ?? null) : { path: null }
  if ('answer' in scope) return scope.answer

  const input = {
    text,
    reason,
    kind,
    tags: parseTexts(args.tags, 'tags'),
    project: scope.path,
    source: ctx.source,
    learned_at: ctx.learnedAt,
  }
  if (replaces.length > 0) {
    const fact = await engine.replaceFacts(replaces, input)
    return [replaced(engine, text, fact, before), ...(await showClose(engine, fact))].join('\n')
  }
  const { fact, added } = await engine.addFact(input)
  if (!added)
    return textKey(fact.text) === textKey(text) ? `Already in memory: ${factLine(fact)}` : saidLater(engine, fact)
  return [`Saved: ${factLine(fact)}`, ...(await showClose(engine, fact))].join('\n')
}

const withChanges = (engine: MemoryEngine, fact: MemoryFact): string =>
  factLine(fact, engine.countChanges([fact.id]).get(fact.id))

/** For a statement from an older conversation, which `fact` has taken the place of. */
const saidLater = (engine: MemoryEngine, fact: MemoryFact): string =>
  `Memory has something that was said later, which still holds: ${withChanges(engine, fact)}\n` +
  'What you wrote is in its history.'

/**
 * What writing `text` in the place of other facts did, `fact` being what holds now. The old
 * words are shown, so that a part of them that still holds is not lost.
 */
function replaced(engine: MemoryEngine, text: string, fact: MemoryFact, before: MemoryFact[]): string {
  if (textKey(fact.text) !== textKey(text)) return saidLater(engine, fact)
  const now = withChanges(engine, fact)
  const said = before.filter((old) => textKey(old.text) !== textKey(fact.text))
  if (said.length === 0) return `Updated: ${now}`
  return [
    `Replaced: ${now}`,
    'What it said before is in its history:',
    ...said.map((old) => `- ${old.text}`),
    'If part of that still holds and the new text leaves it out, write that part as a fact of its own.',
  ].join('\n')
}

async function showClose(engine: MemoryEngine, fact: MemoryFact): Promise<string[]> {
  const close = await similarFacts(engine, fact, CLOSE_SHOWN)
  if (close.length === 0) return []
  const later = close.filter((other) => other.learned_at > fact.learned_at)
  return [
    'Close to it in memory:',
    ...close.map((other) => `${factLine(other)}${because(other.reason)}`),
    `If one of these no longer holds now, call memory_write with id: ${fact.id} and replaces: [its id]. ` +
      'Otherwise there is nothing to do, also when one says the same.',
    ...(later.length > 0
      ? [
          `What you wrote was said before ${later.map((other) => `#${other.id}`).join(', ')}. ` +
            'If it no longer holds because of that, make the same call: what was said later is kept.',
        ]
      : []),
  ]
}

function parseKind(value: unknown): MemoryKind {
  const kind = parseText(value)
  if (kind !== 'preference' && kind !== 'fact') throw new Error('kind is required: "preference" or "fact"')
  return kind
}

/** The project a preference is for, null for everywhere, or what to tell the agent when that is not clear. */
function chooseScope(
  engine: MemoryEngine,
  scope: string,
  current: string | null,
): { path: string | null } | { answer: string } {
  const key = nameKey(scope)
  if (key === EVERYWHERE) return { path: null }
  if (key === nameKey(THIS_PROJECT) && current) return { path: current }
  const projects = engine.listProjects()
  const named = projects.find((project) => nameKey(project.name) === key)
  if (named) return { path: named.path }

  const problem = !scope
    ? 'a preference needs a scope'
    : key === nameKey(THIS_PROJECT)
      ? 'this conversation is not in a project'
      : `there is no project "${scope}"`
  const choices = [EVERYWHERE, ...(current ? [THIS_PROJECT] : []), ...projects.map((project) => project.name)]
  return { answer: `Not written: ${problem}. scope can be ${choices.map((name) => `"${name}"`).join(', ')}.` }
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
      'Search long-term memory by keywords and by meaning. Returns the few facts that answer the query, one line each: its id, its tags, what is true now, the day it was noted, how often it changed, and why it is so. When what a fact said before is what matched, that comes with it as "before". When nothing answers the query, up to three facts about the same thing are shown and said to be only that. With tag and no query, the facts that have it are listed; with since or until and no query, what was noted in that time.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'One question in plain words, or keywords, in the language the user speaks. Search for separate things separately.',
        },
        tag: { type: 'string', description: 'Only facts with this tag. Not every fact has one.' },
        since: { type: 'string', description: 'Only what was noted on or after this day, "YYYY-MM-DD".' },
        until: { type: 'string', description: 'Only what was noted on or before this day, "YYYY-MM-DD".' },
      },
    },
  },
  {
    name: 'memory_history',
    description:
      'How one fact came to be what it is: everything it said before, when that was noted, and why it changed. Use it when a fact from memory_search has changed and the question is about the change.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: 'The fact id from memory_search.' } },
      required: ['id'],
    },
  },
  {
    name: 'memory_write',
    description:
      'Save one thing to long-term memory, or change one. It is saved at once, and the answer shows what memory already has close to it, so there is no need to search first. When something changed, name the old one in replaces: the new one takes its place, and what the old one said stays in the history. Several things are several calls.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description:
            'What is true now, or how the user wants it done, in one sentence that names its subject and makes sense on its own, in the language the user speaks. When only part of something changed, say the part that still holds too. For something that ended, say that it ended. It may be read much later: where it matters when something is, write the date, worked out from the conversation.',
        },
        reason: {
          type: 'string',
          description:
            "Why it is so, or why it changed, in one short sentence: the user's own words, or what was observed. Not why it is worth remembering.",
        },
        kind: {
          type: 'string',
          enum: ['preference', 'fact'],
          description:
            '"preference": how the user wants things done from now on. Every conversation in its scope starts with it and goes by it. "fact": anything else, such as what something is, what was decided or turned down, what went wrong. It is seen by whoever searches for it.',
        },
        scope: {
          type: 'string',
          description: `For a preference, where it applies: "${EVERYWHERE}", "${THIS_PROJECT}", or the name of another project. Go by the reason the user has, not by what you happen to be working on: a reason that would hold in any project makes it "${EVERYWHERE}". When you cannot tell, "${THIS_PROJECT}".`,
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description:
            'One to three names to file it under, for looking through memory by topic. A search goes by the text and not by these, so leave them out when none fits. Each is seen on its own, apart from this fact and the other tags, so it has to say by itself what it means. Where a fact that memory showed you has a tag that fits, use that one. Not a kind of fact, a date or a state. "user" is only for what is lasting about the person and of use whatever a conversation is about, because every conversation starts by reading all of it. What they did, have or are interested in goes under its topic.',
        },
        replaces: {
          type: 'array',
          items: { type: 'number' },
          description:
            'Ids of what no longer holds because of this. Not for what is still true, nor for something that says the same. A preference the user dropped is replaced by a fact that says so.',
        },
        id: {
          type: 'number',
          description:
            'The id a write just gave you. Used with replaces and nothing else, when you see only then that what you wrote takes the place of something: saves writing it again.',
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

import type Database from 'better-sqlite3'

/**
 * Full-text search over conversations (`chat_search`, migration 0037).
 *
 * The index is kept in step with `chat_message_parts` by the storage layer
 * (`writeMessage`, chat deletion, orphan cleanup in sqlite.ts). Any new code
 * that writes the parts table directly must update `chat_search` in the same
 * transaction.
 *
 * Increment the version whenever the extraction below changes: storage
 * rebuilds the index in the background on the next start.
 */
export const CHAT_SEARCH_VERSION = 2

/** Part types that can produce index text. The backfill skips every other type in SQL. */
export const INDEXED_PART_TYPES = ['text', 'dynamic-tool'] as const

/** Tool inputs are capped: a command or a path is what people search for, not a whole file. */
const TOOL_INPUT_LIMIT = 1000

/** Mention markup the composer wraps around references; only the text inside is kept. */
const MENTION_TAGS = ['filepath']
const MENTION_MARKUP = new RegExp(`</?(?:${MENTION_TAGS.join('|')})>`, 'gi')

/** Text the app injects as a user message; it was not typed by the user. */
const INJECTED_PREFIXES = ['<background-task-done']

export interface ChatSearchEntry {
  kind: (typeof INDEXED_PART_TYPES)[number]
  text: string
}

/**
 * What a part contributes to the index, or null when it isn't indexed.
 *
 * Only finished parts count: a streaming reply is saved many times, and
 * indexing each save would rewrite its index rows over and over.
 */
export function toSearchText(value: unknown): ChatSearchEntry | null {
  if (!value || typeof value !== 'object') return null
  const part = value as Record<string, unknown>
  if (part.type === 'text') {
    // User text has no state; a reply's text is `streaming` until it is `done`.
    if (part.state != null && part.state !== 'done') return null
    if (typeof part.text !== 'string') return null
    if (INJECTED_PREFIXES.some((prefix) => part.text && (part.text as string).startsWith(prefix))) return null
    const text = part.text.replace(MENTION_MARKUP, '').trim()
    return text ? { kind: 'text', text } : null
  }
  if (part.type === 'dynamic-tool') {
    // Only the input: outputs are mostly logs and base64, and ~90% of the bytes.
    if (part.state !== 'output-available' && part.state !== 'output-error') return null
    if (part.input == null) return null
    const text = JSON.stringify(part.input).slice(0, TOOL_INPUT_LIMIT)
    return text ? { kind: 'dynamic-tool', text } : null
  }
  return null
}

/**
 * SQL that reduces a stored part (`p.payload`) to the fields `toSearchText`
 * reads, so the backfill never parses tool outputs in JS. Keep it in step with
 * the fields used above.
 */
export const SEARCH_FIELDS_SQL = `json_object(
  'type', p.payload ->> '$.type',
  'state', p.payload ->> '$.state',
  'text', p.payload ->> '$.text',
  'input', p.payload -> '$.input'
)`

export interface ChatSearchResult {
  providerId: string | null
  chatId: number
  title: string
  workspaceId: number | null
  workspaceName: string | null
  updatedAt: number
  /** The best hit in the chat; the match is wrapped in \u0001 … \u0002. Empty for a title-only match. */
  snippet: string
  matchRole: string | null
  matchCount: number
}

interface RankedRow extends Omit<ChatSearchResult, 'snippet'> {
  hitRowid: number | null
}

/** Below this length a trigram index can't help; those queries scan the text instead. */
const MIN_INDEXED_QUERY = 3
const MAX_RESULTS = 50
/** Characters of context kept on each side of a substring match. */
const LIKE_CONTEXT = 40

/**
 * Chats matching `query`, one row per chat: title matches first, then by the
 * rank of the chat's best hit. Only ordinary chats (`tp = 'chat'`).
 */
export function searchChats(db: Database.Database, query: string, limit = MAX_RESULTS): ChatSearchResult[] {
  const q = query.trim()
  if (!q) return []
  const indexed = Array.from(q).length >= MIN_INDEXED_QUERY
  const params = {
    q,
    pattern: '%' + q.replace(/[\\%_]/g, '\\$&') + '%',
    phrase: '"' + q.replaceAll('"', '""') + '"',
    limit: Math.max(1, Math.min(MAX_RESULTS, Math.trunc(limit) || MAX_RESULTS)),
  }
  const like = "LIKE @pattern ESCAPE '\\'"
  const hits = indexed
    ? 'SELECT rowid, chat_id, role, bm25(chat_search) AS score FROM chat_search WHERE chat_search MATCH @phrase'
    : `SELECT rowid, chat_id, role, 0 AS score FROM chat_search WHERE text ${like}`

  // Rank first, without snippets: snippet() on every hit costs ~15x the match
  // itself for a common word, and all but one hit per chat is thrown away.
  const ranked = db
    .prepare(
      `
    WITH hits AS MATERIALIZED (${hits}),
    ranked AS (
      SELECT *, row_number() OVER (PARTITION BY chat_id ORDER BY score, rowid) AS best,
             count(*) OVER (PARTITION BY chat_id) AS n
      FROM hits
    )
    SELECT c.id AS chatId, c.title, c.provider_id AS providerId, c.workspace_id AS workspaceId, w.name AS workspaceName,
           c.updated_at AS updatedAt, r.role AS matchRole, r.rowid AS hitRowid,
           coalesce(r.n, 0) + (c.title ${like}) AS matchCount
    FROM chats c
    LEFT JOIN ranked r ON r.chat_id = c.id AND r.best = 1
    LEFT JOIN workspaces w ON w.id = c.workspace_id
    WHERE c.tp = 'chat' AND (c.scope_kind IS NULL OR c.first_started_at IS NOT NULL) AND (r.best = 1 OR c.title ${like})
    ORDER BY (c.title ${like}) DESC, r.score, c.updated_at DESC, c.id DESC
    LIMIT @limit
  `,
    )
    .all(params) as RankedRow[]

  const ids = ranked.flatMap((row) => (row.hitRowid == null ? [] : [row.hitRowid]))
  const snippets = new Map<number, string>()
  if (ids.length) {
    const pos = 'instr(lower(text), lower(@q))'
    const sql = indexed
      ? `SELECT rowid, snippet(chat_search, 0, char(1), char(2), '…', 48) AS snippet
         FROM chat_search WHERE chat_search MATCH @phrase AND rowid IN (SELECT value FROM json_each(@ids))`
      : `SELECT rowid,
           CASE WHEN ${pos} > ${LIKE_CONTEXT + 1} THEN '…' ELSE '' END
           || substr(text, max(1, ${pos} - ${LIKE_CONTEXT}), min(${LIKE_CONTEXT}, ${pos} - 1))
           || char(1) || substr(text, ${pos}, length(@q)) || char(2)
           || substr(text, ${pos} + length(@q), ${LIKE_CONTEXT}) AS snippet
         FROM chat_search WHERE rowid IN (SELECT value FROM json_each(@ids))`
    const rows = db.prepare(sql).all({ ...params, ids: JSON.stringify(ids) }) as { rowid: number; snippet: string }[]
    for (const row of rows) snippets.set(row.rowid, row.snippet)
  }

  return ranked.map(({ hitRowid, ...row }) => ({
    ...row,
    snippet: hitRowid == null ? '' : (snippets.get(hitRowid) ?? ''),
  }))
}

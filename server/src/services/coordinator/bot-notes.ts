import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import { localDate } from '../assistant/prompts.js'

const append = { type: 'string', description: 'New observations only, without headings or credentials. Include sources.' }
export const workerNoteTool: Tool = {
  name: 'bot_day_note', description: "Append verified findings to this bot's private note for today.",
  inputSchema: { type: 'object', properties: { append }, required: ['append'], additionalProperties: false },
}
export const noteTools: Tool[] = [
  { name: 'bot_day_note', description: 'Read a daily note or append details. Defaults to today. The host adds headings.',
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, append } } },
  { name: 'memory_search', description: 'Look up a literal phrase in this bot’s own daily notes and private conversation only.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['query'] } },
]

function days(directory: string) {
  const path = join(directory, 'days')
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) throw new CoordinatorError('memory_unavailable', 422)
  return path
}

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => localDate(new Date(value + 'T12:00')) === value)
export const entry = z.string().trim().min(1).max(4000)
const maxBytes = 128 * 1024

function checkFile(stat: { isFile(): boolean; nlink: number; size: number }, extra = 0) {
  if (!stat.isFile() || stat.nlink !== 1 || stat.size + extra > maxBytes) throw new CoordinatorError('memory_unavailable', 422)
}

async function readDay(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      checkFile(await file.stat())
      return await file.readFile('utf8')
    } finally {
      await file.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw new CoordinatorError('memory_unavailable', 422)
  }
}

export function dayNote(directory: string, args: Record<string, unknown>, worker = false) {
  const now = new Date()
  const today = localDate(now)
  const { date, append } = worker
    ? { date: today, ...z.object({ append: entry }).strict().parse(args) }
    : z.object({ date: dateSchema.default(today), append: entry.optional() }).strict().parse(args)
  if (date > today) throw new CoordinatorError('invalid_date', 400)
  const path = join(days(directory), date + '.md')
  if (!append) return readDay(path).then(text => ({ date, text }))
  const weekday = new Date(date + 'T12:00').toLocaleDateString('en-US', { weekday: 'long' })
  // A single append, including the header on the first write, even with concurrent helpers.
  const fd = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const stat = fstatSync(fd)
    const header = stat.size ? '' : `# ${date} (${weekday})\n`
    const block = `${header}\n## ${now.toTimeString().slice(0, 5)} · ${worker ? 'Helper' : 'Assistant'}\n${append}\n`
    checkFile(stat, Buffer.byteLength(block))
    appendFileSync(fd, block)
    return { date, appended: true }
  } finally {
    closeSync(fd)
  }
}

export async function searchBotMemory(store: CoordinatorStore, chatId: number, directory: string, args: Record<string, unknown>) {
  const { query, limit } = z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(20).default(8) }).strict().parse(args)
  const dir = days(directory)
  const hits: { source: string; text: string }[] = []
  const needle = query.toLowerCase()
  for (const file of (await readdir(dir)).sort().reverse()) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(file)) continue
    const text = await readDay(join(dir, file))
    const pos = text.toLowerCase().lastIndexOf(needle)
    if (pos < 0) continue
    hits.push({ source: 'days/' + file, text: text.slice(Math.max(0, pos - 240), pos + query.length + 240) })
    if (hits.length === limit) return hits
  }
  // Start at the owner's messages. Never search tool payloads, sibling bots or delegated threads.
  const rows = store.db.prepare(`SELECT s.role AS source,
      substr(s.text, max(1, instr(lower(s.text), lower(@query)) - 240), length(@query) + 480) AS text
    FROM chat_messages m JOIN chat_message_parts p ON p.message_id=m.id JOIN chat_search s ON s.rowid=p.id
    WHERE m.chat_id=@chatId AND s.kind='text' AND s.role IN ('user','assistant')
      AND coalesce(p.payload ->> '$.providerMetadata.runtime.superseded', 0)=0
      AND instr(lower(s.text), lower(@query)) > 0
    ORDER BY m.message_index DESC, p.idx DESC LIMIT @limit`).all({ chatId, query, limit: limit - hits.length })
  return [...hits, ...rows]
}

/** Bound the extra context sent during rotation, even after months away. */
export async function reviewDays(directory: string, since: string, through: string) {
  const dir = days(directory)
  const notes: Record<string, string> = {}
  let remaining = 24000
  for (const name of (await readdir(dir)).sort().reverse()) {
    if (name < since + '.md' || name > through + '.md' || !/^\d{4}-\d{2}-\d{2}\.md$/.test(name)) continue
    const text = await readDay(join(dir, name))
    notes[name] = text.slice(-remaining)
    remaining -= text.length
    if (remaining <= 0) break
  }
  return notes
}

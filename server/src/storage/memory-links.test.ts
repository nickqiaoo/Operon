/** 0048 puts what facts said before into the same table, linked. Nothing may get lost, nor turn into what holds now. */
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import Database from 'better-sqlite3'
import { beforeEach, expect, it } from 'vitest'

const migration = (file: string) =>
  readFileSync(fileURLToPath(new URL(`./migrations/${file}`, import.meta.url)), 'utf-8')
/** A day as it was stored, and as the start of that day here. */
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`)
const here = (day: string) => new Date(`${day}T00:00:00`).getTime()
const LATER = utc('2027-01-01')

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  for (const file of [
    '0001_schema.sql',
    '0023_memory_timeline_provenance.sql',
    '0044_memory_search_and_history.sql',
    '0045_memory_facts.sql',
    '0046_memory_entities.sql',
    '0047_memory_tags.sql',
  ]) {
    db.exec(migration(file))
  }
})

function fact(id: number, text: string, since: string | null, writtenAt = LATER) {
  db.prepare(
    "INSERT INTO memory_fact (id, text, kind, project, since, created_at, updated_at) VALUES (?, ?, 'preference', '/x', ?, ?, ?)",
  ).run(id, text, since && utc(since), writtenAt, writtenAt)
}
function past(id: number, factId: number, text: string, since: string | null, until: string | null) {
  db.prepare('INSERT INTO memory_fact_past (id, fact_id, text, since, until) VALUES (?, ?, ?, ?, ?)').run(
    id,
    factId,
    text,
    since && utc(since),
    until && utc(until),
  )
}
function migrated() {
  db.exec(migration('0048_memory_links.sql'))
  const rows = db.prepare('SELECT * FROM memory_fact ORDER BY id').all() as {
    id: number
    text: string
    kind: string
    project: string
    learned_at: number
    replaced_by: number | null
  }[]
  const text = (id: number | null) => rows.find((row) => row.id === id)?.text ?? null
  return { rows, links: Object.fromEntries(rows.map((row) => [row.text, text(row.replaced_by)])) }
}

it('links each statement to the one that began when it ended, or else to the fact', () => {
  fact(4, 'hidden', '2026-12-20')
  past(1, 4, 'icons', null, '2026-12-02')
  past(2, 4, 'labels', '2026-12-02', '2026-12-02')
  past(3, 4, 'both', '2026-12-02', '2026-12-20')
  // Two facts that one took the place of: neither led to the other.
  fact(7, 'cloud', '2026-12-10')
  past(4, 7, 'at home', '2026-12-01', '2026-12-10')
  past(5, 7, 'a week', '2026-12-05', '2026-12-10')
  const { rows, links } = migrated()
  expect(links).toEqual({
    hidden: null,
    icons: 'labels',
    labels: 'both',
    both: 'hidden',
    cloud: null,
    'at home': 'cloud',
    'a week': 'cloud',
  })
  expect(rows.filter((row) => row.replaced_by === null).map((row) => row.id)).toEqual([4, 7])
  expect(rows.find((row) => row.text === 'icons')).toMatchObject({ kind: 'preference', project: '/x' })
})

it('keeps the day, as it is here, but never one after the writing', () => {
  fact(1, 'known', '2026-12-20')
  past(1, 1, 'ended', null, '2026-12-20')
  fact(2, 'unknown', null, 5)
  fact(3, 'to come', '2027-06-01')
  const { rows } = migrated()
  expect(Object.fromEntries(rows.map((row) => [row.text, row.learned_at]))).toEqual({
    known: here('2026-12-20'),
    ended: here('2026-12-20'),
    unknown: 5,
    'to come': LATER,
  })
})

it('gives no id a second time, also not that of a deleted fact', () => {
  fact(9, 'gone', null)
  db.exec('DELETE FROM memory_fact')
  fact(3, 'now', '2026-12-20')
  past(1, 3, 'before', '2026-12-01', '2026-12-20')
  const { rows } = migrated()
  expect(rows.map((row) => row.id)).toEqual([3, 10])
  const { lastInsertRowid } = db.prepare("INSERT INTO memory_fact (text, learned_at) VALUES ('new', 1)").run()
  expect(lastInsertRowid).toBe(11)
})

it('works on a memory with nothing in it', () => {
  expect(migrated().rows).toEqual([])
})

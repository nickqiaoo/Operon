/** 0045 turns page summaries into facts. Nothing a summary said may get lost. */
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import Database from 'better-sqlite3'
import { beforeEach, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const migration = (file: string) => readFileSync(path.join(here, 'migrations', file), 'utf-8')

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  for (const file of ['0001_schema.sql', '0023_memory_timeline_provenance.sql', '0044_memory_search_and_history.sql']) {
    db.exec(migration(file))
  }
})

function page(slug: string, truth: string, parent: string | null = null) {
  db.prepare('INSERT INTO memory_page (slug, truth, revision, updated_at, parent_slug) VALUES (?, ?, 1, 5, ?)').run(
    slug,
    truth,
    parent,
  )
}
const migrate = () => db.exec(migration('0045_memory_facts.sql'))
const facts = () =>
  (
    db.prepare('SELECT page_slug, text FROM memory_fact ORDER BY id').all() as { page_slug: string; text: string }[]
  ).map((row) => [row.page_slug, row.text])
const pages = () =>
  Object.fromEntries(
    (
      db.prepare('SELECT slug, parent_slug FROM memory_page').all() as { slug: string; parent_slug: string | null }[]
    ).map((row) => [row.slug, row.parent_slug]),
  )

it('makes a fact of every line of a summary, in order', () => {
  page(
    'acme',
    '## About\nAcme builds robots.\r\n\n- Deploys from Tokyo.\n* #42 is the open ticket.\n#hiring is a channel.',
  )
  page('user', 'Lives in Shenzhen.')
  migrate()
  expect(facts()).toEqual([
    ['acme', 'Acme builds robots.'],
    ['acme', 'Deploys from Tokyo.'],
    ['acme', '#42 is the open ticket.'],
    ['acme', '#hiring is a channel.'],
    ['user', 'Lives in Shenzhen.'],
  ])
  expect(db.prepare('SELECT DISTINCT since, created_at, updated_at FROM memory_fact').all()).toEqual([
    { since: null, created_at: 5, updated_at: 5 },
  ])
})

it('moves what a folder said to a page inside it', () => {
  page('acme', 'Acme builds robots.')
  page('acme-voice', 'Voice is off.', 'acme')
  migrate()
  expect(facts()).toEqual([
    ['acme-general', 'Acme builds robots.'],
    ['acme-voice', 'Voice is off.'],
  ])
  expect(pages()).toEqual({ acme: null, 'acme-voice': 'acme', 'acme-general': 'acme' })
})

it('drops a page that said nothing, with its other names', () => {
  page('empty', ' \n')
  page('acme', 'Acme builds robots.')
  const alias = db.prepare('INSERT INTO memory_alias (alias_key, page_slug, created_at) VALUES (?, ?, 1)')
  alias.run('nothing', 'empty')
  alias.run('ac', 'acme')
  migrate()
  expect(pages()).toEqual({ acme: null })
  expect(db.prepare('SELECT alias_key FROM memory_alias').all()).toEqual([{ alias_key: 'ac' }])
})

it('keeps the old timeline', () => {
  page('acme', 'Acme builds robots.')
  db.prepare("INSERT INTO memory_timeline (page_slug, entry, created_at) VALUES ('acme', 'Met them.', 1)").run()
  migrate()
  expect(db.prepare('SELECT entry FROM memory_timeline_v1').all()).toEqual([{ entry: 'Met them.' }])
})

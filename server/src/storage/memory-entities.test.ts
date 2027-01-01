/** 0046 turns pages and folders into entities. No fact may get lost, nor what it was found under. */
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
  for (const file of [
    '0001_schema.sql',
    '0023_memory_timeline_provenance.sql',
    '0044_memory_search_and_history.sql',
    '0045_memory_facts.sql',
  ]) {
    db.exec(migration(file))
  }
})

function page(slug: string, texts: string[], parent: string | null = null) {
  db.prepare('INSERT INTO memory_page (slug, updated_at, parent_slug) VALUES (?, 5, ?)').run(slug, parent)
  for (const text of texts) {
    db.prepare('INSERT INTO memory_fact (page_slug, text, created_at, updated_at) VALUES (?, ?, 5, 5)').run(slug, text)
  }
}
const alias = (key: string, slug: string) =>
  db.prepare('INSERT INTO memory_alias (alias_key, page_slug, created_at) VALUES (?, ?, 5)').run(key, slug)
const migrate = () => db.exec(migration('0046_memory_entities.sql'))
const linked = () => {
  const rows = db
    .prepare(
      `SELECT f.text, e.name FROM memory_fact f
         LEFT JOIN memory_fact_entity l ON l.fact_id = f.id LEFT JOIN memory_entity e ON e.id = l.entity_id
        ORDER BY f.id, l.id`,
    )
    .all() as { text: string; name: string | null }[]
  const byText: Record<string, (string | null)[]> = {}
  for (const row of rows) (byText[row.text] ??= []).push(row.name)
  return byText
}
const synonyms = () =>
  Object.fromEntries(
    (
      db
        .prepare(
          'SELECT s.name, e.name AS entity FROM memory_entity_synonym s JOIN memory_entity e ON e.id = s.entity_id',
        )
        .all() as { name: string; entity: string }[]
    ).map((row) => [row.name, row.entity]),
  )

it('links facts to the page they were on, and those in a folder to both', () => {
  page('user', ['Lives in Shenzhen.'])
  page('acme', [])
  page('acme-general', ['Acme builds robots.'], 'acme')
  page('acme-voice', ['Voice is off.'], 'acme')
  page('Hiring', ['Hiring is paused.'], 'acme')
  page('globex', [])
  page('globex-voice', ['Globex has voice too.'], 'globex')
  migrate()
  expect(linked()).toEqual({
    'Lives in Shenzhen.': ['user'],
    'Acme builds robots.': ['acme'],
    'Voice is off.': ['acme', 'voice'],
    'Hiring is paused.': ['acme', 'Hiring'],
    'Globex has voice too.': ['globex', 'voice'],
  })
  expect(db.prepare('SELECT DISTINCT kind, project FROM memory_fact').all()).toEqual([{ kind: 'fact', project: null }])
})

it('keeps other names, without the name of the folder', () => {
  page('acme', [])
  page('acme-voice', ['Voice is off.'], 'acme')
  page('acme-board', ['The board has columns.'], 'acme')
  page('tesla', ['The car is white.'])
  alias('acme-语音', 'acme-voice')
  alias('dictation', 'acme-voice')
  alias('艾克米', 'acme')
  alias('model-3', 'tesla')
  alias('acme-board-voice', 'acme-board')
  // Another page is called that once the folder is gone from the name.
  alias('acme-tesla', 'acme-board')
  migrate()
  expect(synonyms()).toEqual({
    语音: 'voice',
    dictation: 'voice',
    艾克米: 'acme',
    'model-3': 'tesla',
    'board-voice': 'board',
  })
})

it('leaves the keyword index empty, to be filled with the new names', () => {
  page('acme', ['Acme builds robots.'])
  db.exec(`INSERT INTO memory_fact_fts (rowid, name, text) VALUES (1, 'acme', 'old')`)
  migrate()
  expect(db.prepare('SELECT COUNT(*) AS n FROM memory_fact_fts').get()).toEqual({ n: 0 })
})

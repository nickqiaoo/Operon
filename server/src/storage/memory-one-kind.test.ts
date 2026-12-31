/**
 * 0044 merges the memory page types into one kind of page. Every page and entry
 * has to survive, also when two types used the same slug.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const migration = (file: string) => readFileSync(path.join(here, 'migrations', file), 'utf-8')

let db: Database.Database

function page(type: string, slug: string, truth: string) {
  db.prepare('INSERT INTO memory_page(type, slug, truth, revision, updated_at) VALUES (?, ?, ?, 3, 5)').run(
    type,
    slug,
    truth,
  )
  db.prepare(
    'INSERT INTO memory_timeline(page_type, page_slug, entry, occurred_at, created_at) VALUES (?, ?, ?, 1, 2)',
  ).run(type, slug, `entry of ${truth}`)
}

function alias(type: string, key: string, slug: string) {
  db.prepare('INSERT INTO memory_alias(type, alias_key, page_slug, created_at) VALUES (?, ?, ?, 1)').run(
    type,
    key,
    slug,
  )
}

const migrate = () => db.exec(migration('0044_memory_search_and_history.sql'))
const pages = () =>
  Object.fromEntries(
    (
      db.prepare('SELECT slug, truth, parent_slug FROM memory_page').all() as {
        slug: string
        truth: string
        parent_slug: string | null
      }[]
    ).map((row) => [row.slug, [row.truth, row.parent_slug]]),
  )
const entries = () =>
  Object.fromEntries(
    (db.prepare('SELECT page_slug, entry FROM memory_timeline').all() as { page_slug: string; entry: string }[]).map(
      (row) => [row.page_slug, row.entry],
    ),
  )

describe('0044 one kind of memory page', () => {
  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(migration('0001_schema.sql'))
    db.exec(migration('0023_memory_timeline_provenance.sql'))
  })

  it('keeps pages, revisions and entries under their slugs', () => {
    page('user', 'user', 'me')
    page('entities', 'acme', 'a company')
    page('cases', 'port-in-use', 'a lesson')
    page('events', 'launch', 'an old event')
    migrate()
    expect(pages()).toEqual({
      user: ['me', null],
      acme: ['a company', null],
      'port-in-use': ['a lesson', null],
      launch: ['an old event', null],
    })
    expect(entries()).toMatchObject({ user: 'entry of me', launch: 'entry of an old event' })
    expect(db.prepare('SELECT DISTINCT revision, updated_at FROM memory_page').all()).toEqual([
      { revision: 3, updated_at: 5 },
    ])
  })

  it('makes the other pages topics when one slug was used by several types', () => {
    page('events', 'acme', 'event')
    page('cases', 'acme', 'lesson')
    page('entities', 'acme', 'company')
    // The new name of the lesson is taken already.
    page('entities', 'acme-cases', 'another company')
    migrate()
    const result = pages()
    const lesson = Object.keys(result).find((slug) => result[slug]![0] === 'lesson')!
    expect(result).toEqual({
      acme: ['company', null],
      'acme-events': ['event', 'acme'],
      'acme-cases': ['another company', null],
      [lesson]: ['lesson', 'acme'],
    })
    expect(entries()).toEqual({
      acme: 'entry of company',
      'acme-events': 'entry of event',
      'acme-cases': 'entry of another company',
      [lesson]: 'entry of lesson',
    })
  })

  it('leaves the slug "user" to the page about the user', () => {
    page('entities', 'user', 'a table called user')
    migrate()
    expect(pages()).toEqual({ 'user-entities': ['a table called user', null] })
  })

  it('moves aliases along, and keeps the first when two types had the same', () => {
    page('entities', 'acme', 'company')
    page('cases', 'acme', 'lesson')
    alias('entities', 'ac', 'acme')
    alias('cases', 'ac', 'acme')
    alias('cases', 'the-lesson', 'acme')
    alias('cases', 'gone', 'deleted-page')
    migrate()
    expect(db.prepare('SELECT alias_key, page_slug FROM memory_alias ORDER BY alias_key').all()).toEqual([
      { alias_key: 'ac', page_slug: 'acme' },
      { alias_key: 'the-lesson', page_slug: 'acme-cases' },
    ])
  })
})

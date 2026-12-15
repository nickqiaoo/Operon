import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { SqliteStorage } from '../src/storage/sqlite.js'

let dir: string
let storage: SqliteStorage

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coordinator-plans-'))
  storage = new SqliteStorage(join(dir, 'test.db'))
})
afterEach(() => {
  storage.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The SQL a store call runs, captured as it is prepared, with the plan SQLite picks for it. */
function plans(db: Database.Database, call: () => unknown) {
  const sqls: string[] = []
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    sqls.push(sql)
    return prepare(sql)
  })
  call()
  spy.mockRestore()
  return sqls.map(sql => {
    const params = (sql.match(/\?/g) ?? []).map(() => 1)
    const plan = (db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params) as { detail: string }[]).map(row => row.detail)
    return { sql: sql.replace(/\s+/g, ' ').trim(), plan }
  })
}

function seed(count: number) {
  const insert = storage.getDatabase().prepare(`INSERT INTO chats (tp, title, updated_at, metadata) VALUES (?, 'c', 0, ?)`)
  storage.getDatabase().transaction(() => {
    for (let i = 0; i < count; i++) {
      const subagent = i % 3 === 0
      const worker = i % 9 === 0 ? 'private' : undefined
      insert.run(subagent ? 'subagent' : 'chat', JSON.stringify(subagent ? { externalAgent: {
        botId: i % 7, parentChatId: i % 11, operationId: 'op-' + i, ...(worker && { worker }),
        lastTurn: { turnId: 't' + i, status: i % 18 === 0 ? 'running' : 'completed' },
      } } : {}))
    }
  })()
}

it('reads bot work, bot use and interrupted workers through indexes, not a scan of every chat', () => {
  seed(3000)
  const store = storage.coordinators
  const db = storage.getDatabase()
  const checks = {
    botThreads: plans(db, () => store.botThreads(3, 5)),
    usesBot: plans(db, () => store.usesBot(3)),
    interruptedWorkers: plans(db, () => store.wakes.interruptedWorkers()),
  }
  const scans: string[] = []
  for (const [name, statements] of Object.entries(checks)) {
    const chats = statements.filter(s => /\bFROM chats\b/.test(s.sql))
    expect(chats.length, name).toBeGreaterThan(0)
    for (const { sql, plan } of chats) {
      console.info(`[plan] ${name}: ${sql}\n  ${plan.join('\n  ')}`)
      // Scanning an index of every delegated chat is still a scan.
      if (plan.some(step => /^SCAN (chats|h)\b/.test(step))) scans.push(name + ': ' + plan.join(' | '))
    }
  }
  expect(scans).toEqual([])
})

it('returns the same rows as a plain scan', () => {
  seed(600)
  const store = storage.coordinators
  const db = storage.getDatabase()
  const scan = (where: string, ...params: number[]) => (db.prepare(`SELECT id FROM chats NOT INDEXED WHERE ${where} ORDER BY id`)
    .all(...params) as { id: number }[]).map(row => row.id)
  for (const [bot, home] of [[3, 5], [0, 0], [6, 10]]) {
    expect([...store.botThreads(bot, home)].sort((a, b) => a - b)).toEqual(scan(`tp='subagent' AND
      (json_extract(metadata,'$.externalAgent.botId')=? OR json_extract(metadata,'$.externalAgent.parentChatId')=?)`, bot, home))
  }
  expect(store.usesBot(3)).toBe(true)
  expect(store.usesBot(99)).toBe(false)
  expect(store.wakes.interruptedWorkers().map(row => row.id).sort((a, b) => a - b)).toEqual(scan(`tp='subagent'
    AND json_extract(metadata,'$.externalAgent.worker') IN ('private','scheduled')
    AND json_extract(metadata,'$.externalAgent.lastTurn.status') IN ('running','queued')`))
})

it('adds the indexes to an existing database on upgrade without touching its rows', () => {
  seed(30)
  const path = storage.getDatabase().name
  const before = storage.coordinators.botThreads(3, 5)
  // A database from before 0049: no indexes, no record of the migration.
  storage.getDatabase().exec(`DROP INDEX idx_subagent_bot; DROP INDEX idx_subagent_parent; DROP INDEX idx_subagent_worker_turn;
    DELETE FROM schema_migrations WHERE version='0049_coordinator_chat_indexes'`)
  storage.close()
  storage = new SqliteStorage(path)
  const indexes = storage.getDatabase().prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_subagent_%' ORDER BY name`)
    .pluck().all()
  expect(indexes).toEqual(['idx_subagent_bot', 'idx_subagent_parent', 'idx_subagent_worker_turn'])
  expect(storage.coordinators.botThreads(3, 5)).toEqual(before)
  expect(storage.getDatabase().prepare('PRAGMA quick_check').pluck().get()).toBe('ok')
})

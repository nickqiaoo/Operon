import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentInbox } from './agent-inbox.js'
import { SqliteStorage } from './sqlite.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function open(path = ':memory:') {
  const storage = new SqliteStorage(path)
  const db = storage.getDatabase()
  cleanups.push(() => {
    if (db.open) db.close()
  })
  return storage
}

it('recovers only unsent task claims and isolates direct deliveries across a real reopen', () => {
  const root = mkdtempSync(join(tmpdir(), 'operon-receipts-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'data.db')
  const db = open(path).getDatabase()
  const inbox = new AgentInbox(db)
  expect(inbox.enqueue('task', 12, 'task/comment/1', { notification: 'hello' })).toBe(true)
  expect(inbox.enqueue('task', 12, 'task/comment/1', {})).toBe(false)
  inbox.enqueue('task', 12, 'task/comment/2', {})
  inbox.enqueue('direct', 12, 'external/a', {})
  expect(inbox.claim('task', 12, 'a')).toMatchObject([{ key: 'task/comment/1' }])
  expect(inbox.claim('task', 12, 'b')).toMatchObject([{ key: 'task/comment/2' }])
  expect(inbox.claim('task', 12, 'c')).toEqual([])
  expect(inbox.mark('task', 12, 'b', 'turn')).toBe(true)
  db.close()

  const reopened = open(path).getDatabase()
  const restored = new AgentInbox(reopened)
  expect(restored.recover('task')).toEqual([12])
  expect(restored.claim('task', 12, 'new', 10)).toMatchObject([{ key: 'task/comment/1' }])
  expect(restored.settle('task', 12, 'a', 'done')).toBe(0)
  expect(restored.settle('task', 12, 'new', 'done')).toBe(1)
  expect(restored.recover('task')).toEqual([])
  expect(reopened.prepare('SELECT state FROM agent_inbox ORDER BY id').pluck().all()).toEqual([
    'done',
    'uncertain',
    'pending',
  ])
})

it('keeps automatic decisions distinct and paginates past 500 without cross-bot reads', () => {
  const s = open()
  const store = s.coordinators
  const bot = (name: string) => store.openBot(s.createAgent({ name, provider: 'fake', model: 'fake' }).id)
  const a = bot('A')
  const b = bot('B')
  store.write(() => {
    for (let i = 0; i < 502; i++) {
      const context = { source: 'policy', approvalId: String(i), turnId: 'turn' }
      store.recordDecision(a, 'Read', 'auto_allowed', context)
      store.recordDecision(a, 'Read', 'auto_allowed', context)
    }
  })
  const first = store.auditPage(a)
  expect(first.records).toHaveLength(500)
  const last = store.auditPage(a, first.next)
  expect(last.records).toHaveLength(2)
  expect(last.records[0]).toMatchObject({ source: 'policy', decision: 'auto_allowed', turnId: 'turn' })
  expect(new Set([...first.records, ...last.records].map((r) => r.id)).size).toBe(502)
  expect(store.auditPage(b).records).toEqual([])
})

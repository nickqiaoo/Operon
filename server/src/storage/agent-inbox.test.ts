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

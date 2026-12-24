import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TurnFileChangeRecord } from './interface.js'
import { SqliteStorage } from './sqlite.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'operon-turn-changes-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

// better-sqlite3 is built for Electron's Node; see project-pin.test.ts for running it there.
let opened: SqliteStorage | undefined
try {
  opened = new SqliteStorage(path.join(dir, 'test.db'))
} catch {
  opened = undefined
}
const storage = opened as SqliteStorage

describe.skipIf(!opened)('turn file changes', () => {
  const state = (blob: string) => ({ blob, mode: '100644' })
  const rows: TurnFileChangeRecord[] = [
    { path: 'a.ts', before: null, after: state('1'), source: 'tool' },
    { path: 'b.ts', before: state('2'), after: null, doubt: 'concurrent', source: 'tool' },
    { path: 'a.ts', before: state('1'), after: null, source: 'rewind' },
  ]

  it('keeps them in order, per turn, for as long as the checkpoint', () => {
    storage.saveCheckpoint(1, 'm1', { snapshotId: 's1', tracked: true, createdAt: 1 })
    storage.addTurnFileChanges(1, 'm1', rows.slice(0, 2))
    storage.addTurnFileChanges(1, 'm1', rows.slice(2))
    storage.saveCheckpoint(1, 'm2', { snapshotId: 's2', createdAt: 2 })
    storage.addTurnFileChanges(1, 'm2', rows.slice(0, 1))

    expect(storage.listTurnFileChanges(1, 'm1')).toEqual(rows)
    expect(storage.getCheckpoint(1, 'm1')?.tracked).toBe(true)
    expect(storage.listCheckpoints(1).m2.tracked).toBeFalsy()

    expect(storage.pruneCheckpoints(1, 1)).toEqual(['m1'])
    expect(storage.listTurnFileChanges(1, 'm1')).toEqual([])
    storage.removeCheckpoints(1)
    expect(storage.listTurnFileChanges(1, 'm2')).toEqual([])
  })

  it('goes away with the chat, and only that chat', () => {
    for (const chatId of [2, 3]) {
      storage.saveCheckpoint(chatId, 'm', { snapshotId: 's', createdAt: 1 })
      storage.addTurnFileChanges(chatId, 'm', rows)
    }
    storage.deleteChatEntry(2)
    expect(storage.listTurnFileChanges(2, 'm')).toEqual([])
    expect(storage.listCheckpoints(2)).toEqual({})
    expect(storage.listTurnFileChanges(3, 'm')).toEqual(rows)
  })
})

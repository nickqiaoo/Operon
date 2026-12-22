import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SqliteStorage } from './sqlite.js'

it('creates the desktop database as a file under a new profile directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'operon storage '))
  const file = join(root, 'new profile', 'operon.db')
  let storage: SqliteStorage | undefined
  try {
    storage = new SqliteStorage(file)
    expect(statSync(file).isFile()).toBe(true)
  } finally {
    storage?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

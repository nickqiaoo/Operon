import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// `dataDir` is a module-level constant, so the sidecar repos must be redirected
// before the module is evaluated.
const DATA_DIR = mkdtempSync(path.join(tmpdir(), 'rewind-data-'))
process.env.OPERON_DATA_DIR = DATA_DIR

const RewindService = await import('./rewind-service.js')

describe('rewind-service', () => {
  let cwd: string

  const write = (file: string, content: string) => writeFile(path.join(cwd, file), content)
  const read = (file: string) => readFile(path.join(cwd, file), 'utf-8')

  beforeAll(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'rewind-ws-'))
  })

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
    rmSync(DATA_DIR, { recursive: true, force: true })
  })

  it('restores only the named files on undo', async () => {
    await write('a.ts', 'v1')
    await write('b.ts', 'v1')
    const backup = await RewindService.capture(cwd)

    await write('a.ts', 'reverted')
    await write('b.ts', 'other chat')

    await RewindService.restoreFiles(cwd, backup!, ['a.ts'])

    expect(await read('a.ts')).toBe('v1') // put back
    expect(await read('b.ts')).toBe('other chat') // not in the list, so not rewritten
  })
})

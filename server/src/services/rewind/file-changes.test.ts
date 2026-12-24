import { mkdtempSync, rmSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `dataDir` is a module-level constant, so the sidecar repos must be redirected
// before the module is evaluated.
const DATA_DIR = mkdtempSync(path.join(tmpdir(), 'rewind-data-'))
process.env.OPERON_DATA_DIR = DATA_DIR

const { capture } = await import('./rewind-service.js')
const { changesBetween, takeBack } = await import('./file-changes.js')

let cwd: string
const at = (file: string) => path.join(cwd, file)
const write = async (file: string, content: string) => {
  await fs.mkdir(path.dirname(at(file)), { recursive: true })
  await fs.writeFile(at(file), content)
}
const read = (file: string) => fs.readFile(at(file), 'utf-8').catch(() => null)

/** What `change` did to the directory. */
const changesOf = async (change: () => Promise<unknown>) => {
  const before = await capture(cwd)
  await change()
  return changesBetween(cwd, before!, (await capture(cwd))!)
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'rewind-ws-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(cwd, { recursive: true, force: true })
})
afterAll(() => rmSync(DATA_DIR, { recursive: true, force: true }))

describe('takeBack', () => {
  it('handles many files at once, merging only those others changed', async () => {
    const lines = (first: string, last: string) => [first, 'b', 'c', 'd', 'e', last, ''].join('\n')
    const names = Array.from({ length: 1000 }, (_, index) => `src/file ${index}.ts`)
    await Promise.all(names.map((name) => write(name, lines('a', name))))
    const changes = await changesOf(() => Promise.all(names.map((name) => write(name, lines('A', name)))))
    await write(names[1], lines('A', 'theirs'))
    await write(names[2], lines('theirs', names[2]))

    const started = Date.now()
    const { changed, conflicts } = await takeBack(cwd, changes)
    // One file at a time took ~40s.
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(changed).toHaveLength(999)
    expect(conflicts).toEqual([names[2]])
    expect(await read(names[0])).toBe(lines('a', names[0]))
    expect(await read(names[1])).toBe(lines('a', 'theirs'))
    expect(await read(names[2])).toBe(lines('theirs', names[2]))
    expect(await read(names[999])).toBe(lines('a', names[999]))
  }, 30_000)

  it.skipIf(process.platform === 'win32')('restores any name, mode and symlink', async () => {
    const names = ['"quoted".txt', 'new\nline.txt', '中文 名.txt', '-dash.txt', 'back\\slash.txt']
    for (const name of names) await write(name, 'old')
    await write('run.sh', 'x')
    await fs.symlink('run.sh', at('link'))
    await write('gone.txt', 'old')
    const changes = await changesOf(async () => {
      for (const name of names) await write(name, 'new')
      await fs.chmod(at('run.sh'), 0o755)
      await fs.rm(at('link'))
      await fs.symlink('gone.txt', at('link'))
      await fs.rm(at('gone.txt'))
      await write('added.txt', 'new')
    })

    expect((await takeBack(cwd, changes)).conflicts).toEqual([])
    for (const name of names) expect(await read(name)).toBe('old')
    expect((await fs.stat(at('run.sh'))).mode & 0o111).toBe(0)
    expect(await fs.readlink(at('link'))).toBe('run.sh')
    expect(await read('gone.txt')).toBe('old')
    expect(await read('added.txt')).toBeNull()
  })

  it('swaps a file and a directory back, but not over someone else\'s files', async () => {
    await write('a', 'file')
    await write('b/inside', 'file')
    await write('c', 'file')
    const changes = await changesOf(async () => {
      await fs.rm(at('a'))
      await write('a/inside', 'new')
      await fs.rm(at('b'), { recursive: true })
      await write('b', 'new')
      await fs.rm(at('c'))
      await write('c/inside', 'new')
    })
    await write('c/theirs', 'keep')

    expect((await takeBack(cwd, changes, { overwrite: true })).conflicts).toEqual(['c'])
    expect(await read('a')).toBe('file')
    expect(await read('b/inside')).toBe('file')
    expect(await read('c/theirs')).toBe('keep')
  })

  it('leaves a file alone that is written to while it works', async () => {
    await write('a.txt', 'old')
    await write('b.txt', 'old')
    const changes = await changesOf(async () => {
      await write('a.txt', 'new')
      await write('b.txt', 'new')
    })
    const lstat = fs.lstat.bind(fs)
    vi.spyOn(fs, 'lstat').mockImplementationOnce(async (file) => {
      const stat = await lstat(file)
      await write('a.txt', 'theirs, just now')
      return stat
    })

    const { changed, conflicts } = await takeBack(cwd, changes, { overwrite: true })
    expect(conflicts).toEqual(['a.txt'])
    expect(changed.map((change) => change.path)).toEqual(['b.txt'])
    expect(await read('a.txt')).toBe('theirs, just now')
    expect(await read('b.txt')).toBe('old')
  })
})

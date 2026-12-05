import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readAppFile, writeAppFile } from './files.js'
it('serializes writes with a shared ETag and refuses symlinks outside the workspace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'app-files-'))
  const root = join(dir, 'workspace'),
    file = join(root, 'one.drawio')
  try {
    await mkdir(root)
    await writeFile(file, 'original')
    const { etag } = await readAppFile(root, file)
    const results = await Promise.all(['one', 'two'].map((s) => writeAppFile(root, file, Buffer.from(s), etag)))
    expect(results.map((r) => r.outcome).sort()).toEqual(['conflict', 'saved'])
    expect(await readFile(file, 'utf8')).toBe(['one', 'two'][results.findIndex((r) => r.outcome === 'saved')])
    await writeFile(join(dir, 'outside'), 'private')
    await symlink(join(dir, 'outside'), join(root, 'link'))
    await expect(readAppFile(root, join(root, 'link'))).rejects.toThrow('outside')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'

const directory = mkdtempSync(join(tmpdir(), 'operon-model-cache-'))
vi.doMock('../operon-runtime/paths.js', () => ({ OPERON_DATA_DIR: directory }))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

it('round trips the model menu, forgets it on sign-out and ignores broken snapshots', async () => {
  const { readModelMenu, saveModelMenu } = await import('./provider-models-snapshot.js')
  const menu = { category: 'model' as const, options: [{ value: 'live', name: 'Live' }] }
  saveModelMenu('antigravity', menu)
  expect(readModelMenu('antigravity')).toEqual(menu)
  saveModelMenu('antigravity')
  expect(readModelMenu('antigravity')).toBeUndefined()
  writeFileSync(join(directory, 'model-lists/antigravity.json'), '{')
  expect(readModelMenu('antigravity')).toBeUndefined()
  saveModelMenu('custom', menu)
  expect(readModelMenu('custom')).toBeUndefined()
})

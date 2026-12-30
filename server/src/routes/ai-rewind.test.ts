import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { InMemoryCheckpointStorage } from '../services/rewind/memory-checkpoints.test-helper.js'

const dir = mkdtempSync(path.join(tmpdir(), 'ai-rewind-'))
// Read once, when the rewind service loads.
process.env.OPERON_DATA_DIR = path.join(dir, 'data')
const { ChangeJournal, CheckpointStore } = await import('../services/rewind/index.js')
const { captureCheckpointIfNeeded, captureTurnEndSnapshot } = await import('../services/ai/rewind.js')
const { aiRoutes } = await import('./ai.js')

afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('previews a rewind and takes back only the picked files', async () => {
  const cwd = mkdtempSync(path.join(dir, 'repo-'))
  const write = (file: string, content: string) => writeFile(path.join(cwd, file), content)
  const read = (file: string) => readFile(path.join(cwd, file), 'utf-8')
  await Promise.all([write('a.txt', 'a1'), write('b.txt', 'b1')])
  CheckpointStore.init(new InMemoryCheckpointStorage())
  await captureCheckpointIfNeeded({ chatId: 1, cwd, rawMessages: [{ id: 'm1', role: 'user', parts: [] }] })
  await ChangeJournal.holdTool(1, { id: 't', name: 'Bash', input: { command: 'make' } })
  await Promise.all([write('a.txt', 'a2'), write('b.txt', 'b2')])
  ChangeJournal.toolEnded(1, 't')
  await captureTurnEndSnapshot({ chatId: 1, cwd, messageUid: 'm1' })

  const router = aiRoutes({} as Parameters<typeof aiRoutes>[0])
  const preview = async () =>
    (await router.request(`/rewind-preview/1?cwd=${encodeURIComponent(cwd)}&messageUid=m1`)).json()
  expect(await preview()).toEqual({
    files: [
      { path: 'a.txt', status: 'M', additions: 1, deletions: 1 },
      { path: 'b.txt', status: 'M', additions: 1, deletions: 1 },
    ],
  })
  expect((await router.request('/rewind-preview/1')).status).toBe(400)

  const response = await router.request('/rewind', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatId: 1, messageUid: 'm1', cwd, files: ['b.txt'], overwrite: [] }),
  })
  expect(await response.json()).toMatchObject({ success: true, skipped: [], filesChanged: [path.join(cwd, 'b.txt')] })
  expect([await read('a.txt'), await read('b.txt')]).toEqual(['a2', 'b1'])
})

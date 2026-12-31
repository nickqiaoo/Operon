/** Without its model a search has to go on, not wait or fail. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let home: string
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'reranker-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it('gives no scores while the model is not downloaded', async () => {
  const { getRerankerStatus, isRerankerDownloaded, rerank } = await import('./reranker.js')
  expect(isRerankerDownloaded()).toBe(false)
  expect(getRerankerStatus()).toMatchObject({ downloaded: false, sizeBytes: 0 })
  expect(await rerank('question', ['text'])).toBeNull()
})

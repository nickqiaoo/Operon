import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { siteAdapterFiles } from './site-adapters-runtime.js'

it('resolves code and skill from the same npm package in development', () => {
  const req = createRequire(import.meta.url)
  expect(siteAdapterFiles('')).toEqual({
    entry: req.resolve('operon-site-adapters'),
    skill: req.resolve('operon-site-adapters/SKILL.md'),
  })
})

it('uses packaged resources without falling back to mutable user files or node_modules', async () => {
  const resources = await mkdtemp(path.join(os.tmpdir(), 'operon-resources-'))
  try {
    const runtime = path.join(resources, 'operon-runtime')
    await mkdir(runtime)
    expect(siteAdapterFiles(resources)).toEqual({
      entry: path.join(runtime, 'site-adapters.mjs'),
      skill: path.join(runtime, 'skills', 'site-adapters', 'SKILL.md'),
    })
  } finally {
    await rm(resources, { recursive: true, force: true })
  }
})

it('exposes both sites offline and keeps writes in preview without approval', async () => {
  const api = await import(pathToFileURL(siteAdapterFiles('').entry).href)
  for (const id of ['twitter/post', 'twitter/reply', 'xiaohongshu/publish', 'xiaohongshu/comment']) {
    expect(api.getCommand(id).definition.access).toBe('write')
  }
  await expect(api.run('twitter/post', { text: 'Offline preview' })).resolves.toMatchObject({ status: 'preview' })
  await expect(api.run('twitter/post', { text: 'No host', execute: true })).rejects.toThrow('browser runtime')
})

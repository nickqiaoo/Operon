import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import beforePack, { resolveRuntime, runtimePath, version } from './runtime.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'operon-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const patch = join(root, 'native/electron/chromium-focus.patch')
  mkdirSync(dirname(patch), { recursive: true })
  writeFileSync(patch, 'test patch')
  writeFileSync(join(root, 'package.json'), JSON.stringify({ devDependencies: { electron: version } }))
  t.mock.property(process, 'env', { ...process.env, OPERON_ELECTRON_CACHE_DIR: join(root, 'cache') })
  return { root, patch }
}

test('app edits reuse the cache but changes to the patch or CPU select a new runtime', (t) => {
  const { root, patch } = fixture(t)
  const first = runtimePath(root, 'arm64')
  writeFileSync(join(root, 'main.js'), 'console.log(1)')
  assert.equal(runtimePath(root, 'arm64'), first)
  assert.notEqual(runtimePath(root, 'x64'), first)
  writeFileSync(patch, 'updated patch')
  assert.notEqual(runtimePath(root, 'arm64'), first)
})

test('the dev entry fails on an empty cache even with npm Electron installed', (t) => {
  fixture(t)
  const result = spawnSync(process.execPath, [join(import.meta.dirname, 'dev.mjs')], {
    encoding: 'utf8',
    env: process.env,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Missing Operon Electron/)
  assert.match(result.stderr, /npm run electron:restore/)
})

test('the builder can detect an empty cache but packaging fails for either CPU', (t) => {
  const { root } = fixture(t)
  const packager = { projectDir: root, config: {} }
  assert.equal(resolveRuntime(root, 'arm64', false), undefined)
  for (const [arch, cpu] of [
    [1, 'x64'],
    [3, 'arm64'],
  ]) {
    assert.throws(() => beforePack({ arch, packager }), new RegExp('Missing Operon Electron for ' + cpu))
  }
  assert.equal(packager.config.electronDist, undefined)
})

test('do not silently fall back when the cache is incomplete or the npm pin drifts', (t) => {
  const { root } = fixture(t)
  mkdirSync(runtimePath(root, 'arm64'), { recursive: true })
  assert.throws(() => resolveRuntime(root, 'arm64', false), /Missing Operon Electron/)
  writeFileSync(join(root, 'package.json'), '{"devDependencies":{"electron":"other"}}')
  assert.throws(() => resolveRuntime(root, 'x64', false), /upgraded together/)
})

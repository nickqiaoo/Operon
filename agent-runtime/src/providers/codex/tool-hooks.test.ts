import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { codexToolHooks } from './tool-hooks.js'

const dir = mkdtempSync(path.join(tmpdir(), 'codex-hooks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A stand-in `codex app-server` that answers `hooks/list` and logs its arguments. */
function fakeCodex(name: string, hooksList: string): string {
  const file = path.join(dir, name)
  writeFileSync(
    file,
    `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, `${name}.log`))}, JSON.stringify(process.argv.slice(2)) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  const reply = method === 'hooks/list' ? ${hooksList} : { result: {} }
  console.log(JSON.stringify({ id, ...reply }))
})
`,
  )
  chmodSync(file, 0o755)
  return file
}

it('trusts exactly the hook it passes, learning the hash once', async () => {
  const command = 'curl -K "/run dir/codex.curlrc" || echo {}'
  const codexPath = fakeCodex(
    'codex',
    `{ result: { data: [{ hooks: [
    { key: 'user', command: 'mine', currentHash: 'h0' }, { key: 'flags:0', command: ${JSON.stringify(command)}, currentHash: 'h1' }] }] } }`,
  )
  const [first, second] = await Promise.all([
    codexToolHooks(command, { codexPath }),
    codexToolHooks(command, { codexPath }),
  ])
  expect(first).toEqual({
    PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command }] }],
    state: { 'flags:0': { trusted_hash: 'h1' } },
  })
  expect(second).toBe(first)
  const runs = readFileSync(path.join(dir, 'codex.log'), 'utf8').trim().split('\n')
  expect(runs).toHaveLength(1)
  expect(JSON.parse(runs[0])).toEqual([
    'app-server',
    '-c',
    `hooks.PreToolUse=[{matcher="",hooks=[{type="command",command=${JSON.stringify(command)}}]}]`,
  ])
})

it('goes without on a CLI that has no hooks', async () => {
  const codexPath = fakeCodex('old-codex', `{ error: { code: -32601, message: 'unknown method' } }`)
  expect(await codexToolHooks('x', { codexPath })).toBeUndefined()
})

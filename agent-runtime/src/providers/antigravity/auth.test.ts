import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import { createAntigravityAuth, readAntigravityAuthStatus } from './auth.js'
import { AntigravityRuntimeProvider } from './index.js'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'agy-auth-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

async function fixture(failLogout = false) {
  const command = join(dir, 'agent')
  const log = join(dir, 'requests')
  await writeFile(command, `#!${process.execPath}
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('line', line => {
  const { id, method, params } = JSON.parse(line)
  require('node:fs').appendFileSync(${JSON.stringify(log)}, (method === 'authenticate' ? method + ':' + params.methodId : method) + '\\n')
  const init = { protocolVersion: 1, agentCapabilities: { auth: { logout: {} } },
    authMethods: [{ id: 'oauth-personal', name: 'Google' }] }
  const session = { sessionId: 'probe', configOptions: [{ id: 'model', category: 'model', name: 'Model', type: 'select',
    currentValue: 'pro', options: [{ value: 'pro', name: 'Pro' }, { value: 'flash', name: 'Flash' }] }] }
  const response = method === 'logout' && ${failLogout}
    ? { error: { code: -32603, message: 'logout failed' } }
    : { result: method === 'initialize' ? init : method === 'session/new' ? session : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...response }))
})
`, { mode: 0o700 })
  const ctx = createRuntimeContext({ resolveBinary: () => command })
  return { ctx, auth: createAntigravityAuth(ctx), calls: () => readFile(log, 'utf8') }
}

describe('Antigravity ACP account actions', () => {
  it.each([
    ['login', 'authenticate:oauth-personal'],
    ['logout', 'logout'],
    ['switch', 'logout\nauthenticate:oauth-personal'],
  ] as const)('%s uses explicit protocol requests', async (action, expected) => {
    const { auth, calls } = await fixture()
    await auth(action)
    expect(await calls()).toBe(`initialize\n${expected}\n`)
  })

  it('stops switching if logout fails', async () => {
    const { auth, calls } = await fixture(true)
    await expect(auth('switch')).rejects.toThrow(/logout failed/)
    expect(await calls()).toBe('initialize\nlogout\n')
  })

  it('loads the advertised models before the first chat', async () => {
    const { ctx, calls } = await fixture()
    const descriptor = await new AntigravityRuntimeProvider(ctx).getDescriptor()
    expect(descriptor.models.map(model => model.id)).toEqual(['pro', 'flash'])
    expect(await calls()).toContain('initialize\nsession/new\n')
  })
})

describe('Antigravity local sign-in state', () => {
  async function write(name: string, content: string) {
    await mkdir(join(dir, 'antigravity-acp'), { recursive: true })
    await writeFile(join(dir, 'antigravity-acp', name), content)
  }
  // Never the real Keychain: it is per user, not per GEMINI_HOME.
  const status = (keychain = false) => readAntigravityAuthStatus({ GEMINI_HOME: dir }, async () => keychain)
  const settings = (type: string) => write('settings.json', JSON.stringify({ auth: { type } }))

  it('is signed out when nothing is configured', async () => {
    expect(await status()).toEqual({ signedIn: false, authType: null })
  })

  it('is signed in when Google is the method and the token file exists', async () => {
    await settings('oauth-personal')
    await write('acp_token.json', '{}')
    expect(await status()).toEqual({ signedIn: true, authType: 'oauth-personal' })
  })

  it('is signed in when the token is in the Keychain instead of a file', async () => {
    await settings('oauth-personal')
    expect(await status(true)).toEqual({ signedIn: true, authType: 'oauth-personal' })
  })

  it('is signed out when there is no token anywhere', async () => {
    await settings('oauth-personal')
    expect(await status()).toEqual({ signedIn: false, authType: 'oauth-personal' })
  })

  it('is signed out when logout cleared the method but left a token', async () => {
    await write('settings.json', '{}')
    await write('acp_token.json', '{}')
    expect(await status(true)).toEqual({ signedIn: false, authType: null })
  })

  it('reports another method without calling it a Google sign-in', async () => {
    await settings('gemini-api-key')
    await write('acp_token.json', '{}')
    expect(await status(true)).toEqual({ signedIn: false, authType: 'gemini-api-key' })
  })

  it('treats a malformed settings file as signed out', async () => {
    await write('settings.json', '{')
    await write('acp_token.json', '{}')
    expect(await status()).toEqual({ signedIn: false, authType: null })
  })
})

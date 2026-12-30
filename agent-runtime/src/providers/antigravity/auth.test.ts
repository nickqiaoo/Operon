import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import { createAntigravityAuth, createAntigravityAuthStatus } from './auth.js'
import { AntigravityRuntimeProvider } from './index.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agy-auth-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function fixture(failLogout = false, listError?: { code: number; message: string }) {
  const command = join(dir, 'agent')
  const log = join(dir, 'requests')
  await writeFile(
    command,
    `#!${process.execPath}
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
    : method === 'session/list' && ${JSON.stringify(listError ?? null)}
    ? { error: ${JSON.stringify(listError ?? null)} }
    : method === 'session/list' ? { result: { sessions: [] } }
    : { result: method === 'initialize' ? init : method === 'session/new' ? session : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...response }))
})
`,
    { mode: 0o700 },
  )
  const ctx = createRuntimeContext({ resolveBinary: () => command })
  return {
    ctx,
    status: createAntigravityAuthStatus(ctx),
    auth: createAntigravityAuth(ctx),
    calls: () => readFile(log, 'utf8'),
  }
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
    expect(descriptor.models.map((model) => model.id)).toEqual(['pro', 'flash'])
    expect(await calls()).toContain('initialize\nsession/new\n')
  })
})

describe('Antigravity sign-in state', () => {
  it('is signed in when the agent lists its sessions, and starts none', async () => {
    const { status, calls } = await fixture()
    expect(await status()).toEqual({ signedIn: true })
    expect(await calls()).toBe('initialize\nsession/list\n')
  })

  it('is signed out when the agent answers auth_required', async () => {
    const { status } = await fixture(false, { code: -32000, message: 'Authentication required' })
    expect(await status()).toEqual({ signedIn: false })
  })

  it('does not mistake another failure for signed out', async () => {
    const { status } = await fixture(false, { code: -32603, message: 'disk full' })
    await expect(status()).rejects.toThrow('disk full')
  })

  it('says what is missing when the CLI is not installed', async () => {
    const status = createAntigravityAuthStatus(createRuntimeContext({ resolveBinary: () => undefined }))
    await expect(status()).rejects.toThrow(/Install the Antigravity CLI/)
  })
})

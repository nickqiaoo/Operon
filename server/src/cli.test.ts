import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const mini = 'a'.repeat(32)
const oldMini = 'b'.repeat(32)
const cloud = 'c'.repeat(32)

/** Stands in for the running node: answers the CLI and records what it changed. */
let server: Server
let home: string
let changes: Array<{ request: string; body?: unknown; token?: unknown }>

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    'GET /api/delegations/local/settings': { enabled: true, recent: [] },
    'GET /api/delegations/local/direct': {
      enabled: true,
      port: 47420,
      tailscale: { state: 'stopped' },
      error: 'Tailscale is not connected on this machine.',
      peers: [],
      lan: { enabled: true, addresses: ['192.168.1.4:47422'] },
      phones: { enabled: false, httpsPort: 47421 },
      broker: { enabled: false, signedIn: true },
    },
    'GET /api/delegations/local/peers': {
      peers: [
        { nodeId: mini, label: 'Mini', status: 'trusted' },
        { nodeId: oldMini, label: 'Mini', status: 'trusted' },
        { nodeId: cloud, label: 'Cloud', status: 'trusted' },
        { nodeId: 'd'.repeat(32), label: 'Gone', status: 'revoked' },
      ],
    },
    'GET /api/e2ee/devices': { devices: [{ id: 7, mobileDeviceId: 'x', mobileLabel: 'iPhone', lastSeenAt: null }] },
  }
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += String(chunk)
    const request = `${req.method} ${req.url}`
    if (req.method !== 'GET')
      changes.push({
        request,
        token: req.headers['x-operon-token'],
        ...(raw ? { body: JSON.parse(raw) as unknown } : {}),
      })
    res.setHeader('Content-Type', 'application/json').end(JSON.stringify(answers[request] ?? { ok: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  home = mkdtempSync(path.join(tmpdir(), 'operon-cli-'))
  mkdirSync(path.join(home, 'run'))
  writeFileSync(path.join(home, 'plugin-server.json'), JSON.stringify({ port: (server.address() as AddressInfo).port }))
  writeFileSync(path.join(home, 'run', 'api-token'), 'secret')
})
beforeEach(() => {
  changes = []
})
afterAll(() => {
  server.close()
  rmSync(home, { recursive: true, force: true })
})

function operon(...args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'cli.ts'), ...args], {
      env: { ...process.env, OPERON_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      out += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out }))
  })
}

describe('operon command line', { timeout: 30_000 }, () => {
  it('shows how the machine can be reached', async () => {
    const { code, out } = await operon('remote')
    expect(code).toBe(0)
    expect(out).toMatch(/Access from your other machines\s+on\n/)
    expect(out).toMatch(/Broker\s+off\n/)
    expect(out).toMatch(/Local network\s+on\s+192\.168\.1\.4:47422/)
    expect(out).toMatch(/Tailscale\s+on\s+Tailscale is not connected/)
    expect(changes).toEqual([])
  })

  it('changes one setting at a time', async () => {
    await operon('remote', 'access', 'off')
    await operon('remote', 'lan', 'on')
    await operon('remote', 'tailscale', 'off')
    expect(changes).toEqual([
      { request: 'POST /api/delegations/local/settings', body: { enabled: false }, token: 'secret' },
      { request: 'POST /api/delegations/local/direct', body: { lan: true }, token: 'secret' },
      { request: 'POST /api/delegations/local/direct', body: { enabled: false }, token: 'secret' },
    ])
    expect((await operon('remote', 'lan')).code).toBe(1)
    expect((await operon('remote', 'wifi', 'on')).code).toBe(1)
    expect(changes).toHaveLength(3)
  })

  it('does not turn Broker off unasked', async () => {
    const refused = await operon('remote', 'broker', 'off')
    expect(refused.code).toBe(1)
    expect(refused.out).toContain('--yes')
    expect(changes).toEqual([])
    expect((await operon('remote', 'broker', 'off', '--yes')).code).toBe(0)
    expect(changes).toMatchObject([{ request: 'POST /api/delegations/local/direct', body: { broker: false } }])
  })

  it('unpairs by name, and by id when names repeat', async () => {
    expect((await operon('node', 'unpair', 'cloud')).code).toBe(0)
    const several = await operon('node', 'unpair', 'Mini')
    expect(several.code).toBe(1)
    expect(several.out).toContain(oldMini)
    expect((await operon('node', 'unpair', 'Gone')).code).toBe(1)
    expect((await operon('node', 'unpair', oldMini.slice(0, 8))).code).toBe(0)
    expect(changes.map((change) => change.request)).toEqual([
      `POST /api/delegations/local/peers/${cloud}/revoke`,
      `POST /api/delegations/local/peers/${oldMini}/revoke`,
    ])
  })

  it('lists and removes paired devices', async () => {
    expect((await operon('device', 'list')).out).toMatch(/7\s+"iPhone"\s+never seen/)
    expect((await operon('device', 'remove', '8')).code).toBe(1)
    expect(changes).toEqual([])
    expect((await operon('device', 'remove', '7')).code).toBe(0)
    expect(changes).toMatchObject([{ request: 'DELETE /api/e2ee/devices/7' }])
  })
})

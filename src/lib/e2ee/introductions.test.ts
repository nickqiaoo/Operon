import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDeviceKeypair, deviceIntroductionKey, fingerprintPublicKey, open, seal } from '@shared/e2ee/crypto'
import { base64ToBytes, bytesToBase64, pairingAad, utf8, type StoredRemotePairing } from '@shared/e2ee/protocol'
import { syncDevicePairings } from './introductions'

const source = 'a'.repeat(32)
const target = 'b'.repeat(32)
const other = 'c'.repeat(32)
const deviceId = crypto.randomUUID()
const primary = createDeviceKeypair()
const desktop = createDeviceKeypair()
const store = new Map<string, StoredRemotePairing>()
const direct = 'https://air.tail1234.ts.net:47421'
const machines = [
  { nodeId: source, label: 'Mini', online: true, paired: true, current: true },
  { nodeId: target, label: 'Air', online: true, paired: false, current: false },
]
let accountless = false
let drop = false
let legacy = false
const publications: string[] = []
const remember = vi.fn()
vi.mock('./device-store', () => ({
  getRemotePairing: async (id: string) => store.get(id),
  saveRemotePairing: async (p: StoredRemotePairing) => store.set(p.nodeId, p),
  removeRemotePairing: async (id: string) => store.delete(id),
}))
vi.mock('../remote-route', () => ({
  getRouteMode: () => (accountless ? 'direct' : 'auto'),
  isAccountless: () => accountless,
  saveDirectAddress: vi.fn(),
  rememberLocalMachine: (...args: unknown[]) => remember(...args),
}))
vi.mock('../api-client', () => ({
  remoteTransport: (id: string) => ({ nodeId: id, baseUrl: async () => 'https://broker.example/' + id + '/api' }),
  requestVia: async (transport: { nodeId: string }, path: string, init: RequestInit) => {
    expect(transport.nodeId).toBe(source)
    expect(path).toBe('/e2ee/introductions')
    if (legacy) throw new Error('Not found')
    if (!init.body) return { peers: accountless ? [target] : [other, target] }
    const body = JSON.parse(String(init.body))
    expect(Object.keys(body).sort()).toEqual(['directOnly', 'publicKey', 'target'])
    expect(body.target).toBe(target)
    publications.push(body.publicKey)
    return {
      nodeId: target,
      nodePublicKey: bytesToBase64(desktop.publicKey),
      desktopId: 'air',
      desktopName: 'Air',
      direct,
      pairingId: 'intro:' + crypto.randomUUID(),
    }
  },
}))

beforeEach(() => {
  store.clear()
  remember.mockClear()
  publications.length = 0
  drop = accountless = legacy = false
  store.set(source, {
    v: 1,
    nodeId: source,
    desktopId: 'mini',
    nodePublicKey: 'mini',
    nodeFingerprint: 'mini',
    deviceId,
    devicePublicKey: bytesToBase64(primary.publicKey),
    devicePrivateKey: bytesToBase64(primary.privateKey),
    keyId: fingerprintPublicKey(primary.publicKey),
    pairedAt: 1,
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe((accountless ? direct : 'https://broker.example/' + target) + '/api/e2ee/pair/claim')
      const { pairingId, envelope } = JSON.parse(String(init.body))
      const key = deviceIntroductionKey(
        desktop.privateKey,
        base64ToBytes(publications.at(-1)!),
        pairingId,
        target,
        deviceId,
      )
      expect(open(envelope, key, pairingAad(pairingId, 'claim'))).toHaveLength(0)
      if (drop) throw new Error('Lost confirmation')
      return Response.json(seal(utf8('air'), key, pairingAad(pairingId, 'status-response')))
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const sync = () => syncDevicePairings(machines, new AbortController().signal)
it('only contacts a trusted online account peer and retries with its own key after losing the confirmation', async () => {
  drop = true
  expect(await sync()).toBe(false)
  expect(store.has(target)).toBe(false)
  drop = false
  expect(await sync()).toBe(true)
  expect(publications).toHaveLength(2)
  expect(publications[0]).toBe(publications[1])
  expect(publications[0]).not.toBe(store.get(source)?.devicePublicKey)
  expect(store.get(target)).toMatchObject({ deviceId, introducedBy: source, devicePublicKey: publications[0] })
  expect(store.size).toBe(2)
  expect(await sync()).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('discovers a Tailscale-only peer without contacting Broker', async () => {
  accountless = true
  expect(await syncDevicePairings([machines[0]], new AbortController().signal)).toBe(true)
  expect(remember).toHaveBeenCalledWith({ nodeId: target, label: 'Air' })
})

it('skips an offline target and never uses an introduced pairing to authorize another', async () => {
  expect(await syncDevicePairings([machines[0], { ...machines[1], online: false }], new AbortController().signal)).toBe(
    false,
  )
  store.get(source)!.introducedBy = other
  expect(await sync()).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it('preserves existing records when discovery is unavailable or a confirmation is not authentic', async () => {
  legacy = true
  expect(await sync()).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
  legacy = false
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: 'confirmed' }))
  expect(await sync()).toBe(false)
  expect(store.has(target)).toBe(false)
  expect(store.get(source)?.keyId).toBe(fingerprintPublicKey(primary.publicKey))
})

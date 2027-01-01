import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeviceKeypair, derivePairingKey, fingerprintPublicKey, open, seal } from '@shared/e2ee/crypto'
import {
  base64ToBytes,
  bytesToBase64,
  decodeEnvelope,
  E2EE_PROOF_HEADER,
  pairingAad,
  utf8,
  type RemotePairingQrPayload,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import type { LanEndpoint } from '@shared/lan'
import { pairRemoteNode, parsePairingQr } from './pairing'
import { listLocalMachines, resetNetworkRoutes, setAccountless, setRouteMode } from '../remote-route'

const native = vi.hoisted(() => ({
  supportsLan: () => true,
  lanFetch: vi.fn<(_endpoint: LanEndpoint, request: Request) => Promise<Response>>(),
  discoverLan: vi.fn<() => Promise<LanEndpoint>>(),
  save: vi.fn<(pairing: StoredRemotePairing) => Promise<void>>(),
}))
vi.mock('../lan-transport', () => native)
vi.mock('../native', () => ({ nativePlatform: () => 'ios' }))
vi.mock('../web-auth', () => ({ getUserId: () => 'owner' }))
vi.mock('./device-store', () => ({
  getOrCreateDeviceId: async () => crypto.randomUUID(),
  saveRemotePairing: native.save,
}))

const id = '1'.repeat(32)
const host = '192.168.0.2'
const direct = 'https://mini.tail1234.ts.net:47421'
const broker = 'https://broker.example'
const pin = '2'.repeat(64)
const desktop = createDeviceKeypair()
let qr: RemotePairingQrPayload
const external = vi.fn<typeof fetch>()
const pair = () => pairRemoteNode({ qr, deviceName: 'My phone' })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_BROKER_URL', broker)
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem(key: string) {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
    removeItem(key: string) {
      values.delete(key)
    },
  })
  vi.stubGlobal('window', { fetch: external, setTimeout, clearTimeout })
  vi.stubGlobal('fetch', external)
  external.mockReset().mockRejectedValue(new Error('No Internet'))
  native.lanFetch.mockReset()
  native.discoverLan.mockReset().mockRejectedValue(new Error('Discovery blocked'))
  native.save.mockReset().mockResolvedValue(undefined)
  resetNetworkRoutes()
  qr = {
    v: 1,
    nodeId: id,
    desktopName: 'Mini',
    desktopId: crypto.randomUUID(),
    lan: { hosts: [host], port: 47422, pin },
    nodePublicKey: bytesToBase64(desktop.publicKey),
    nodeFingerprint: fingerprintPublicKey(desktop.publicKey),
    pairingId: crypto.randomUUID(),
    pairingSecret: bytesToBase64(crypto.getRandomValues(new Uint8Array(32))),
    expiresAt: Date.now() + 60_000,
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('phone pairing', () => {
  it('accepts LAN-only codes with a pin and keeps support for earlier pairing codes', () => {
    const parse = (extra: Partial<RemotePairingQrPayload>) => parsePairingQr(JSON.stringify({ ...qr, ...extra }))
    expect(parse({}).lan).toEqual(qr.lan)
    expect(() => parse({ lan: { ...qr.lan!, pin: 'wrong' } })).toThrow('invalid')
    expect(() => parse({ lan: { ...qr.lan!, hosts: ['example.org'] } })).toThrow('invalid')
    expect(parse({ lan: undefined, direct }).direct).toBe(direct)
    expect(parse({ brokerUrl: broker, lan: { ...qr.lan!, hosts: ['127.0.0.1'] } }).lan).toBeUndefined()
  })

  it('requires a sealed approval from the scanned computer before remembering a LAN-only machine', async () => {
    setAccountless(true)
    const key = derivePairingKey(base64ToBytes(qr.pairingSecret), qr.pairingId)
    native.lanFetch.mockImplementation(async (endpoint, request) => {
      expect(endpoint).toEqual({ host, port: 47422, pin })
      expect(request.headers.has('authorization')).toBe(false)
      const { pathname } = new URL(request.url)
      if (pathname === '/direct/ping') return Response.json({ v: 1 })
      if (pathname.endsWith('/claim')) {
        const body = await request.json()
        const claim = open(body.envelope, key, pairingAad(qr.pairingId, 'claim'))
        expect(JSON.parse(new TextDecoder().decode(claim))).toMatchObject({ deviceName: 'My phone', platform: 'ios' })
        return Response.json({ status: 'pending' })
      }
      expect(pathname).toBe('/api/e2ee/pair/status/' + qr.pairingId)
      expect(native.save).not.toHaveBeenCalled()
      const proof = decodeEnvelope(request.headers.get(E2EE_PROOF_HEADER)!)
      expect(open(proof, key, pairingAad(qr.pairingId, 'status-proof'))).toHaveLength(0)
      const approval = { status: 'confirmed', nodePublicKey: qr.nodePublicKey, nodeFingerprint: qr.nodeFingerprint }
      return Response.json(seal(utf8(JSON.stringify(approval)), key, pairingAad(qr.pairingId, 'status-response')))
    })
    const said: string[] = []
    const result = pairRemoteNode({ qr, deviceName: 'My phone', onStatus: (status) => said.push(status) })
    // Nobody has to do anything over there, so nothing says to, and there is no wait.
    await vi.advanceTimersByTimeAsync(200)
    expect((await result).nodeId).toBe(id)
    expect(said).toEqual(['confirmed'])
    expect(native.save).toHaveBeenCalledOnce()
    expect(listLocalMachines()).toEqual([{ nodeId: id, label: 'Mini' }])
    expect(external).not.toHaveBeenCalled()
  })

  it('waits for somebody to approve it on a computer with an older version, and says so', async () => {
    setAccountless(true)
    const key = derivePairingKey(base64ToBytes(qr.pairingSecret), qr.pairingId)
    const answers = ['pending', 'pending', 'confirmed']
    native.lanFetch.mockImplementation(async (_endpoint, request) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/direct/ping') return Response.json({ v: 1 })
      if (pathname.endsWith('/claim')) return Response.json({ status: 'pending' })
      const { nodePublicKey, nodeFingerprint } = qr
      const answer = { status: answers.shift(), nodePublicKey, nodeFingerprint }
      return Response.json(seal(utf8(JSON.stringify(answer)), key, pairingAad(qr.pairingId, 'status-response')))
    })
    const said: string[] = []
    const result = pairRemoteNode({ qr, deviceName: 'My phone', onStatus: (status) => said.push(status) })
    await vi.advanceTimersByTimeAsync(2100)
    expect((await result).nodeId).toBe(id)
    expect(said).toEqual(['pending', 'pending', 'confirmed'])
  })

  it('does not send the claim to a discovered endpoint with a different pin', async () => {
    setAccountless(true)
    native.lanFetch.mockRejectedValue(new Error('Address changed'))
    native.discoverLan.mockResolvedValue({ host, pin: 'f'.repeat(64), port: 47422 })
    const failure = expect(pair()).rejects.toThrow('same Wi-Fi')
    await vi.advanceTimersByTimeAsync(200)
    await failure
    expect(native.lanFetch).toHaveBeenCalledOnce()
    expect(native.save).not.toHaveBeenCalled()
    expect(external).not.toHaveBeenCalled()
  })

  it('uses a reachable Tailscale address for Auto pairing before Broker', async () => {
    qr = { ...qr, direct, brokerUrl: broker, lan: undefined }
    external
      .mockResolvedValueOnce(Response.json({ nodeId: id }))
      .mockResolvedValueOnce(Response.json({ status: 'expired' }))
    await expect(pair()).rejects.toThrow('expired')
    expect(external.mock.calls.map(([url]) => url)).toEqual([direct + '/direct/ping', direct + '/api/e2ee/pair/claim'])
  })

  it('keeps Broker only pairing off all direct routes', async () => {
    setRouteMode(id, 'broker')
    qr = { ...qr, direct, brokerUrl: broker }
    external.mockResolvedValueOnce(Response.json({ status: 'expired' }))
    await expect(pair()).rejects.toThrow('expired')
    expect(external.mock.calls[0][0]).toBe(broker + '/u/owner/n/' + id + '/api/e2ee/pair/claim')
    expect(native.lanFetch).not.toHaveBeenCalled()
    expect(native.discoverLan).not.toHaveBeenCalled()
  })
})

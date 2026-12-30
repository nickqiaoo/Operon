import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bytesToBase64,
  decodeEnvelope,
  E2EE_CONTEXT_HEADER,
  E2EE_DEVICE_HEADER,
  E2EE_FRAMING_HEADER,
  E2EE_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_PROOF_HEADER,
  encodeStreamFrame,
  responseContext,
  responseFrameAad,
  utf8,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import { createDeviceKeypair, deriveRemoteDirectionKeys, fingerprintPublicKey, seal } from '@shared/e2ee/crypto'
import { lanOrigin, type LanEndpoint, type LanInfo } from '@shared/lan'
import { DIRECT_INFO_PATH } from '@shared/delegations'

/**
 * Which way a sealed request from the phone app goes (remote-route.ts):
 * authenticated Local Network, Tailscale, or Broker.
 * The machine and Broker are stand-ins that record what reached them.
 */

const node = 'b'.repeat(32)
const direct = 'https://mini.tail1234.ts.net:47421'
const broker = 'https://broker.example'
const brokerUrl = (path: string) => `${broker}/u/user-1/n/${node}/api${path}`

// Node's fetch types (jsdom's AbortSignal does not fit them); remote-route keeps its state here.
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value)
  },
  removeItem: (key: string) => {
    store.delete(key)
  },
  clear: () => store.clear(),
})

const pairing = vi.hoisted(() => ({ value: null as StoredRemotePairing | null }))
const native = vi.hoisted(() => ({
  supportsLan: vi.fn(() => false),
  lanFetch: vi.fn<(_endpoint: LanEndpoint, request: Request) => Promise<Response>>(),
  discoverLan: vi.fn<() => Promise<LanEndpoint>>(),
}))
vi.mock('../lan-transport', () => native)
vi.mock('./device-store', () => ({
  getRemotePairing: async () => pairing.value,
  removeRemotePairing: async () => undefined,
}))

const { secureBrokerFetch } = await import('./secure-fetch')
const { saveLanInfo } = await import('../lan-route')
const {
  clearRouteProbe,
  clientRouteStatus,
  directOnlyNodeBaseUrl,
  listLocalMachines,
  rememberLocalMachine,
  remoteRouteTestUtils,
  saveDirectAddress,
  setAccountless,
  setRouteMode,
} = await import('../remote-route')

interface Sent {
  url: string
  method: string
  headers: Headers
  body: string
}
let sent: Sent[]
/** How the direct address behaves: answering, unreachable, or turning requests away unread. */
let machine: 'up' | 'down' | 'turns-away'
let pinged: number

const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.origin === direct) {
    if (url.pathname === '/direct/ping') {
      pinged += 1
      if (machine === 'down') throw new TypeError('Load failed')
      return Response.json({ v: 1, nodeId: node })
    }
    if (machine === 'down') throw new TypeError('Load failed')
  }
  sent.push({ url: request.url, method: request.method, headers: request.headers, body: await request.text() })
  if (url.origin === direct && machine === 'turns-away') {
    return Response.json(
      { error: 'direct_unavailable', message: 'Direct connections need end-to-end encryption' },
      { status: 503 },
    )
  }
  // Neither stand-in seals answers; an unencrypted error is handed back as is.
  return Response.json({ error: 'not_found' }, { status: 404 })
})

const call = (path: string, init?: RequestInit) =>
  secureBrokerFetch(fetchImpl as typeof fetch, brokerUrl(path), {
    ...init,
    headers: { authorization: 'Bearer broker-token', ...init?.headers },
  })

beforeEach(() => {
  const device = createDeviceKeypair()
  const machineKeys = createDeviceKeypair()
  pairing.value = {
    v: 1,
    nodeId: node,
    desktopId: 'desk',
    deviceId: 'phone-1',
    pairedAt: 1,
    nodePublicKey: bytesToBase64(machineKeys.publicKey),
    nodeFingerprint: fingerprintPublicKey(machineKeys.publicKey),
    devicePrivateKey: bytesToBase64(device.privateKey),
    devicePublicKey: bytesToBase64(device.publicKey),
    keyId: fingerprintPublicKey(device.publicKey),
  }
  sent = []
  machine = 'up'
  pinged = 0
  fetchImpl.mockClear()
  native.supportsLan.mockReturnValue(false)
  native.lanFetch.mockReset()
  native.discoverLan.mockReset().mockRejectedValue(new Error('Not found'))
  localStorage.clear()
  remoteRouteTestUtils.reset()
})

afterEach(() => localStorage.clear())

describe('the route a sealed request takes', () => {
  it('goes through Broker while the machine has shared no address', async () => {
    await call('/fs/read?path=a')
    expect(sent.map((s) => s.url)).toEqual([brokerUrl('/fs/read?path=a')])
    expect(pinged).toBe(0)
  })

  it('goes straight to the machine once its address answers, sealed, without the Broker token', async () => {
    saveDirectAddress(node, direct)
    await call('/fs/read?path=a')
    expect(sent.map((s) => s.url)).toEqual([`${direct}/api/fs/read?path=a`])
    expect(sent[0].headers.get(E2EE_HEADER)).toBe('v1')
    expect(sent[0].headers.get(E2EE_DEVICE_HEADER)).toBe('phone-1')
    expect(sent[0].headers.get('authorization')).toBeNull()
    expect(await clientRouteStatus(fetchImpl as typeof fetch, node)).toMatchObject({
      mode: 'auto',
      address: direct,
      route: 'direct',
    })
  })

  it('checks again on resume even when the previous failure is still cached', async () => {
    saveDirectAddress(node, direct)
    machine = 'down'
    await call('/fs/read')
    machine = 'up'
    clearRouteProbe(node)
    expect(await clientRouteStatus(fetchImpl, node, true)).toMatchObject({ route: 'direct' })
    expect(pinged).toBe(2)
  })

  it('ignores an address that is not HTTPS on a MagicDNS name', async () => {
    saveDirectAddress(node, 'http://192.168.1.20:47420')
    saveDirectAddress(node, 'http://100.100.0.2:47420')
    await call('/fs/read')
    expect(sent.map((s) => new URL(s.url).origin)).toEqual([broker])
  })

  it('goes through Broker when the address does not answer', async () => {
    saveDirectAddress(node, direct)
    machine = 'down'
    await call('/fs/read')
    expect(sent.map((s) => new URL(s.url).origin)).toEqual([broker])
    expect(await clientRouteStatus(fetchImpl as typeof fetch, node)).toMatchObject({
      route: 'broker',
      error: expect.any(String),
    })
  })

  it('sends a request the direct listener turned away through Broker, body and all', async () => {
    saveDirectAddress(node, direct)
    machine = 'turns-away'
    await call('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' })
    expect(sent.map((s) => new URL(s.url).origin)).toEqual([new URL(direct).origin, broker])
    // Sealed twice, so the second is not a replay of the first.
    expect(JSON.parse(sent[0].body).nonce).not.toBe(JSON.parse(sent[1].body).nonce)
    expect(sent[1].headers.get('authorization')).toBe('Bearer broker-token')
  })

  it('sends a read again through Broker when the connection fails, but never a write', async () => {
    saveDirectAddress(node, direct)
    await call('/fs/read') // the address answers: trusted for a while
    machine = 'down'
    sent = []
    await call('/fs/read')
    expect(sent.map((s) => new URL(s.url).origin)).toEqual([broker])

    remoteRouteTestUtils.reset()
    machine = 'up'
    await call('/fs/read')
    machine = 'down'
    sent = []
    await expect(call('/fs/write', { method: 'POST', body: '{}' })).rejects.toThrow()
    expect(sent).toHaveLength(0)
  })

  it('set to Direct only, answers that it cannot reach the machine instead of using Broker', async () => {
    setRouteMode(node, 'direct')
    machine = 'down'
    saveDirectAddress(node, direct)
    const res = await call('/fs/read')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'direct_unreachable' })
    expect(sent).toHaveLength(0)
  })

  it('set to Broker only, never tries the address', async () => {
    setRouteMode(node, 'broker')
    saveDirectAddress(node, direct)
    await call('/fs/read')
    expect(sent.map((s) => new URL(s.url).origin)).toEqual([broker])
    expect(pinged).toBe(0)
  })
})

describe('without an account', () => {
  const callDirectOnly = (path: string, init?: RequestInit) =>
    secureBrokerFetch(fetchImpl as typeof fetch, `${directOnlyNodeBaseUrl(node)}${path}`, init)

  beforeEach(() => {
    setAccountless(true)
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
  })

  it('sends the stand-in Broker URL straight to the machine', async () => {
    saveDirectAddress(node, direct)
    await callDirectOnly('/fs/read?path=a')
    expect(sent.map((s) => s.url)).toEqual([`${direct}/api/fs/read?path=a`])
  })

  it('has no Broker to fall back on, whatever the mode says', async () => {
    setRouteMode(node, 'broker')
    saveDirectAddress(node, direct)
    machine = 'down'
    const res = await callDirectOnly('/fs/read')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'direct_unreachable' })
    expect(sent).toHaveLength(0)
  })

  it('asks to pair, without sending anything, for a machine it has no key for', async () => {
    pairing.value = null
    const res = await callDirectOnly('/fs/read')
    expect(res.status).toBe(426)
    expect(sent).toHaveLength(0)
  })

  it('keeps the machines it paired with', () => {
    rememberLocalMachine({ nodeId: node, label: 'Mini' })
    rememberLocalMachine({ nodeId: node, label: 'Mac mini' })
    expect(listLocalMachines()).toEqual([{ nodeId: node, label: 'Mac mini' }])
  })
})

const local: LanEndpoint = { host: '192.168.1.27', port: 47422, pin: '8'.repeat(64) }
const localInfo: LanInfo = { hosts: [local.host], port: local.port, pin: local.pin }

/** A real, nonce-bound response, like the one returned by the desktop's E2EE middleware. */
function directInfoResponse(request: Request, info: LanInfo) {
  const { deviceId, keyId } = pairing.value!
  const { nonce } = decodeEnvelope(request.headers.get(E2EE_PROOF_HEADER)!)
  const context = responseContext({ method: 'GET', apiPath: DIRECT_INFO_PATH, requestNonce: nonce })
  const key = deriveRemoteDirectionKeys(pairing.value!).response
  const innerContentType = 'application/json'
  const aad = responseFrameAad({
    deviceId,
    keyId,
    context,
    status: 200,
    framing: 'ndjson',
    innerContentType,
    seq: 0,
    final: true,
  })
  const envelope = seal(utf8(JSON.stringify({ lan: info, address: null })), key, aad)
  return new Response(encodeStreamFrame({ ...envelope, seq: 0, final: true }, 'ndjson'), {
    headers: {
      [E2EE_HEADER]: 'v1',
      [E2EE_CONTEXT_HEADER]: context,
      [E2EE_FRAMING_HEADER]: 'ndjson',
      [E2EE_INNER_CONTENT_TYPE_HEADER]: innerContentType,
    },
  })
}

describe('Local Network on a paired phone', () => {
  beforeEach(() => {
    native.supportsLan.mockReturnValue(true)
    saveLanInfo(node, localInfo)
    native.lanFetch.mockImplementation(async (_, request) => {
      if (new URL(request.url).pathname === DIRECT_INFO_PATH) return directInfoResponse(request, localInfo)
      sent.push({ url: request.url, method: request.method, headers: request.headers, body: await request.text() })
      return Response.json({ error: 'not_found' }, { status: 404 })
    })
  })

  it('proves the device once for concurrent calls and prefers LAN to Tailscale and Broker', async () => {
    saveDirectAddress(node, direct)
    await Promise.all([call('/read'), call('/write', { method: 'POST', body: 'private text' })])
    expect(native.lanFetch).toHaveBeenCalledTimes(3)
    expect(native.discoverLan).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(sent).toHaveLength(2)
    for (const request of sent) {
      expect(request.url.startsWith(lanOrigin(local) + '/api/')).toBe(true)
      expect(request.headers.get(E2EE_HEADER)).toBe('v1')
      expect(request.headers.has('authorization')).toBe(false)
      expect(request.body).not.toContain('private text')
    }
    expect(await clientRouteStatus(fetchImpl, node)).toMatchObject({ mode: 'auto', route: 'lan' })
  })

  it('finds an existing direct-only pairing even with an old Tailscale address and no LAN hint', async () => {
    setAccountless(true)
    saveLanInfo(node, null)
    saveDirectAddress(node, direct)
    native.discoverLan.mockResolvedValue(local)
    await call('/read')
    expect(native.discoverLan).toHaveBeenCalledOnce()
    expect(sent[0].url).toBe(lanOrigin(local) + '/api/read')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a discovered certificate not named in the paired desktop’s sealed reply', async () => {
    saveLanInfo(node, null)
    native.discoverLan.mockResolvedValue({ ...local, pin: 'a'.repeat(64) })
    setAccountless(true)
    expect((await call('/read')).status).toBe(503)
    expect(native.lanFetch).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('discovers a new local address after DHCP, authenticates it and remembers it', async () => {
    const moved = { ...local, host: '10.1.2.7' }
    native.discoverLan.mockResolvedValue(moved)
    native.lanFetch.mockImplementation(async (endpoint, request) => {
      if (endpoint.host !== moved.host) throw new TypeError('No route')
      return directInfoResponse(request, { ...localInfo, hosts: [moved.host] })
    })
    expect(await clientRouteStatus(fetchImpl, node, true)).toMatchObject({ address: lanOrigin(moved), route: 'lan' })
    clearRouteProbe(node)
    expect((await clientRouteStatus(fetchImpl, node, true)).route).toBe('lan')
    expect(native.discoverLan).toHaveBeenCalledTimes(1)
  })

  it('moves existing subscriptions off Broker once LAN recovers without a network change', async () => {
    const previousWindow = globalThis.window
    const reconnect = vi.fn()
    const events = new EventTarget()
    events.addEventListener('operon:network-change', reconnect)
    vi.stubGlobal('window', events)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      native.lanFetch.mockRejectedValueOnce(new TypeError('Local Network permission pending'))
      await call('/read')
      expect(sent[0].url).toBe(brokerUrl('/read'))
      expect(reconnect).not.toHaveBeenCalled()
      vi.setSystemTime(Date.now() + 16_000)
      await Promise.all([call('/events'), call('/read')])
      expect(sent).toHaveLength(3)
      expect(sent.slice(1).every((request) => request.url.startsWith(lanOrigin(local)))).toBe(true)
      expect(reconnect).toHaveBeenCalledOnce()
      // Rechecking the same healthy route must not restart the live streams.
      vi.setSystemTime(Date.now() + 46_000)
      await call('/read')
      expect(reconnect).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      vi.stubGlobal('window', previousWindow)
    }
  })

  it('tries Tailscale, then Broker, if both direct paths lose a read', async () => {
    saveDirectAddress(node, direct)
    expect((await clientRouteStatus(fetchImpl, node, true)).route).toBe('lan')
    native.lanFetch.mockRejectedValue(new TypeError('Wi-Fi lost'))
    machine = 'turns-away'
    await call('/read')
    expect(sent.map((r) => new URL(r.url).origin)).toEqual([direct, broker])
  })

  it('never duplicates a write with an ambiguous outcome on Wi-Fi', async () => {
    saveDirectAddress(node, direct)
    await clientRouteStatus(fetchImpl, node, true)
    native.lanFetch.mockRejectedValue(new TypeError('Wi-Fi lost'))
    await expect(call('/write', { method: 'POST', body: 'once' })).rejects.toThrow('Wi-Fi lost')
    expect(fetchImpl).not.toHaveBeenCalled()
    await call('/read')
    expect(sent.map((r) => new URL(r.url).origin)).toEqual([direct])
  })

  it('keeps direct-only traffic off Broker even on failure', async () => {
    setRouteMode(node, 'direct')
    saveDirectAddress(node, direct)
    await clientRouteStatus(fetchImpl, node, true)
    native.lanFetch.mockRejectedValue(new TypeError('Wi-Fi lost'))
    machine = 'down'
    expect((await call('/read')).status).toBe(503)
    expect(sent).toEqual([])
  })

  it('does not expose a request to Broker after a Direct only pairing is removed', async () => {
    setRouteMode(node, 'direct')
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    pairing.value = null
    expect((await call('/write', { method: 'POST', body: 'private' })).status).toBe(426)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(native.lanFetch).not.toHaveBeenCalled()
  })

  it('never probes a LAN address in Broker only or in a browser', async () => {
    setRouteMode(node, 'broker')
    await call('/read')
    await clientRouteStatus(fetchImpl, node, true)
    setRouteMode(node, 'auto')
    native.supportsLan.mockReturnValue(false)
    await call('/read')
    expect(sent.map((r) => new URL(r.url).origin)).toEqual([broker, broker])
    expect(native.lanFetch).not.toHaveBeenCalled()
    expect(native.discoverLan).not.toHaveBeenCalled()
  })

  it('authenticates only the Broker hop and can use LAN with an expired account token', async () => {
    vi.stubEnv('VITE_BROKER_URL', broker)
    const refresh = vi.fn().mockRejectedValue(new Error('Offline'))
    const originalFetch = globalThis.fetch
    vi.stubGlobal('fetch', refresh)
    vi.stubGlobal('window', { fetch: fetchImpl, dispatchEvent: vi.fn() })
    try {
      const { installFetchAuthInterceptor } = await import('../web-auth')
      const token = (exp: number) => 'h.' + btoa(JSON.stringify({ sub: 'user-1', exp })) + '.s'
      localStorage.setItem('operon.web.access', token(1))
      installFetchAuthInterceptor()
      await window.fetch(brokerUrl('/read'))
      expect(refresh).not.toHaveBeenCalled()
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(sent[0].headers.has('authorization')).toBe(false)
      const access = token(Math.floor(Date.now() / 1000) + 3600)
      localStorage.setItem('operon.web.access', access)
      saveDirectAddress(node, direct)
      native.lanFetch.mockRejectedValue(new TypeError('Wi-Fi lost'))
      machine = 'turns-away'
      await window.fetch(brokerUrl('/second'))
      expect(sent[1].headers.has('authorization')).toBe(false)
      expect(sent[2].headers.get('authorization')).toBe('Bearer ' + access)
      await window.fetch(broker + '.unrelated.test/other')
      expect(sent[3].headers.has('authorization')).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      vi.stubGlobal('fetch', originalFetch)
    }
  })
})

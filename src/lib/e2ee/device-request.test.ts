import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeviceKeypair, deriveRemoteDirectionKeys, fingerprintPublicKey } from '@shared/e2ee/crypto'
import { createCPaceShare } from '@shared/e2ee/cpace'
import {
  DeviceRequestError,
  answerDeviceRequest,
  type DeviceRequest,
  type DeviceRequestStart,
} from '@shared/e2ee/device-request'
import {
  E2EE_DEVICE_HEADER,
  E2EE_HEADER,
  E2EE_KEY_HEADER,
  E2EE_TIME_HEADER,
  PAIRING_HEADER,
  REMOTE_TUNNEL_HEADER,
  WINDOW_KEY_HEADER,
  bytesToBase64,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import type { StorageAdapter, MobilePairingStorageAdapter } from '../../../server/src/storage/interface'
import type { MobilePairingRow } from '../../../server/src/types/mobile'
import { remoteE2EERoutes } from '../../../server/src/routes/remote-e2ee'
import {
  approveDeviceRequest,
  deviceRequestTestUtils,
  initDeviceRequests,
  listDeviceRequests,
} from '../../../server/src/services/device-requests'
import { initDesktopIdentity } from '../../../server/src/services/mobile/identity'
import {
  createRemoteE2EEMiddleware,
  getConfirmedRemoteDeviceKeys,
  initRemoteE2EE,
} from '../../../server/src/services/remote-e2ee'
import { initOwnWindow } from '../../../server/src/services/own-window'
import { requestDeviceAccess } from './device-request'
import { sealHttp } from './sealed-http'

// The real client against the real routes; only the network between them is ours.
const nodeId = 'a'.repeat(32)
const broker = 'https://broker.example'
const base = `${broker}/u/owner/n/${nodeId}`
const windowKey = 'k'.repeat(64)

vi.mock('../../../server/src/gateway/saas/config', () => ({ getSaasConfig: () => ({ nodeId, nodeToken: 'token' }) }))
vi.mock('../api-client', () => ({ remoteTransport: () => ({ baseUrl: async () => `${base}/api` }) }))
vi.mock('../native', () => ({ nativePlatform: () => 'web' }))
const device = vi.hoisted(() => ({ id: '', saved: [] as StoredRemotePairing[] }))
vi.mock('./device-store', () => ({
  getOrCreateDeviceId: async () => device.id,
  saveRemotePairing: async (pairing: StoredRemotePairing) => void device.saved.push(pairing),
}))

let app: Hono
let rows: MobilePairingRow[]
let confirmed: string[]
let added: DeviceRequest[]
/** What Broker does to a request on its way. */
let relay: (request: Request, forward: (request: Request) => Promise<Response>) => Promise<Response>

const toMachine = async (request: Request) => {
  const headers = new Headers(request.headers)
  headers.set(REMOTE_TUNNEL_HEADER, '1')
  const body = request.method === 'GET' ? undefined : await request.text()
  return app.request(request.url.replace(base, 'http://localhost'), { method: request.method, headers, body })
}

beforeEach(() => {
  vi.useFakeTimers()
  const values = new Map<string, unknown>()
  const keyValues = {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => void values.set(key, value),
  } as unknown as StorageAdapter
  initDesktopIdentity(keyValues)
  rows = []
  confirmed = []
  added = []
  device.saved = []
  device.id = crypto.randomUUID()
  const storage = {
    insertMobilePairing: (input) => {
      const row: MobilePairingRow = {
        ...input,
        id: rows.length + 1,
        mobileLabel: input.mobileLabel ?? null,
        createdAt: Date.now(),
        confirmedAt: Date.now(),
        revokedAt: null,
        lastSeenAt: null,
      }
      rows = [...rows.filter((other) => other.mobileDeviceId !== input.mobileDeviceId), row]
      return row
    },
    touchMobilePairingLastSeen: () => {},
    getMobilePairingByDevice: (_desktop, id) => rows.find((row) => row.mobileDeviceId === id) ?? null,
  } as Partial<MobilePairingStorageAdapter> as MobilePairingStorageAdapter
  initRemoteE2EE({
    storage,
    mode: 'required',
    onPairingConfirmed: (pairing) => confirmed.push(pairing.mobileLabel ?? ''),
  })
  deviceRequestTestUtils.reset()
  initOwnWindow(windowKey)
  initDeviceRequests({ canAsk: () => true, onChange: (request) => void (request && added.push(request)) })
  app = new Hono()
  app.use('/api/*', createRemoteE2EEMiddleware())
  app.route('/api/e2ee', remoteE2EERoutes())
  relay = (request, forward) => forward(request)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      init?.signal?.throwIfAborted()
      return relay(new Request(input, { ...init, signal: undefined }), toMachine)
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

interface Asked {
  result: Promise<StoredRemotePairing | string>
  code: () => string
  controller: AbortController
}

/** A device asks; resolves once its number is on screen, or it was refused. */
async function ask(name = 'Chrome on Windows'): Promise<Asked> {
  const controller = new AbortController()
  const codes: string[] = []
  const result = requestDeviceAccess({
    nodeId,
    deviceName: name,
    signal: controller.signal,
    onCode: (code) => codes.push(code),
  }).catch((error: unknown) => (error instanceof DeviceRequestError ? error.reason : 'aborted'))
  await vi.advanceTimersByTimeAsync(0)
  return { result, code: () => codes[0], controller }
}

const wrong = (code: string, by = 1) => String((Number(code) + by) % 1_000_000).padStart(6, '0')
const settled = async (asked: Asked) => {
  await vi.advanceTimersByTimeAsync(2_000)
  return asked.result
}
/** Somebody types a number; the device looks once a second. */
async function typed<T>(answer: Promise<T>, wait = 2_000): Promise<T> {
  await vi.advanceTimersByTimeAsync(wait)
  return answer
}

describe('a device asking for access with a number', () => {
  it('is trusted once its number is typed, with keys both ends agree on', async () => {
    const sent: string[] = []
    relay = async (request, forward) => {
      sent.push(request.url + (await request.clone().text()))
      return forward(request)
    }
    const asked = await ask()
    expect(asked.code()).toMatch(/^\d{6}$/)
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ deviceName: 'Chrome on Windows', kind: 'device' })
    // Nothing is written before it is typed.
    expect(rows).toEqual([])

    expect(await typed(approveDeviceRequest(added[0].id, asked.code()))).toEqual({ ok: true })
    const pairing = (await settled(asked)) as StoredRemotePairing
    expect(device.saved).toEqual([pairing])
    expect(confirmed).toEqual(['Chrome on Windows (web)'])
    expect(listDeviceRequests()).toEqual([])
    expect(getConfirmedRemoteDeviceKeys(pairing.deviceId, pairing.keyId)).toEqual(deriveRemoteDirectionKeys(pairing))
    // The number itself went to nobody.
    expect(sent.length).toBeGreaterThan(2)
    expect(JSON.stringify([sent, added])).not.toMatch(new RegExp(`\\b${asked.code()}\\b`))
  })

  it('ends after three wrong numbers, and the right one no longer helps', async () => {
    const asked = await ask()
    const [{ id }] = listDeviceRequests()
    expect(await typed(approveDeviceRequest(id, wrong(asked.code())))).toEqual({ ok: false, triesLeft: 2 })
    // The same mistake again costs nothing.
    expect(await approveDeviceRequest(id, wrong(asked.code()))).toEqual({ ok: false, triesLeft: 2 })
    expect(await typed(approveDeviceRequest(id, wrong(asked.code(), 2)))).toEqual({ ok: false, triesLeft: 1 })
    expect(await typed(approveDeviceRequest(id, wrong(asked.code(), 3)))).toEqual({ ok: false, triesLeft: 0 })
    expect(await approveDeviceRequest(id, asked.code())).toEqual({ ok: false, triesLeft: 0 })
    expect(await settled(asked)).toBe('declined')
    expect(rows).toEqual([])
    // Mistyping is not a refusal: it can ask again right away.
    expect((await ask()).code()).toMatch(/^\d{6}$/)
  })

  it('takes the right number after a wrong one, also when two people type at once', async () => {
    const asked = await ask()
    const [{ id }] = listDeviceRequests()
    const answers = [approveDeviceRequest(id, wrong(asked.code())), approveDeviceRequest(id, asked.code())]
    expect(await typed(Promise.all(answers), 5_000)).toEqual([{ ok: false, triesLeft: 2 }, { ok: true }])
    expect(await settled(asked)).toMatchObject({ nodeId })
  })

  it('denied: holds off new requests for ten minutes, not one already waiting', async () => {
    const stranger = await ask('Stranger')
    device.id = crypto.randomUUID()
    const own = await ask('iPhone')
    const [first, second] = listDeviceRequests()
    expect([first.deviceName, second.deviceName]).toEqual(['Stranger', 'iPhone'])

    const response = await app.request(`/api/e2ee/requests/${first.id}/decline`, { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await settled(stranger)).toBe('declined')
    expect(await typed(approveDeviceRequest(second.id, own.code()))).toEqual({ ok: true })
    expect(await settled(own)).toMatchObject({ nodeId })

    device.id = crypto.randomUUID()
    expect(await (await ask()).result).toBe('paused')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect((await ask()).code()).toMatch(/^\d{6}$/)
  })

  it('shows at most three at once, and a device that reloads only once', async () => {
    await ask('One')
    await ask('One again')
    expect(listDeviceRequests().map((request) => request.deviceName)).toEqual(['One again'])
    for (const name of ['Two', 'Three']) {
      device.id = crypto.randomUUID()
      await ask(name)
    }
    device.id = crypto.randomUUID()
    expect(await (await ask('Four')).result).toBe('busy')
    expect(listDeviceRequests()).toHaveLength(3)
  })

  it('takes the question down when the device gives up or closes the page', async () => {
    const asked = await ask()
    expect(listDeviceRequests()).toHaveLength(1)
    asked.controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(listDeviceRequests()).toEqual([])
    expect(await asked.result).toBe('aborted')

    const closed = await ask()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(listDeviceRequests()).toEqual([])
    expect(await settled(closed)).toBe('expired')
  })

  it('runs out after five minutes', async () => {
    const unanswered = await ask()
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 2_000)
    expect(listDeviceRequests()).toEqual([])
    expect(await unanswered.result).toBe('expired')
  })

  it('checks a number typed while the phone was asleep as soon as it wakes', async () => {
    const asleep = await ask()
    const [{ id }] = listDeviceRequests()
    relay = async () => {
      throw new TypeError('Load failed')
    }
    const answer = { ok: false, triesLeft: 3, unanswered: true }
    expect(await typed(approveDeviceRequest(id, asleep.code()), 20_000)).toEqual(answer)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(listDeviceRequests()).toHaveLength(1)
    relay = (request, forward) => forward(request)
    expect(await settled(asleep)).toMatchObject({ nodeId })
    expect(listDeviceRequests()).toEqual([])
    expect(rows).toHaveLength(1)
  })

  it('survives answers that get lost on the way back', async () => {
    // Every reply arrives, and the device does not hear that it did the first time.
    let lose = true
    relay = async (request, forward) => {
      const response = await forward(request)
      if (!request.url.endsWith('/reply')) return response
      lose = !lose
      if (!lose) throw new TypeError('Load failed')
      return response
    }
    const asked = await ask()
    const [{ id }] = listDeviceRequests()
    expect(await typed(approveDeviceRequest(id, wrong(asked.code())), 4_000)).toEqual({ ok: false, triesLeft: 2 })
    expect(await typed(approveDeviceRequest(id, asked.code()), 4_000)).toEqual({ ok: true })
    expect(await settled(asked)).toMatchObject({ nodeId })
    expect(rows).toHaveLength(1)
  })

  it('points to a pairing code where nobody can be asked, or the version is too old', async () => {
    initDeviceRequests({ canAsk: () => false })
    expect(await (await ask()).result).toBe('unavailable')
    relay = async () => new Response('404 Not Found', { status: 404 })
    expect(await (await ask()).result).toBe('unavailable')
    relay = async () => Response.json({ error: 'node offline' }, { status: 503 })
    expect(await (await ask()).result).toBe('failed')
  })
})

describe('Broker in the middle of it', () => {
  const own = createDeviceKeypair()
  const claimOf = (deviceName: string) =>
    JSON.stringify({
      deviceId: crypto.randomUUID(),
      deviceName,
      platform: 'web',
      devicePublicKey: bytesToBase64(own.publicKey),
      deviceFingerprint: fingerprintPublicKey(own.publicKey),
    })
  const ownCard = JSON.stringify({ nodeId, desktopId: 'desktop', publicKey: bytesToBase64(own.publicKey) })
  const resend = (request: Request, body: unknown) =>
    new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(body) })
  const isStart = (request: Request) => request.url.endsWith('/pair/request')
  const isPoll = (request: Request) => request.method === 'GET'

  it('cannot put its own key in the place of the device', async () => {
    relay = async (request, forward) => {
      if (!isStart(request)) return forward(request)
      const start = (await request.json()) as DeviceRequestStart
      return forward(resend(request, { ...start, claim: claimOf('Chrome on Windows') }))
    }
    const asked = await ask()
    const [{ id }] = listDeviceRequests()
    // The person types what the device shows, and the device will not have it.
    expect(await typed(approveDeviceRequest(id, asked.code()))).toEqual({ ok: false, triesLeft: 2 })
    expect(rows).toEqual([])
    asked.controller.abort()
  })

  it('cannot put its own key in the place of the machine', async () => {
    relay = async (request, forward) => {
      const response = await forward(request)
      if (!isPoll(request)) return response
      const progress = (await response.json()) as object
      return Response.json('card' in progress ? { ...progress, card: ownCard } : progress)
    }
    const asked = await ask()
    const [{ id }] = listDeviceRequests()
    expect(await typed(approveDeviceRequest(id, asked.code()))).toEqual({ ok: false, triesLeft: 2 })
    expect(device.saved).toEqual([])
    expect(rows).toEqual([])
    asked.controller.abort()
  })

  it('cannot tell the device it was allowed, and has three guesses at its number', async () => {
    let start: DeviceRequestStart | undefined
    let attempt = 0
    let share = ''
    relay = async (request) => {
      if (isStart(request)) {
        start = (await request.json()) as DeviceRequestStart
        share = start.share
      } else if (request.url.endsWith('/reply')) {
        share = ((await request.json()) as { share: string }).share
      } else if (isPoll(request) && start) {
        if (attempt === 0) {
          attempt = 1
          return Response.json({ status: 'confirmed', card: ownCard })
        }
        const code = `00000${attempt}`
        const guess = { requestId: start.id, attempt, code, nodeId, claim: start.claim, card: ownCard, share }
        const answer = answerDeviceRequest(guess)
        attempt += 1
        return Response.json({ status: 'typed', attempt: guess.attempt, card: ownCard, ...answer, expected: undefined })
      }
      return Response.json({ ok: true })
    }
    const asked = await ask()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await asked.result).toBe('declined')
    expect(attempt).toBe(4)
    expect(device.saved).toEqual([])
  })

  it('cannot pass for a device whose number it does not know', async () => {
    const send = (path: string, body: unknown) =>
      toMachine(
        new Request(`${base}/api/e2ee/pair/request${path}`, {
          method: 'POST',
          headers: { [PAIRING_HEADER]: 'v1' },
          body: JSON.stringify(body),
        }),
      )
    const id = '5'.repeat(32)
    const half = createCPaceShare({ secret: '000000', context: new Uint8Array(), id: new Uint8Array() })
    const start = { id, claim: claimOf('Mine'), share: bytesToBase64(half.share) }
    expect((await send('', start)).status).toBe(200)
    expect((await send(`/${id}/reply`, { attempt: 1, tag: bytesToBase64(new Uint8Array(64)) })).status).toBe(409)
    const answer = approveDeviceRequest(id, '482913')
    // No second chance with a proof: whoever shows the number has it right.
    expect((await send(`/${id}/reply`, { attempt: 1, tag: bytesToBase64(new Uint8Array(64)) })).status).toBe(409)
    expect(await answer).toEqual({ ok: false, triesLeft: 0 })
    expect(rows).toEqual([])

    // Nor with a half that would make the result the same whatever the number is.
    const neutral = bytesToBase64(new Uint8Array(32))
    expect((await send('', { ...start, id: '6'.repeat(32), share: neutral })).status).toBe(200)
    expect(await approveDeviceRequest('6'.repeat(32), '482913')).toEqual({ ok: false, triesLeft: 0 })
    expect(rows).toEqual([])
  })
})

describe('who may call what', () => {
  /** A request as a paired device sends it: sealed with its own key. */
  const sealedBy = async (pairing: StoredRemotePairing, path: string, body?: unknown) => {
    const request = new Request(`${base}/api/e2ee${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const sealed = await sealHttp(request, pairing, `/api/e2ee${path}`)
    const response = await toMachine(sealed.request)
    return response.ok ? sealed.open(response) : response
  }
  /** Pairs a phone by its number, then has another device ask. */
  const phoneAndStranger = async () => {
    const own = await ask('iPhone')
    await typed(approveDeviceRequest(listDeviceRequests()[0].id, own.code()))
    const phone = (await settled(own)) as StoredRemotePairing
    device.id = crypto.randomUUID()
    const other = await ask('Chrome on Windows')
    return { phone, other, id: listDeviceRequests()[0].id }
  }

  it('lets a paired phone see the request and type the number', async () => {
    const { phone, other, id } = await phoneAndStranger()
    const listed = await (await sealedBy(phone, '/requests')).text()
    expect(JSON.parse(listed).requests).toMatchObject([{ id, deviceName: 'Chrome on Windows' }])
    expect(listed).not.toContain(other.code())

    const approve = `/requests/${id}/approve`
    const mistyped = await typed(sealedBy(phone, approve, { code: wrong(other.code()) }))
    expect(await mistyped.json()).toEqual({ ok: false, triesLeft: 2 })
    expect(rows).toHaveLength(1)
    expect(await (await typed(sealedBy(phone, approve, { code: other.code() }))).json()).toEqual({ ok: true })
    expect(await settled(other)).toMatchObject({ nodeId })
    expect(confirmed).toEqual(['iPhone (web)', 'Chrome on Windows (web)'])
  })

  it('lets a paired phone turn it down, until the phone itself is removed', async () => {
    const { phone, other, id } = await phoneAndStranger()
    rows = rows.map((row) => ({ ...row, status: 'revoked' as const }))
    expect((await sealedBy(phone, `/requests/${id}/decline`, {})).status).toBe(403)
    expect(listDeviceRequests()).toHaveLength(1)
    rows = rows.map((row) => ({ ...row, status: 'confirmed' as const }))
    expect((await sealedBy(phone, `/requests/${id}/decline`, {})).status).toBe(200)
    expect(await settled(other)).toBe('declined')
  })

  it('takes the number from the window here, by the key it has', async () => {
    const asked = await ask()
    const approve = (headers: Record<string, string>) =>
      app.request(`/api/e2ee/requests/${added[0].id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ code: asked.code() }),
        headers,
      })
    expect((await approve({ [WINDOW_KEY_HEADER]: 'x'.repeat(64) })).status).toBe(403)
    initOwnWindow(undefined)
    expect((await approve({ [WINDOW_KEY_HEADER]: '' })).status).toBe(403)
    initOwnWindow(windowKey)
    expect(await (await typed(Promise.resolve(approve({ [WINDOW_KEY_HEADER]: windowKey })))).json()).toEqual({
      ok: true,
    })
    expect(await settled(asked)).toMatchObject({ nodeId })
  })

  it('takes the number from nobody else: not a local program, the device that asks, or Broker', async () => {
    const { phone, other, id } = await phoneAndStranger()
    const approve = `/api/e2ee/requests/${id}/approve`
    const body = JSON.stringify({ code: other.code() })
    // A local program with the api token sees the list, as the window does, but cannot approve.
    expect((await app.request('/api/e2ee/requests')).status).toBe(200)
    expect((await app.request(approve, { method: 'POST', body })).status).toBe(403)
    // Nor by dressing up as the tunnel or as the phone.
    const tunnel = { [REMOTE_TUNNEL_HEADER]: '1' }
    const asPhone = { [E2EE_HEADER]: 'v1', [E2EE_DEVICE_HEADER]: phone.deviceId, [E2EE_KEY_HEADER]: phone.keyId }
    const disguises: Record<string, string>[] = [
      tunnel,
      { ...tunnel, [PAIRING_HEADER]: 'v1' },
      asPhone,
      { ...tunnel, ...asPhone, [E2EE_TIME_HEADER]: String(Date.now()) },
    ]
    for (const headers of disguises) {
      const response = await app.request(approve, { method: 'POST', body, headers })
      expect(response.ok).toBe(false)
      expect(response.status).toBeLessThan(500)
    }
    // The asking device seals with its own key, which is not trusted yet.
    const own = createDeviceKeypair()
    const stranger = {
      ...phone,
      deviceId: device.id,
      devicePrivateKey: bytesToBase64(own.privateKey),
      devicePublicKey: bytesToBase64(own.publicKey),
      keyId: fingerprintPublicKey(own.publicKey),
    }
    expect((await sealedBy(stranger, `/requests/${id}/approve`, { code: other.code() })).status).toBe(403)
    expect((await sealedBy(stranger, '/requests')).status).toBe(403)
    expect(listDeviceRequests()).toHaveLength(1)
    expect(rows).toHaveLength(1)
    other.controller.abort()
  })

  it('takes a request only from the tunnel, and only a whole one', async () => {
    const asked = await ask()
    const pair = '/api/e2ee/pair/request'
    const own = createDeviceKeypair()
    const claim = {
      deviceId: crypto.randomUUID(),
      deviceName: 'Chrome',
      platform: 'web',
      devicePublicKey: bytesToBase64(own.publicKey),
      deviceFingerprint: fingerprintPublicKey(own.publicKey),
    }
    const whole = { id: '7'.repeat(32), claim: JSON.stringify(claim), share: bytesToBase64(new Uint8Array(32)) }
    const headers = { [REMOTE_TUNNEL_HEADER]: '1', [PAIRING_HEADER]: 'v1' }
    const post = (body: unknown, more: Record<string, string> = headers) =>
      app.request(pair, { method: 'POST', body: JSON.stringify(body), headers: more })
    expect((await post(whole, {})).status).toBe(403)
    const broken = [
      {},
      { ...whole, id: '7' },
      { ...whole, claim: 'nonsense' },
      { ...whole, claim: JSON.stringify({ ...claim, deviceFingerprint: 'another' }) },
      { ...whole, share: bytesToBase64(new Uint8Array(16)) },
      { ...whole, more: 1 },
    ]
    for (const body of broken) expect((await post(body)).status).toBe(400)
    expect((await app.request(`${pair}/${whole.id}`, { headers })).status).toBe(404)
    expect(listDeviceRequests()).toHaveLength(1)
    expect((await post(whole)).status).toBe(200)
    asked.controller.abort()
  })
})

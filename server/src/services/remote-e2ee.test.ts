import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import {
  E2EE_CONTEXT_HEADER,
  E2EE_DEVICE_HEADER,
  E2EE_FRAMING_HEADER,
  E2EE_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_KEY_HEADER,
  E2EE_PROOF_HEADER,
  E2EE_FRAME_BYTES,
  E2EE_TIME_HEADER,
  REMOTE_TUNNEL_HEADER,
  base64ToBytes,
  bytesToBase64,
  decodeStreamFrame,
  encodeEnvelope,
  pairingAad,
  readInnerContentType,
  requestAad,
  responseContext,
  responseFrameAad,
  utf8,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import { RecordReader } from '@shared/e2ee/records'
import type { MobilePairingStorageAdapter, StorageAdapter } from '../storage/interface.js'
import type { CreateMobilePairingInput, MobilePairingRow, MobilePairingStatus } from '../types/mobile.js'
import { fingerprintPublicKey, initDesktopIdentity } from './mobile/identity.js'
import { createDeviceKeypair, derivePairingKey, deriveRemoteDirectionKeys, open, seal } from '@shared/e2ee/crypto'
import {
  approveRemotePairing,
  claimRemotePairing,
  createRemoteE2EEMiddleware,
  getPairingApprovalNonce,
  initRemoteE2EE,
  requiresSecureApproval,
  startRemotePairing,
} from './remote-e2ee.js'
import { remoteE2EERoutes } from '../routes/remote-e2ee.js'
import { getConfirmedRemoteDeviceKeys } from './remote-e2ee.js'
import { createDirectIngress } from './direct-ingress.js'
import { serve } from '@hono/node-server'
import type http from 'node:http'
import type { AddressInfo } from 'node:net'

// startRemotePairing refuses without a connected node; the values are otherwise
// opaque to the approval path under test.
vi.mock('../gateway/saas/config.js', () => ({
  getSaasConfig: () => ({ nodeId: 'node-test', nodeToken: 'token-test' }),
}))

let storage: TestStorage
let pairing: StoredRemotePairing

beforeAll(() => {
  storage = new TestStorage()
  const desktop = initDesktopIdentity(storage)
  const device = createDeviceKeypair()
  const deviceId = crypto.randomUUID()
  const keyId = fingerprintPublicKey(device.publicKey)
  storage.insertMobilePairing({
    desktopId: desktop.desktopId,
    mobileDeviceId: deviceId,
    mobilePublicKey: device.publicKey,
    mobileFingerprint: keyId,
    pairingNonce: crypto.randomUUID(),
    status: 'confirmed',
  })
  pairing = {
    v: 1,
    nodeId: 'node-test',
    desktopId: desktop.desktopId,
    nodePublicKey: bytesToBase64(desktop.publicKey),
    nodeFingerprint: desktop.fingerprint,
    deviceId,
    devicePrivateKey: bytesToBase64(device.privateKey),
    devicePublicKey: bytesToBase64(device.publicKey),
    keyId,
    pairedAt: Date.now(),
  }
})

describe('remote E2EE middleware', () => {
  it('decrypts a generic request and independently encrypts streamed response frames', async () => {
    initRemoteE2EE({ storage, mode: 'required' })
    const app = new Hono()
    app.use('/api/*', createRemoteE2EEMiddleware())
    app.post('/api/echo', async (c) => c.json({ received: await c.req.json() }))

    const keys = deriveRemoteDirectionKeys(pairing)
    const apiPath = '/api/echo?test=1'
    const time = Date.now()
    const aad = requestAad({
      method: 'POST',
      apiPath,
      deviceId: pairing.deviceId,
      keyId: pairing.keyId,
      innerContentType: 'application/json',
      time,
    })
    const envelope = seal(utf8(JSON.stringify({ secret: 'broker cannot read this' })), keys.request, aad)
    const context = responseContext({ method: 'POST', apiPath, requestNonce: envelope.nonce })
    const response = await app.request(`http://localhost${apiPath}`, {
      method: 'POST',
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [E2EE_HEADER]: 'v1',
        [E2EE_DEVICE_HEADER]: pairing.deviceId,
        [E2EE_KEY_HEADER]: pairing.keyId,
        [E2EE_INNER_CONTENT_TYPE_HEADER]: 'application/json',
        [E2EE_TIME_HEADER]: String(time),
        'content-type': 'application/json',
      },
      body: JSON.stringify(envelope),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get(E2EE_HEADER)).toBe('v1')
    expect(response.headers.get(E2EE_CONTEXT_HEADER)).toBe(context)
    const plaintext: Uint8Array[] = []
    for (const line of (await response.text()).trim().split('\n')) {
      const frame = decodeStreamFrame(line)
      plaintext.push(
        open(
          frame,
          keys.response,
          responseFrameAad({
            deviceId: pairing.deviceId,
            keyId: pairing.keyId,
            context,
            status: response.status,
            framing: 'ndjson',
            innerContentType: 'application/json',
            seq: frame.seq,
            final: frame.final,
          }),
        ),
      )
    }
    const decoded = new TextDecoder().decode(concat(plaintext))
    expect(JSON.parse(decoded)).toEqual({ received: { secret: 'broker cannot read this' } })
  })

  it("drops the route's own length and cache headers instead of carrying them onto the ciphertext", async () => {
    initRemoteE2EE({ storage, mode: 'required' })
    const app = new Hono()
    app.use('/api/*', createRemoteE2EEMiddleware())
    // Shaped like the attachment route: explicit length, immutable caching.
    const bytes = new Uint8Array(4096).map((_, i) => i % 251)
    app.get('/api/blob', (c) =>
      c.body(bytes.buffer, 200, {
        'Content-Type': 'image/png',
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
      }),
    )

    const keys = deriveRemoteDirectionKeys(pairing)
    const apiPath = '/api/blob'
    const time = Date.now()
    const envelope = seal(
      new Uint8Array(),
      keys.request,
      requestAad({
        method: 'GET',
        apiPath,
        deviceId: pairing.deviceId,
        keyId: pairing.keyId,
        innerContentType: '',
        time,
      }),
    )
    const context = responseContext({ method: 'GET', apiPath, requestNonce: envelope.nonce })
    const response = await app.request(`http://localhost${apiPath}`, {
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [E2EE_HEADER]: 'v1',
        [E2EE_DEVICE_HEADER]: pairing.deviceId,
        [E2EE_KEY_HEADER]: pairing.keyId,
        [E2EE_TIME_HEADER]: String(time),
        [E2EE_PROOF_HEADER]: encodeEnvelope(envelope),
      },
    })

    // A plaintext Content-Length truncates the longer ciphertext; immutable
    // caching lets a client replay a response bound to another request's nonce.
    expect(response.headers.get('content-length')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')
    const frames = (await response.text()).trim().split('\n').map(decodeStreamFrame)
    expect(frames.at(-1)?.final).toBe(true)
    const plaintext = concat(
      frames.map((frame) =>
        open(
          frame,
          keys.response,
          responseFrameAad({
            deviceId: pairing.deviceId,
            keyId: pairing.keyId,
            context,
            status: 200,
            framing: 'ndjson',
            innerContentType: 'image/png',
            seq: frame.seq,
            final: frame.final,
          }),
        ),
      ),
    )
    expect(plaintext).toEqual(bytes)
  })

  describe('a request Broker handles', () => {
    const post = (path: string, body: string, time: number | null = Date.now(), sealedAt = time ?? 0) => {
      const envelope = seal(
        utf8(body),
        deriveRemoteDirectionKeys(pairing).request,
        requestAad({
          method: 'POST',
          apiPath: path,
          deviceId: pairing.deviceId,
          keyId: pairing.keyId,
          innerContentType: 'application/json',
          time: sealedAt,
        }),
      )
      return {
        body: encodeEnvelope(envelope),
        headers: {
          [REMOTE_TUNNEL_HEADER]: '1',
          [E2EE_HEADER]: 'v1',
          [E2EE_DEVICE_HEADER]: pairing.deviceId,
          [E2EE_KEY_HEADER]: pairing.keyId,
          [E2EE_INNER_CONTENT_TYPE_HEADER]: 'application/json',
          ...(time === null ? {} : { [E2EE_TIME_HEADER]: String(time) }),
        } as Record<string, string>,
      }
    }
    const setup = () => {
      initRemoteE2EE({ storage, mode: 'required' })
      const seen: string[] = []
      const app = new Hono()
      app.use('/api/*', createRemoteE2EEMiddleware())
      app.post('/api/*', async (c) => {
        seen.push(await c.req.text())
        return c.json({ ok: true })
      })
      return {
        seen,
        send: (path: string, r: { body: string; headers: Record<string, string> }) =>
          app.request(path, { method: 'POST', ...r }),
      }
    }
    const big = JSON.stringify({ image: 'x'.repeat(200_000) })

    it('is refused when a byte of it changed', async () => {
      const { seen, send } = setup()
      const r = post('/api/a', big)
      const envelope = JSON.parse(r.body) as { ciphertext: string }
      const at = 100_000
      const flipped = envelope.ciphertext[at] === 'A' ? 'B' : 'A'
      const body = JSON.stringify({
        ...envelope,
        ciphertext: envelope.ciphertext.slice(0, at) + flipped + envelope.ciphertext.slice(at + 1),
      })
      expect((await send('/api/a', { ...r, body })).status).toBe(400)
      expect(seen).toEqual([])
    })

    it('is refused when it was cut short', async () => {
      const { seen, send } = setup()
      const r = post('/api/a', big)
      expect((await send('/api/a', { ...r, body: r.body.slice(0, -1000) })).status).toBe(400)
      const envelope = JSON.parse(r.body) as { ciphertext: string }
      const body = JSON.stringify({ ...envelope, ciphertext: envelope.ciphertext.slice(0, -400) })
      expect((await send('/api/a', { ...r, body })).status).toBe(400)
      expect(seen).toEqual([])
    })

    it('is refused when its body was swapped for that of another path, or its time changed', async () => {
      const { seen, send } = setup()
      expect((await send('/api/b', post('/api/a', big))).status).toBe(400)
      expect((await send('/api/a', post('/api/a', big, Date.now(), Date.now() - 1000))).status).toBe(400)
      expect(seen).toEqual([])
    })

    it('is refused a second time, when old, and without a time', async () => {
      const { seen, send } = setup()
      const r = post('/api/a', '1')
      expect((await send('/api/a', r)).status).toBe(200)
      const again = await send('/api/a', r)
      expect(again.status).toBe(409)
      expect(await again.json()).toMatchObject({ error: 'e2ee_replayed' })
      const old = await send('/api/a', post('/api/a', '2', Date.now() - 6 * 60_000))
      expect(old.status).toBe(409)
      expect(await old.json()).toMatchObject({ error: 'e2ee_stale' })
      const untimed = await send('/api/a', post('/api/a', '3', null))
      expect(untimed.status).toBe(400)
      expect(await untimed.json()).toMatchObject({ error: 'e2ee_time_required' })
      expect(seen).toEqual(['1'])
    })
  })

  it('splits a large response into frames that open one by one', async () => {
    initRemoteE2EE({ storage, mode: 'required' })
    const bytes = new Uint8Array(E2EE_FRAME_BYTES * 3 + 5).map((_, i) => i % 251)
    const app = new Hono()
    app.use('/api/*', createRemoteE2EEMiddleware())
    app.get('/api/large', (c) => c.body(bytes.buffer, 200, { 'Content-Type': 'application/json' }))
    const keys = deriveRemoteDirectionKeys(pairing)
    const time = Date.now()
    const envelope = seal(
      new Uint8Array(),
      keys.request,
      requestAad({
        method: 'GET',
        apiPath: '/api/large',
        deviceId: pairing.deviceId,
        keyId: pairing.keyId,
        innerContentType: '',
        time,
      }),
    )
    const response = await app.request('/api/large', {
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [E2EE_HEADER]: 'v1',
        [E2EE_DEVICE_HEADER]: pairing.deviceId,
        [E2EE_KEY_HEADER]: pairing.keyId,
        [E2EE_TIME_HEADER]: String(time),
        [E2EE_PROOF_HEADER]: encodeEnvelope(envelope),
      },
    })
    const context = responseContext({ method: 'GET', apiPath: '/api/large', requestNonce: envelope.nonce })
    const parts = (await response.text())
      .trim()
      .split('\n')
      .map(decodeStreamFrame)
      .map((frame) =>
        open(
          frame,
          keys.response,
          responseFrameAad({
            deviceId: pairing.deviceId,
            keyId: pairing.keyId,
            context,
            status: 200,
            framing: 'ndjson',
            innerContentType: 'application/json',
            seq: frame.seq,
            final: frame.final,
          }),
        ),
      )
    expect(parts.every((part) => part.length <= E2EE_FRAME_BYTES)).toBe(true)
    expect(parts).toHaveLength(5)
    expect(concat(parts)).toEqual(bytes)
  })

  describe('an answer to a client that takes gzip', () => {
    const history = JSON.stringify({
      messages: Array.from({ length: 2000 }, (_, id) => ({ id, role: 'assistant', text: 'the same few words' })),
    })

    /** One sealed GET; `sent` is the answer's size on the wire, `opened` what the frames hold. */
    const get = async (route: Response, accept?: 'gzip') => {
      initRemoteE2EE({ storage, mode: 'required' })
      const app = new Hono()
      app.use('/api/*', createRemoteE2EEMiddleware())
      app.get('/api/x', () => route)
      const identity = { deviceId: pairing.deviceId, keyId: pairing.keyId }
      const keys = deriveRemoteDirectionKeys(pairing)
      const request = { method: 'GET', apiPath: '/api/x' }
      const time = Date.now()
      const envelope = seal(
        new Uint8Array(),
        keys.request,
        requestAad({ ...request, ...identity, innerContentType: '', time }),
      )
      const response = await app.request('/api/x', {
        headers: {
          [REMOTE_TUNNEL_HEADER]: '1',
          [E2EE_HEADER]: 'v1',
          [E2EE_DEVICE_HEADER]: pairing.deviceId,
          [E2EE_KEY_HEADER]: pairing.keyId,
          [E2EE_TIME_HEADER]: String(time),
          [E2EE_PROOF_HEADER]: encodeEnvelope({ ...envelope, ...(accept && { accept }) }),
        },
      })
      const innerContentType = response.headers.get(E2EE_INNER_CONTENT_TYPE_HEADER) ?? ''
      const framing = response.headers.get(E2EE_FRAMING_HEADER) as 'ndjson' | 'sse'
      const context = responseContext({ ...request, requestNonce: envelope.nonce })
      const body = await response.text()
      const reader = new RecordReader(framing)
      reader.push(body)
      const records: string[] = []
      for (let record = reader.next(); record !== null; record = reader.next()) records.push(record)
      const opened = concat(
        records.map((record) => {
          const { seq, final, ...frame } = decodeStreamFrame(record)
          const aad = responseFrameAad({ ...identity, context, status: 200, framing, innerContentType, seq, final })
          return open(frame, keys.response, aad)
        }),
      )
      return { ...readInnerContentType(innerContentType), sent: body.length, opened }
    }

    it('is compressed before it is sealed, and says so where the seal covers it', async () => {
      const plain = await get(Response.json(JSON.parse(history)))
      expect(plain).toMatchObject({ contentType: 'application/json', gzip: false })
      expect(new TextDecoder().decode(plain.opened)).toBe(history)

      const zipped = await get(Response.json(JSON.parse(history)), 'gzip')
      expect(zipped).toMatchObject({ contentType: 'application/json', gzip: true })
      expect(gunzipSync(zipped.opened).toString()).toBe(history)
      expect(zipped.sent).toBeLessThan(plain.sent / 10)
    })

    it('stays as it is when compressing gains nothing or would hold events back', async () => {
      const png = new Uint8Array(300).map((_, i) => i % 251)
      const image = await get(new Response(png, { headers: { 'content-type': 'image/png' } }), 'gzip')
      expect(image).toMatchObject({ contentType: 'image/png', gzip: false, opened: png })

      const events = await get(
        new Response('data: 1\n\n', { headers: { 'content-type': 'text/event-stream' } }),
        'gzip',
      )
      expect(events).toMatchObject({ contentType: 'text/event-stream', gzip: false, opened: utf8('data: 1\n\n') })
    })

    it('fails, rather than ending early, when the route breaks off midway', async () => {
      const broken = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(utf8('{"half":')),
        pull: (controller) => controller.error(new Error('disk gone')),
      })
      const route = new Response(broken, { headers: { 'content-type': 'application/json' } })
      await expect(get(route, 'gzip')).rejects.toThrow()
    })
  })

  it('rejects plaintext remote requests in required mode but permits them in developer off mode', async () => {
    const required = new Hono()
    initRemoteE2EE({ storage, mode: 'required' })
    required.use('/api/*', createRemoteE2EEMiddleware())
    required.get('/api/value', (c) => c.json({ ok: true }))
    expect((await required.request('/api/value', { headers: { [REMOTE_TUNNEL_HEADER]: '1' } })).status).toBe(426)

    const developer = new Hono()
    initRemoteE2EE({ storage, mode: 'off' })
    developer.use('/api/*', createRemoteE2EEMiddleware())
    developer.get('/api/value', (c) => c.json({ ok: true }))
    const response = await developer.request('/api/value', { headers: { [REMOTE_TUNNEL_HEADER]: '1' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('lets broker-verified webhook events through in required mode without a device key', async () => {
    const app = new Hono()
    initRemoteE2EE({ storage, mode: 'required' })
    app.use('/api/*', createRemoteE2EEMiddleware())
    app.post('/api/integrations/events/linear', async (c) => c.json({ received: await c.req.json() }))
    app.get('/api/integrations/status', (c) => c.json({ ok: true }))
    const webhook = await app.request('/api/integrations/events/linear', {
      method: 'POST',
      headers: { [REMOTE_TUNNEL_HEADER]: '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'created' }),
    })
    expect(webhook.status).toBe(200)
    expect(await webhook.json()).toEqual({ received: { action: 'created' } })
    // Only the events prefix is exempt; the rest of /api/integrations still needs E2EE.
    expect((await app.request('/api/integrations/status', { headers: { [REMOTE_TUNNEL_HEADER]: '1' } })).status).toBe(
      426,
    )
  })
})

/**
 * A paired phone reaching this machine directly over Tailscale: through the
 * direct listener (as Tailscale Serve hands it on) to the real middleware.
 */
describe('a paired phone through the direct listener', () => {
  const listening = (server: http.Server) =>
    new Promise<number>((resolve) => {
      if (server.listening) resolve((server.address() as AddressInfo).port)
      else server.once('listening', () => resolve((server.address() as AddressInfo).port))
    })

  async function withListener(run: (base: string) => Promise<void>) {
    initRemoteE2EE({ storage, mode: 'required' })
    const app = new Hono()
    app.use('/api/*', createRemoteE2EEMiddleware())
    app.post('/api/echo', async (c) =>
      c.json({ received: await c.req.json(), remote: c.req.header(REMOTE_TUNNEL_HEADER) ?? null }),
    )
    app.route('/api/e2ee', remoteE2EERoutes())
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as http.Server
    const port = await listening(server)
    const ingress = createDirectIngress({
      localPort: () => port,
      localToken: () => undefined,
      delegationTunnelToken: 'tunnel-token',
      selfNodeId: () => 'node-test',
      trustedPeer: () => null,
      pairedDevice: (deviceId) => getConfirmedRemoteDeviceKeys(deviceId) !== null,
      e2eeRequired: () => true,
    })
    ingress.listen(0, '127.0.0.1')
    try {
      await run(`http://127.0.0.1:${await listening(ingress)}`)
    } finally {
      for (const each of [ingress, server]) {
        each.closeAllConnections()
        await new Promise((resolve) => each.close(resolve))
      }
    }
  }

  function sealed(method: string, apiPath: string, body?: unknown) {
    const keys = deriveRemoteDirectionKeys(pairing)
    const innerContentType = body === undefined ? '' : 'application/json'
    const time = Date.now()
    const aad = requestAad({
      method,
      apiPath,
      deviceId: pairing.deviceId,
      keyId: pairing.keyId,
      innerContentType,
      time,
    })
    const envelope = seal(body === undefined ? new Uint8Array() : utf8(JSON.stringify(body)), keys.request, aad)
    const headers: Record<string, string> = {
      [E2EE_HEADER]: 'v1',
      [E2EE_DEVICE_HEADER]: pairing.deviceId,
      [E2EE_KEY_HEADER]: pairing.keyId,
      [E2EE_INNER_CONTENT_TYPE_HEADER]: innerContentType,
      [E2EE_TIME_HEADER]: String(time),
    }
    if (body === undefined) headers[E2EE_PROOF_HEADER] = encodeEnvelope(envelope)
    else headers['content-type'] = 'application/json'
    return {
      init: { method, headers, ...(body === undefined ? {} : { body: encodeEnvelope(envelope) }) },
      context: responseContext({ method, apiPath, requestNonce: envelope.nonce }),
      async read(response: Response): Promise<unknown> {
        const innerType = response.headers.get(E2EE_INNER_CONTENT_TYPE_HEADER) ?? ''
        const parts = (await response.text())
          .trim()
          .split('\n')
          .map((line) => {
            const frame = decodeStreamFrame(line)
            return open(
              frame,
              keys.response,
              responseFrameAad({
                deviceId: pairing.deviceId,
                keyId: pairing.keyId,
                context: this.context,
                status: response.status,
                framing: 'ndjson',
                innerContentType: innerType,
                seq: frame.seq,
                final: frame.final,
              }),
            )
          })
        return JSON.parse(new TextDecoder().decode(concat(parts)))
      },
    }
  }

  it('is opened with its pairing key, as through Broker', async () => {
    await withListener(async (base) => {
      const request = sealed('POST', '/api/echo', { secret: 'over tailscale' })
      const response = await fetch(`${base}/api/echo`, request.init)
      expect(response.status).toBe(200)
      expect(response.headers.get(E2EE_CONTEXT_HEADER)).toBe(request.context)
      // The tunnel marker is not handed to ordinary routes, exactly as through Broker.
      expect(await request.read(response)).toEqual({ received: { secret: 'over tailscale' }, remote: null })
    })
  })

  it('still needs encryption: a plain request from a paired device id is refused', async () => {
    await withListener(async (base) => {
      const response = await fetch(`${base}/api/echo`, {
        method: 'POST',
        headers: { [E2EE_DEVICE_HEADER]: pairing.deviceId, 'content-type': 'application/json' },
        body: '{}',
      })
      expect(response.status).toBe(426)
    })
  })

  it('learns the direct address over the sealed channel', async () => {
    await withListener(async (base) => {
      const request = sealed('GET', '/api/e2ee/direct')
      const response = await fetch(`${base}/api/e2ee/direct`, request.init)
      expect(response.status).toBe(200)
      // Not published in this test.
      expect(await request.read(response)).toEqual({ address: null, lan: null })
    })
  })
})

function concat(chunks: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

/**
 * Approving a device is the only local call that mints a persistent,
 * internet-reachable credential, so it does not rest on the api-token gate —
 * which by design does not stop a same-user process. These cover the two
 * barriers that replace it: the nonce, and the closed HTTP route.
 */
describe('device pairing approval', () => {
  /** Drive a pairing to the 'pending' state the Approve button acts on. */
  const claimPairing = (payload: ReturnType<typeof startRemotePairing>) => {
    const device = createDeviceKeypair()
    const claim = {
      deviceId: crypto.randomUUID(),
      deviceName: 'Test phone',
      platform: 'ios' as const,
      devicePublicKey: bytesToBase64(device.publicKey),
      deviceFingerprint: fingerprintPublicKey(device.publicKey),
    }
    const key = derivePairingKey(base64ToBytes(payload.pairingSecret), payload.pairingId)
    claimRemotePairing({
      pairingId: payload.pairingId,
      envelope: seal(utf8(JSON.stringify(claim)), key, pairingAad(payload.pairingId, 'claim')),
    })
    return claim
  }

  it('rejects an approval that does not carry the pairing nonce', () => {
    initRemoteE2EE({ storage, mode: 'required', secureApprovalChannel: true })
    const payload = startRemotePairing()
    claimPairing(payload)

    expect(() => approveRemotePairing(payload.pairingId, 'not-the-nonce')).toThrow(/operon window/)
    expect(() => approveRemotePairing(payload.pairingId, '')).toThrow(/operon window/)
    // Still pending: a failed approval must not be a partial one.
    expect(storage.getMobilePairingByNonce(payload.pairingId)?.status).toBe('pending')
  })

  it('confirms with the nonce and tells the host exactly once', () => {
    const confirmed: string[] = []
    initRemoteE2EE({
      storage,
      mode: 'required',
      secureApprovalChannel: true,
      onPairingConfirmed: (p) => confirmed.push(p.mobileFingerprint),
    })
    const payload = startRemotePairing()
    const claim = claimPairing(payload)

    const summary = approveRemotePairing(payload.pairingId, getPairingApprovalNonce(payload.pairingId)!)
    expect(summary.status).toBe('confirmed')
    expect(confirmed).toEqual([claim.deviceFingerprint])
  })

  it('never exposes the nonce through the pairing payload', () => {
    initRemoteE2EE({ storage, mode: 'required', secureApprovalChannel: true })
    const payload = startRemotePairing()
    const nonce = getPairingApprovalNonce(payload.pairingId)

    expect(nonce).toBeTruthy()
    expect(JSON.stringify(payload)).not.toContain(nonce!)
  })

  it('closes the HTTP approve route when the host has a secure channel', async () => {
    initRemoteE2EE({ storage, mode: 'required', secureApprovalChannel: true })
    const payload = startRemotePairing()
    claimPairing(payload)
    expect(requiresSecureApproval()).toBe(true)

    const app = new Hono()
    app.route('/api/e2ee', remoteE2EERoutes())
    const res = await app.request(`/api/e2ee/pair/session/${payload.pairingId}/approve`, { method: 'POST' })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'approval_requires_desktop_ui' })
    expect(storage.getMobilePairingByNonce(payload.pairingId)?.status).toBe('pending')
  })

  it('keeps the HTTP route usable for headless hosts, which have no better channel', async () => {
    initRemoteE2EE({ storage, mode: 'required', secureApprovalChannel: false })
    const payload = startRemotePairing()
    claimPairing(payload)
    expect(requiresSecureApproval()).toBe(false)

    const app = new Hono()
    app.route('/api/e2ee', remoteE2EERoutes())
    const res = await app.request(`/api/e2ee/pair/session/${payload.pairingId}/approve`, { method: 'POST' })

    expect(res.status).toBe(200)
    expect(storage.getMobilePairingByNonce(payload.pairingId)?.status).toBe('confirmed')
  })
})

class TestStorage implements StorageAdapter, MobilePairingStorageAdapter {
  private readonly values = new Map<string, unknown>()
  private readonly pairings: MobilePairingRow[] = []
  private nextId = 1

  get<T = unknown>(key: string): T | undefined {
    return this.values.get(key) as T | undefined
  }
  set<T = unknown>(key: string, value: T): void {
    this.values.set(key, value)
  }
  delete(key: string): void {
    this.values.delete(key)
  }
  getAll<T = unknown>(): T | undefined {
    return Object.fromEntries(this.values) as T
  }
  setAll<T = unknown>(data: T): void {
    this.values.clear()
    if (typeof data === 'object' && data) {
      for (const [key, value] of Object.entries(data)) this.values.set(key, value)
    }
  }
  keys(prefix = ''): string[] {
    return [...this.values.keys()].filter((key) => key.startsWith(prefix))
  }

  insertMobilePairing(input: CreateMobilePairingInput): MobilePairingRow {
    const previous = this.getMobilePairingByDevice(input.desktopId, input.mobileDeviceId)
    if (previous) {
      Object.assign(previous, {
        mobilePublicKey: input.mobilePublicKey,
        mobileFingerprint: input.mobileFingerprint,
        pairingNonce: input.pairingNonce,
        status: input.status,
      })
      return previous
    }
    const row: MobilePairingRow = {
      id: this.nextId++,
      desktopId: input.desktopId,
      mobileDeviceId: input.mobileDeviceId,
      mobilePublicKey: input.mobilePublicKey,
      mobileFingerprint: input.mobileFingerprint,
      mobileLabel: input.mobileLabel ?? null,
      pairingNonce: input.pairingNonce,
      status: input.status,
      createdAt: Date.now(),
      confirmedAt: input.status === 'confirmed' ? Date.now() : null,
      revokedAt: null,
      lastSeenAt: null,
    }
    this.pairings.push(row)
    return row
  }
  getMobilePairingByNonce(nonce: string): MobilePairingRow | null {
    return this.pairings.find((row) => row.pairingNonce === nonce) ?? null
  }
  getMobilePairingByDevice(desktopId: string, deviceId: string): MobilePairingRow | null {
    return this.pairings.find((row) => row.desktopId === desktopId && row.mobileDeviceId === deviceId) ?? null
  }
  listMobilePairings(desktopId: string): MobilePairingRow[] {
    return this.pairings.filter((row) => row.desktopId === desktopId && row.status !== 'revoked')
  }
  confirmMobilePairing(nonce: string, confirmedAt: number): MobilePairingRow | null {
    const row = this.getMobilePairingByNonce(nonce)
    if (!row) return null
    row.status = 'confirmed'
    row.confirmedAt = confirmedAt
    return row
  }
  setMobilePairingStatus(id: number, status: MobilePairingStatus, ts: number): void {
    const row = this.pairings.find((item) => item.id === id)
    if (!row) return
    row.status = status
    if (status === 'revoked') row.revokedAt = ts
    if (status === 'confirmed') row.confirmedAt = ts
  }
  touchMobilePairingLastSeen(desktopId: string, deviceId: string, ts: number): void {
    const row = this.getMobilePairingByDevice(desktopId, deviceId)
    if (row) row.lastSeenAt = ts
  }
}

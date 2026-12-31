import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bytesToBase64,
  decodeEnvelope,
  E2EE_CONTEXT_HEADER,
  E2EE_FRAMING_HEADER,
  E2EE_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_PROOF_HEADER,
  encodeStreamFrame,
  gzippedContentType,
  responseContext,
  responseFrameAad,
  utf8,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import { createDeviceKeypair, deriveRemoteDirectionKeys, fingerprintPublicKey, seal } from '@shared/e2ee/crypto'
import { sealHttp } from './sealed-http'

const apiPath = '/api/chats/1/messages'
const history = JSON.stringify(Array.from({ length: 500 }, (_, id) => ({ id, text: '一样的几个字 the same words' })))

let pairing: StoredRemotePairing
beforeEach(() => {
  const device = createDeviceKeypair()
  const machine = createDeviceKeypair()
  pairing = {
    v: 1,
    nodeId: 'b'.repeat(32),
    desktopId: 'desk',
    deviceId: 'phone-1',
    pairedAt: 1,
    nodePublicKey: bytesToBase64(machine.publicKey),
    nodeFingerprint: fingerprintPublicKey(machine.publicKey),
    devicePrivateKey: bytesToBase64(device.privateKey),
    devicePublicKey: bytesToBase64(device.publicKey),
    keyId: fingerprintPublicKey(device.publicKey),
  }
})
afterEach(() => vi.unstubAllGlobals())

const ask = () => sealHttp(new Request(`https://broker.example${apiPath}`), pairing, apiPath)
const proofOf = (request: Request) => decodeEnvelope(request.headers.get(E2EE_PROOF_HEADER)!)

/** The machine's answer, a frame per piece; `sealedAs` when the header is changed on the way. */
function answer(request: Request, pieces: Uint8Array[], contentType: string, sealedAs = contentType) {
  const context = responseContext({ method: 'GET', apiPath, requestNonce: proofOf(request).nonce })
  const frames = pieces.map((piece, seq) => {
    const final = seq === pieces.length - 1
    const { deviceId, keyId } = pairing
    const aad = responseFrameAad({
      deviceId,
      keyId,
      context,
      status: 200,
      framing: 'ndjson',
      innerContentType: sealedAs,
      seq,
      final,
    })
    const envelope = seal(piece, deriveRemoteDirectionKeys(pairing).response, aad)
    return encodeStreamFrame({ ...envelope, seq, final }, 'ndjson')
  })
  return new Response(frames.join(''), {
    headers: {
      [E2EE_HEADER]: 'v1',
      [E2EE_CONTEXT_HEADER]: context,
      [E2EE_FRAMING_HEADER]: 'ndjson',
      [E2EE_INNER_CONTENT_TYPE_HEADER]: contentType,
    },
  })
}

describe('a compressed answer', () => {
  it('is asked for, and read like any other', async () => {
    const sealed = await ask()
    expect(proofOf(sealed.request).accept).toBe('gzip')
    const zipped = gzipSync(history)
    const pieces = [zipped.subarray(0, 100), zipped.subarray(100), new Uint8Array()]
    const response = sealed.open(answer(sealed.request, pieces, gzippedContentType('application/json')))
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.text()).toBe(history)
  })

  it('is optional: a machine that does not know about it answers as before', async () => {
    const sealed = await ask()
    const response = sealed.open(answer(sealed.request, [utf8(history)], 'application/json'))
    expect(await response.text()).toBe(history)
  })

  it('is not asked for where it could not be read', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    expect(proofOf((await ask()).request).accept).toBeUndefined()
  })

  it('is refused when the way it was compressed was changed on the way', async () => {
    const sealed = await ask()
    const claimed = gzippedContentType('application/json')
    const response = sealed.open(answer(sealed.request, [utf8(history)], claimed, 'application/json'))
    await expect(response.text()).rejects.toThrow()
  })
})

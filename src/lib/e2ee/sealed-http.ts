import {
  E2EE_DEVICE_HEADER,
  E2EE_CONTEXT_HEADER,
  E2EE_FRAMING_HEADER,
  E2EE_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_KEY_HEADER,
  E2EE_PROOF_HEADER,
  E2EE_TIME_HEADER,
  type StoredRemotePairing,
  REMOTE_E2EE_VERSION,
  decodeStreamFrame,
  encodeEnvelope,
  readInnerContentType,
  requestAad,
  responseFrameAad,
  responseContext,
} from '@shared/e2ee/protocol'
import { RecordReader } from '@shared/e2ee/records'
import { deriveRemoteDirectionKeys, open, seal } from '@shared/e2ee/crypto'

/** How long decrypting may hold the page before it lets it draw. */
const DECRYPT_SLICE_MS = 8

/** Seal exactly once per attempt. A LAN identity probe has the same authenticated
 * response and nonce binding as any other read, but never changes the pairing. */
export async function sealHttp(request: Request, pairing: StoredRemotePairing, apiPath: string, base?: string) {
  const keys = deriveRemoteDirectionKeys(pairing)
  const headers = new Headers(request.headers)
  const method = request.method.toUpperCase()
  const innerContentType = headers.get('content-type') ?? ''
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const plaintext = hasBody ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array()
  const time = Date.now()
  const envelope = seal(
    plaintext,
    keys.request,
    requestAad({
      method,
      apiPath,
      deviceId: pairing.deviceId,
      keyId: pairing.keyId,
      innerContentType,
      time,
    }),
  )
  if (typeof DecompressionStream === 'function') envelope.accept = 'gzip'
  const context = responseContext({ method, apiPath, requestNonce: envelope.nonce })
  headers.set(E2EE_HEADER, REMOTE_E2EE_VERSION)
  headers.set(E2EE_DEVICE_HEADER, pairing.deviceId)
  headers.set(E2EE_KEY_HEADER, pairing.keyId)
  headers.set(E2EE_INNER_CONTENT_TYPE_HEADER, innerContentType)
  headers.set(E2EE_TIME_HEADER, String(time))
  headers.delete('content-length')
  if (hasBody) headers.set('content-type', 'application/json')
  else headers.set(E2EE_PROOF_HEADER, encodeEnvelope(envelope))
  // The Broker token is for Broker; the machine's direct listener never needs it.
  if (base) headers.delete('authorization')

  const encryptedRequest = new Request(base ? `${base}${apiPath}` : request.url, {
    method,
    headers,
    body: hasBody ? encodeEnvelope(envelope) : undefined,
    credentials: base ? 'omit' : request.credentials,
    // Ciphertext is bound to this request's nonce, so a cached response can
    // never decrypt. The node says no-store, but nodes before that fix leaked a
    // route's immutable Cache-Control, and webviews still hold those copies.
    cache: 'no-store',
    redirect: base ? 'error' : request.redirect,
    referrer: request.referrer,
    referrerPolicy: request.referrerPolicy,
    integrity: request.integrity,
    keepalive: request.keepalive,
    signal: request.signal,
  })
  return {
    request: encryptedRequest,
    open(response: Response, onLost?: () => void) {
      if (response.headers.get(E2EE_HEADER) !== REMOTE_E2EE_VERSION)
        throw new Error('The machine returned an unencrypted response')
      if (response.headers.get(E2EE_CONTEXT_HEADER) !== context)
        throw new Error('Encrypted response does not belong to this request')
      return decryptResponse(response, keys.response, pairing.deviceId, pairing.keyId, context, onLost)
    },
  }
}

/** `onLost`: the body broke off midway (not cancelled by the reader), which says the direct route is gone. */
function decryptResponse(
  response: Response,
  key: Uint8Array,
  deviceId: string,
  keyId: string,
  context: string,
  onLost?: () => void,
): Response {
  const headers = new Headers(response.headers)
  const framing = headers.get(E2EE_FRAMING_HEADER)
  if (framing !== 'sse' && framing !== 'ndjson') throw new Error('Invalid encrypted response framing')
  const innerContentType = headers.get(E2EE_INNER_CONTENT_TYPE_HEADER) ?? ''
  const { contentType, gzip } = readInnerContentType(innerContentType)
  for (const name of [E2EE_HEADER, E2EE_CONTEXT_HEADER, E2EE_FRAMING_HEADER, E2EE_INNER_CONTENT_TYPE_HEADER])
    headers.delete(name)
  if (contentType) headers.set('content-type', contentType)
  else headers.delete('content-type')
  headers.delete('content-length')
  if (!response.body) return new Response(null, { status: response.status, statusText: response.statusText, headers })

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const records = new RecordReader(framing)
  let sliceStart = performance.now()
  let expectedSeq = 0
  let sawFinal = false
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!sawFinal) {
          const record = records.next()
          if (record !== null) {
            const frame = decodeStreamFrame(record)
            if (frame.seq !== expectedSeq) throw new Error('Encrypted response frame is out of order')
            const plaintext = open(
              frame,
              key,
              responseFrameAad({
                deviceId,
                keyId,
                context,
                status: response.status,
                framing,
                innerContentType,
                seq: frame.seq,
                final: frame.final,
              }),
            )
            expectedSeq += 1
            sawFinal = frame.final
            if (plaintext.length > 0) controller.enqueue(plaintext)
            if (sawFinal) controller.close()
            if (plaintext.length === 0) continue
            // Buffered frames would otherwise all open within one task, however many.
            if (performance.now() - sliceStart > DECRYPT_SLICE_MS) {
              await nextTask()
              sliceStart = performance.now()
            }
            return
          }
          const { value, done } = await reader.read()
          records.push(decoder.decode(value, { stream: !done }))
          if (done) {
            if (!sawFinal) throw new Error('Encrypted response ended before its final frame')
            controller.close()
            return
          }
        }
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) onLost?.()
        controller.error(error)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })

  return new Response(gzip ? body.pipeThrough(gunzip()) : body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// The DOM types say `BufferSource` in; bytes are all that is ever written.
const gunzip = () => new DecompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>

/** A macrotask boundary. Not setTimeout: background pages throttle that to a second. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

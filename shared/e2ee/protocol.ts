import { sha256 } from '@noble/hashes/sha256'
import type { LanInfo } from '../lan'

export const REMOTE_E2EE_VERSION = 'v1' as const

export const E2EE_HEADER = 'X-Operon-E2EE'
export const E2EE_DEVICE_HEADER = 'X-Operon-Device-Id'
export const E2EE_KEY_HEADER = 'X-Operon-Key-Id'
export const E2EE_PROOF_HEADER = 'X-Operon-E2EE-Proof'
export const E2EE_FRAMING_HEADER = 'X-Operon-E2EE-Framing'
export const E2EE_INNER_CONTENT_TYPE_HEADER = 'X-Operon-Inner-Content-Type'
export const E2EE_CONTEXT_HEADER = 'X-Operon-E2EE-Context'
export const REMOTE_TUNNEL_HEADER = 'X-Operon-Remote-Tunnel'
/** The key of this computer's own window (server/src/services/own-window.ts). Never sent to another machine. */
export const WINDOW_KEY_HEADER = 'X-Operon-Window-Key'
export const PAIRING_HEADER = 'X-Operon-Pairing'
export const DELEGATION_SOURCE_HEADER = 'X-Operon-Delegation-Source'
export const DELEGATION_PUBLIC_KEY_HEADER = 'X-Operon-Delegation-Public-Key'
export const DELEGATION_SOURCE_LABEL_HEADER = 'X-Operon-Delegation-Source-Label'
export const DELEGATION_TUNNEL_HEADER = 'X-Operon-Delegation-Tunnel'
/**
 * When the request was sealed (ms since epoch), bound into its AAD. With the
 * envelope nonce it lets the receiver refuse a replayed request: too old, or a
 * nonce it already saw inside the window. Every encrypted request carries one.
 */
export const E2EE_TIME_HEADER = 'X-Operon-E2EE-Time'
/** How far a request's time may be from the receiver's clock, either way. */
export const E2EE_FRESHNESS_MS = 5 * 60_000
/**
 * Most plaintext in one response frame. A frame opens only as a whole, so this bounds
 * how long decrypting one holds up the page, and how much of a response has to arrive
 * before any of it can be used.
 */
export const E2EE_FRAME_BYTES = 64 * 1024

export type RemoteE2EEMode = 'off' | 'required'
export type EncryptedResponseFraming = 'ndjson' | 'sse'

export interface SealedEnvelope {
  v: 1
  nonce: string
  ciphertext: string
  /**
   * On a request: its answer may be gzipped before it is sealed (sealed bytes no
   * longer compress). Not covered by the AAD: a machine that does not know the
   * field ignores it, and changing it on the way only garbles or enlarges the answer.
   */
  accept?: 'gzip'
}

export interface EncryptedStreamFrame extends SealedEnvelope {
  seq: number
  final: boolean
}

export interface EncryptedWebSocketFrame extends SealedEnvelope {
  seq: number
}

export interface RemotePairingQrPayload {
  v: 1
  /** Absent for direct-only pairing. */
  brokerUrl?: string
  lan?: LanInfo
  nodeId: string
  desktopId: string
  desktopName: string
  nodePublicKey: string
  nodeFingerprint: string
  pairingId: string
  pairingSecret: string
  expiresAt: number
  /** Optional Tailscale Serve address. Phones in Auto mode prefer LAN, then Tailscale, then Broker. */
  direct?: string
}

export interface RemotePairingClaim {
  deviceId: string
  deviceName: string
  platform: 'web' | 'ios' | 'android'
  devicePublicKey: string
  deviceFingerprint: string
}

/** A trusted machine relays only public information. The device and target
 * prove possession of their keys to one another using the fresh pairingId. */
export interface DeviceIntroduction {
  lan?: LanInfo
  nodeId: string
  desktopId: string
  desktopName: string
  nodePublicKey: string
  pairingId: string
  direct?: string
}

export interface RemotePairingStatus {
  status: 'waiting' | 'pending' | 'confirmed' | 'rejected' | 'expired'
  desktopId?: string
  nodeId?: string
  nodePublicKey?: string
  nodeFingerprint?: string
}

export interface StoredRemotePairing {
  v: 1
  nodeId: string
  desktopId: string
  nodePublicKey: string
  nodeFingerprint: string
  deviceId: string
  devicePrivateKey: string
  devicePublicKey: string
  keyId: string
  pairedAt: number
  introducedBy?: string
}

export function requestAad(input: {
  method: string
  apiPath: string
  deviceId: string
  keyId: string
  innerContentType: string
  /** `E2EE_TIME_HEADER` */
  time: number
}): Uint8Array {
  return utf8(
    `operon.remote.request.v2\n${input.method.toUpperCase()}\n${input.apiPath}\n${input.deviceId}` +
      `\n${input.keyId}\n${input.innerContentType}\n${input.time}`,
  )
}

export function responseFrameAad(input: {
  deviceId: string
  keyId: string
  context: string
  status: number
  framing: EncryptedResponseFraming
  innerContentType: string
  seq: number
  final: boolean
}): Uint8Array {
  return utf8(
    `operon.remote.response.v1\n${input.deviceId}\n${input.keyId}\n${input.context}` +
      `\n${input.status}\n${input.framing}\n${input.innerContentType}\n${input.seq}\n${input.final ? 1 : 0}`,
  )
}

export function responseContext(input: { method: string; apiPath: string; requestNonce: string }): string {
  return bytesToBase64(
    sha256(
      utf8(`operon.remote.response-context.v1\n${input.method.toUpperCase()}\n${input.apiPath}\n${input.requestNonce}`),
    ),
  )
}

export function pairingAad(pairingId: string, purpose: 'claim' | 'status-proof' | 'status-response'): Uint8Array {
  return utf8(`operon.remote.pairing.v1\n${pairingId}\n${purpose}`)
}

export function webSocketFrameAad(input: {
  direction: 'client-to-server' | 'server-to-client'
  deviceId: string
  keyId: string
  seq: number
  /**
   * `webSocketSession` of this connection. Frames of one connection then do
   * not open on another, so a recorded connection cannot be replayed.
   */
  session: string
}): Uint8Array {
  return utf8(
    `operon.remote.websocket.v2\n${input.direction}\n${input.deviceId}\n${input.keyId}\n${input.session}\n${input.seq}`,
  )
}

/** Query parameters an encrypted WebSocket opens with: when, and a nonce for this connection. */
export const WEBSOCKET_TIME_PARAM = 'ts'
export const WEBSOCKET_NONCE_PARAM = 'cn'

export function webSocketSession(time: number, nonce: string): string {
  return `${time}.${nonce}`
}

export function apiPathFromBrokerUrl(url: string): string {
  const parsed = new URL(url)
  const marker = '/api'
  const index = parsed.pathname.indexOf(marker)
  if (index < 0) throw new Error('Remote request does not contain an API path')
  return `${parsed.pathname.slice(index)}${parsed.search}`
}

export function encodeEnvelope(envelope: SealedEnvelope): string {
  return JSON.stringify(envelope)
}

export function decodeEnvelope(value: string): SealedEnvelope {
  const parsed = JSON.parse(value) as Partial<SealedEnvelope>
  if (parsed.v !== 1 || typeof parsed.nonce !== 'string' || typeof parsed.ciphertext !== 'string') {
    throw new Error('Invalid encrypted envelope')
  }
  return {
    v: 1,
    nonce: parsed.nonce,
    ciphertext: parsed.ciphertext,
    ...(parsed.accept === 'gzip' && { accept: 'gzip' as const }),
  }
}

const GZIP_SUFFIX = ';operon-encoding=gzip'

/**
 * The inner content type of a body gzipped before it was sealed. Said there
 * because every frame's AAD covers it.
 */
export function gzippedContentType(contentType: string): string {
  return contentType + GZIP_SUFFIX
}

/** `gzippedContentType` inverse. */
export function readInnerContentType(value: string): { contentType: string; gzip: boolean } {
  const gzip = value.endsWith(GZIP_SUFFIX)
  return { contentType: gzip ? value.slice(0, -GZIP_SUFFIX.length) : value, gzip }
}

export function encodeStreamFrame(frame: EncryptedStreamFrame, framing: EncryptedResponseFraming): string {
  const json = JSON.stringify(frame)
  return framing === 'sse' ? `event: operon-e2ee\ndata: ${json}\n\n` : `${json}\n`
}

export function decodeStreamFrame(value: string): EncryptedStreamFrame {
  const parsed = JSON.parse(value) as Partial<EncryptedStreamFrame>
  if (
    parsed.v !== 1 ||
    typeof parsed.seq !== 'number' ||
    !Number.isSafeInteger(parsed.seq) ||
    parsed.seq < 0 ||
    typeof parsed.final !== 'boolean' ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  ) {
    throw new Error('Invalid encrypted stream frame')
  }
  return {
    v: 1,
    seq: parsed.seq,
    final: parsed.final,
    nonce: parsed.nonce,
    ciphertext: parsed.ciphertext,
  }
}

export function decodeWebSocketFrame(value: string): EncryptedWebSocketFrame {
  const parsed = JSON.parse(value) as Partial<EncryptedWebSocketFrame>
  if (
    parsed.v !== 1 ||
    typeof parsed.seq !== 'number' ||
    !Number.isSafeInteger(parsed.seq) ||
    parsed.seq < 0 ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  )
    throw new Error('Invalid encrypted WebSocket frame')
  return { v: 1, seq: parsed.seq, nonce: parsed.nonce, ciphertext: parsed.ciphertext }
}

export function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_CODES = utf8(BASE64_ALPHABET)
const BASE64_PAD = 0x3d
const BASE64_INVALID = 0xff
const BASE64_VALUES = new Uint8Array(128).fill(BASE64_INVALID)
BASE64_CODES.forEach((code, value) => {
  BASE64_VALUES[code] = value
})

export function bytesToBase64(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4)
  let o = 0
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i
    const block = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out[o++] = BASE64_CODES[block >>> 18] ?? 0
    out[o++] = BASE64_CODES[(block >>> 12) & 63] ?? 0
    out[o++] = left > 1 ? (BASE64_CODES[(block >>> 6) & 63] ?? 0) : BASE64_PAD
    out[o++] = left > 2 ? (BASE64_CODES[block & 63] ?? 0) : BASE64_PAD
  }
  return new TextDecoder().decode(out)
}

export function base64ToBytes(value: string): Uint8Array {
  let end = value.length
  while (end > 0 && value.charCodeAt(end - 1) === BASE64_PAD) end -= 1
  const out = new Uint8Array(Math.floor((end * 3) / 4))
  let o = 0
  let bits = 0
  let buffer = 0
  for (let i = 0; i < end; i++) {
    const digit = BASE64_VALUES[value.charCodeAt(i)] ?? BASE64_INVALID
    if (digit === BASE64_INVALID) {
      const clean = value.replace(/\s+/g, '')
      if (clean.length === value.length) throw new Error('Invalid base64')
      return base64ToBytes(clean)
    }
    buffer = ((buffer << 6) | digit) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (buffer >>> bits) & 0xff
    }
  }
  return out
}

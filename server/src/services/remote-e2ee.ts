import crypto from 'node:crypto'
import { pipeline, Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { constants, createGzip } from 'node:zlib'
import { xchacha20poly1305 } from '@noble/ciphers/chacha'
import { x25519 } from '@noble/curves/ed25519'
import { hkdf } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha256'
import type { MiddlewareHandler } from 'hono'
import type { MobilePairingStorageAdapter } from '../storage/interface.js'
import type { MobilePairingRow, MobilePairingSummary } from '../types/mobile.js'
import { BROKER_URL } from '../gateway/saas/broker.js'
import { getSaasConfig } from '../gateway/saas/config.js'
import {
  DELEGATION_NODE_ID,
  DEVICE_INTRODUCTION_PATH,
  MACHINE_PAIR_CLAIM_PATH,
  nodeDelegationRoute,
} from '@shared/delegations'
import { deriveDelegationKeys, deviceIntroductionKey } from '@shared/e2ee/crypto'
import { trustedDelegationTunnel } from './delegation-tunnel.js'
import { touchPeer, trustedPeerKey } from './machine-peers.js'
import { selfNodeId } from './local-identity.js'
import { parseE2EETime, remoteReplayGuard } from './replay-guard.js'
import {
  DELEGATION_SOURCE_HEADER,
  DELEGATION_TUNNEL_HEADER,
  E2EE_DEVICE_HEADER,
  E2EE_CONTEXT_HEADER,
  E2EE_FRAME_BYTES,
  E2EE_FRAMING_HEADER,
  E2EE_HEADER,
  E2EE_INNER_CONTENT_TYPE_HEADER,
  E2EE_KEY_HEADER,
  E2EE_PROOF_HEADER,
  E2EE_TIME_HEADER,
  PAIRING_HEADER,
  REMOTE_E2EE_VERSION,
  REMOTE_TUNNEL_HEADER,
  base64ToBytes,
  bytesToBase64,
  decodeEnvelope,
  encodeStreamFrame,
  gzippedContentType,
  pairingAad,
  requestAad,
  responseFrameAad,
  responseContext,
  utf8,
  type EncryptedResponseFraming,
  type DeviceIntroduction,
  type RemoteE2EEMode,
  type RemotePairingClaim,
  type RemotePairingQrPayload,
  type RemotePairingStatus,
  type SealedEnvelope,
} from '@shared/e2ee/protocol'
import {
  fingerprintPublicKey,
  getDesktopIdentity,
  getDesktopPrivateKey,
  getDelegationKeypair,
} from './mobile/identity.js'

const PAIRING_TTL_MS = 5 * 60 * 1000
const REQUEST_INFO = utf8('operon.remote.request-key.v1')
const RESPONSE_INFO = utf8('operon.remote.response-key.v1')
const PAIRING_INFO = utf8('operon.remote.pairing-key.v1')

interface DirectionKeys {
  request: Uint8Array
  response: Uint8Array
}

interface PendingRemotePairing {
  pairingId: string
  secret: Uint8Array
  nodeId: string
  createdAt: number
  expiresAt: number
  deviceId?: string
  /**
   * Second factor for approval, held only in this process's memory and never
   * returned over HTTP when a secure channel exists.
   *
   * Approving a device is the one local call that does not merely read what the
   * caller could already read off disk: it mints a *persistent, internet-reachable*
   * credential for this machine, and it survives the process that asked for it.
   * The api-token gate deliberately does not defend against a same-user process
   * (see api-token.ts) — which is fine for reads, but would let any such process
   * silently back-door the machine. The nonce closes that: it is handed only to
   * the desktop UI over Electron IPC, which a same-user HTTP caller cannot reach.
   */
  approvalNonce: string
}

interface RemoteE2EEState {
  storage: MobilePairingStorageAdapter
  mode: RemoteE2EEMode
  /**
   * True when the host can approve over a channel a same-user HTTP caller cannot
   * reach (Electron IPC). The HTTP approve route refuses outright in that case;
   * headless deployments have no such channel and keep the HTTP path as their
   * only way to pair — a documented downgrade, not an oversight.
   */
  secureApprovalChannel?: boolean
  /** Fired after a device becomes usable, so the host can tell the user. */
  onPairingConfirmed?: (pairing: MobilePairingSummary) => void
}

let state: RemoteE2EEState | null = null
const pendingPairings = new Map<string, PendingRemotePairing>()
// Only the authenticated *request* carries this identity. Local HTTP, forwarded
// headers and pairing-code requests cannot stand in for a paired phone.
const approvedDevices = new WeakMap<Request, Pick<MobilePairingRow, 'mobileDeviceId' | 'mobileLabel'>>()
const introducingPeers = new WeakMap<Request, string>()
const introductions = new Map<
  string,
  {
    expiresAt: number
    source: string
    fingerprint: string
    deviceId: string
    label: string
    publicKey: Uint8Array
    accepting: () => boolean
  }
>()

export function approvedDevice(request: Request) {
  return approvedDevices.get(request)
}

/** An introduction can only create a missing pairing, never replace a
 * pending approval, rotate an existing key or erase a revocation. */
export function offerDeviceIntroduction(
  request: Request,
  deviceId: string,
  label: string,
  publicKey: Uint8Array,
  accepting: () => boolean,
): DeviceIntroduction | null {
  const source = introducingPeers.get(request)
  const peer = source && trustedPeerKey(source)
  if (!source || !peer || !accepting() || publicKey.length !== 32) return null
  const identity = getDesktopIdentity()
  const row = requireState().storage.getMobilePairingByDevice(identity.desktopId, deviceId)
  if (row && (row.status !== 'confirmed' || row.mobileFingerprint !== fingerprintPublicKey(publicKey))) return null

  const now = Date.now()
  for (const [id, offer] of introductions) {
    if (offer.expiresAt <= now || (offer.deviceId === deviceId && offer.source === source)) introductions.delete(id)
  }
  if (introductions.size >= 200) return null
  const pairingId = 'intro:' + crypto.randomUUID()
  introductions.set(pairingId, {
    source,
    fingerprint: peer.fingerprint,
    deviceId,
    label,
    publicKey,
    accepting,
    expiresAt: now + 60_000,
  })
  return {
    nodeId: selfNodeId(),
    desktopId: identity.desktopId,
    desktopName: identity.desktopName,
    nodePublicKey: bytesToBase64(identity.publicKey),
    pairingId,
  }
}

/** Called directly by the device, never through the introducing machine. */
export function confirmDeviceIntroduction(pairingId: string, envelope: SealedEnvelope): SealedEnvelope | null {
  const offer = introductions.get(pairingId)
  if (
    !offer ||
    offer.expiresAt <= Date.now() ||
    !offer.accepting() ||
    trustedPeerKey(offer.source)?.fingerprint !== offer.fingerprint
  )
    return null
  const { publicKey, deviceId } = offer
  const desktop = getDesktopIdentity()
  const key = deviceIntroductionKey(getDesktopPrivateKey(), publicKey, pairingId, selfNodeId(), deviceId)
  const proof = openRemoteEnvelope(envelope, key, pairingAad(pairingId, 'claim'))
  if (proof.length !== 0) return null
  introductions.delete(pairingId)
  const { storage, onPairingConfirmed } = requireState()
  const existing = storage.getMobilePairingByDevice(desktop.desktopId, deviceId)
  const mobileFingerprint = fingerprintPublicKey(publicKey)
  if (existing) {
    if (existing.status !== 'confirmed' || existing.mobileFingerprint !== mobileFingerprint) return null
  } else {
    const row = storage.insertMobilePairing({
      desktopId: desktop.desktopId,
      mobileDeviceId: deviceId,
      mobilePublicKey: publicKey,
      mobileFingerprint,
      mobileLabel: offer.label,
      pairingNonce: pairingId,
      status: 'confirmed',
    })
    try {
      onPairingConfirmed?.(toSummary(row))
    } catch (error) {
      console.error('[E2EE] pairing-confirmed listener failed:', error)
    }
  }
  return sealRemoteEnvelope(utf8(desktop.desktopId), key, pairingAad(pairingId, 'status-response'))
}

export function initRemoteE2EE(input: RemoteE2EEState): void {
  state = input
}

export function getRemoteE2EEMode(): RemoteE2EEMode {
  return state?.mode ?? 'required'
}

function requireState(): RemoteE2EEState {
  if (!state) throw new Error('remote E2EE is not initialized')
  return state
}

function gcPendingPairings(): void {
  const now = Date.now()
  for (const [pairingId, session] of pendingPairings) {
    if (session.expiresAt <= now) pendingPairings.delete(pairingId)
  }
}

/**
 * A pairing code for a phone or browser. `broker`: whether the device may
 * pair, and later connect, through Broker. The route also adds any available
 * Local Network and Tailscale addresses for account-free pairing.
 */
export function startRemotePairing(options: { broker?: boolean } = {}): RemotePairingQrPayload {
  gcPendingPairings()
  const broker = options.broker ?? !!getSaasConfig().nodeToken
  const nodeId = selfNodeId()
  const identity = getDesktopIdentity()
  const pairingId = crypto.randomUUID()
  const secret = crypto.randomBytes(32)
  const createdAt = Date.now()
  const expiresAt = createdAt + PAIRING_TTL_MS
  pendingPairings.set(pairingId, {
    pairingId,
    secret,
    nodeId,
    createdAt,
    expiresAt,
    approvalNonce: crypto.randomBytes(32).toString('hex'),
  })
  return {
    v: 1,
    ...(broker ? { brokerUrl: BROKER_URL } : {}),
    nodeId,
    desktopId: identity.desktopId,
    desktopName: identity.desktopName,
    nodePublicKey: bytesToBase64(identity.publicKey),
    nodeFingerprint: identity.fingerprint,
    pairingId,
    pairingSecret: bytesToBase64(secret),
    expiresAt,
  }
}

export function claimRemotePairing(input: { pairingId: string; envelope: SealedEnvelope }): RemotePairingStatus {
  gcPendingPairings()
  const session = pendingPairings.get(input.pairingId)
  if (!session) return { status: 'expired' }
  const key = derivePairingKey(session.secret, session.pairingId)
  const plaintext = openRemoteEnvelope(input.envelope, key, pairingAad(session.pairingId, 'claim'))
  const claim = JSON.parse(new TextDecoder().decode(plaintext)) as Partial<RemotePairingClaim>
  if (
    typeof claim.deviceId !== 'string' ||
    typeof claim.deviceName !== 'string' ||
    (claim.platform !== 'web' && claim.platform !== 'ios' && claim.platform !== 'android') ||
    typeof claim.devicePublicKey !== 'string' ||
    typeof claim.deviceFingerprint !== 'string'
  ) {
    throw new Error('Invalid pairing claim')
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claim.deviceId)) {
    throw new Error('Invalid pairing device identity')
  }
  const deviceName = claim.deviceName.trim().slice(0, 120)
  if (!deviceName) throw new Error('Pairing device name is required')
  const publicKey = base64ToBytes(claim.devicePublicKey)
  if (publicKey.length !== 32 || fingerprintPublicKey(publicKey) !== claim.deviceFingerprint) {
    throw new Error('Pairing device fingerprint does not match its public key')
  }
  if (session.deviceId && session.deviceId !== claim.deviceId) {
    throw new Error('Pairing request was already claimed')
  }
  const { storage } = requireState()
  const desktop = getDesktopIdentity()
  storage.insertMobilePairing({
    desktopId: desktop.desktopId,
    mobileDeviceId: claim.deviceId,
    mobilePublicKey: publicKey,
    mobileFingerprint: claim.deviceFingerprint,
    mobileLabel: `${deviceName} (${claim.platform})`,
    pairingNonce: session.pairingId,
    status: 'pending',
  })
  session.deviceId = claim.deviceId
  return { status: 'pending' }
}

export function getRemotePairingStatus(input: { pairingId: string; proof: SealedEnvelope }): SealedEnvelope {
  gcPendingPairings()
  const session = pendingPairings.get(input.pairingId)
  if (!session) throw new Error('Pairing session expired')
  const key = derivePairingKey(session.secret, session.pairingId)
  openRemoteEnvelope(input.proof, key, pairingAad(session.pairingId, 'status-proof'))

  let status: RemotePairingStatus = { status: 'waiting' }
  if (session.deviceId) {
    const desktop = getDesktopIdentity()
    const row = requireState().storage.getMobilePairingByDevice(desktop.desktopId, session.deviceId)
    if (row?.status === 'confirmed') {
      status = {
        status: 'confirmed',
        desktopId: desktop.desktopId,
        nodeId: session.nodeId,
        nodePublicKey: bytesToBase64(desktop.publicKey),
        nodeFingerprint: desktop.fingerprint,
      }
    } else if (row?.status === 'revoked') {
      status = { status: 'rejected' }
    } else if (row) {
      status = { status: 'pending' }
    }
  }
  return sealRemoteEnvelope(utf8(JSON.stringify(status)), key, pairingAad(session.pairingId, 'status-response'))
}

export function inspectRemotePairing(pairingId: string): {
  status: RemotePairingStatus['status']
  expiresAt?: number
  pairing?: MobilePairingSummary
} {
  gcPendingPairings()
  const session = pendingPairings.get(pairingId)
  if (!session) return { status: 'expired' }
  if (!session.deviceId) return { status: 'waiting', expiresAt: session.expiresAt }
  const desktopId = getDesktopIdentity().desktopId
  const row = requireState().storage.getMobilePairingByDevice(desktopId, session.deviceId)
  if (!row) return { status: 'waiting', expiresAt: session.expiresAt }
  return {
    status: row.status === 'revoked' ? 'rejected' : row.status,
    expiresAt: session.expiresAt,
    pairing: toSummary(row),
  }
}

/**
 * The approval nonce for a pending pairing, for the host's secure channel only.
 * Never route this to an HTTP response while `secureApprovalChannel` is set —
 * that would hand the second factor to exactly the caller it exists to stop.
 */
export function getPairingApprovalNonce(pairingId: string): string | null {
  gcPendingPairings()
  return pendingPairings.get(pairingId)?.approvalNonce ?? null
}

/** Whether approval must come over the host's secure channel instead of HTTP. */
export function requiresSecureApproval(): boolean {
  return state?.secureApprovalChannel === true
}

/** Constant-time compare over digests so length differences leak nothing. */
function nonceMatches(presented: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(presented).digest()
  const b = crypto.createHash('sha256').update(expected).digest()
  return crypto.timingSafeEqual(a, b)
}

export function approveRemotePairing(pairingId: string, approvalNonce: string): MobilePairingSummary {
  const session = pendingPairings.get(pairingId)
  if (!session || session.expiresAt <= Date.now() || !session.deviceId) {
    throw new Error('Pairing request is missing or expired')
  }
  if (!approvalNonce || !nonceMatches(approvalNonce, session.approvalNonce)) {
    throw new Error("Pairing approval must come from this machine's operon window")
  }
  const row = requireState().storage.confirmMobilePairing(pairingId, Date.now())
  if (!row) throw new Error('Pairing request is no longer available')
  const summary = toSummary(row)
  // Silent approval is what makes a stolen approval dangerous: the only way to
  // notice used to be opening Settings and counting devices. Tell the user.
  try {
    state?.onPairingConfirmed?.(summary)
  } catch (err) {
    console.error('[E2EE] pairing-confirmed listener failed:', err)
  }
  return summary
}

export function rejectRemotePairing(pairingId: string): void {
  const session = pendingPairings.get(pairingId)
  if (!session?.deviceId) {
    pendingPairings.delete(pairingId)
    return
  }
  const desktopId = getDesktopIdentity().desktopId
  const row = requireState().storage.getMobilePairingByDevice(desktopId, session.deviceId)
  if (row) requireState().storage.setMobilePairingStatus(row.id, 'revoked', Date.now())
}

export function listRemoteDevices(): MobilePairingSummary[] {
  const desktopId = getDesktopIdentity().desktopId
  return requireState().storage.listMobilePairings(desktopId).map(toSummary)
}

export function revokeRemoteDevice(id: number): void {
  requireState().storage.setMobilePairingStatus(id, 'revoked', Date.now())
}

/** Broker-verified webhook deliveries (gateway/surfaces/route.ts) — not E2EE'd. */
export const WEBHOOK_EVENTS_PREFIX = '/api/integrations/events/'

export interface RemoteE2EEMiddlewareOptions {
  /**
   * Whether this machine serves the account's other machines ("Access from
   * your other machines" in Remote settings). Off: every request from another machine
   * is refused, whatever its path.
   */
  acceptsMachines?: () => boolean
  /**
   * Paths another machine may call even then — answers to what this machine
   * asked of it; the route itself checks it did ask.
   */
  alwaysFromMachines?: (path: string) => boolean
}

export function createRemoteE2EEMiddleware(options: RemoteE2EEMiddlewareOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.header(REMOTE_TUNNEL_HEADER) !== '1') {
      await next()
      return
    }
    const source = c.req.header(DELEGATION_SOURCE_HEADER)
    if (
      source &&
      (!DELEGATION_NODE_ID.test(source) ||
        !trustedDelegationTunnel(c.req.header(DELEGATION_TUNNEL_HEADER)) ||
        !nodeDelegationRoute(c.req.method, c.req.path))
    ) {
      return c.json({ error: 'delegation_scope_denied' }, 403)
    }
    // A pairing claim comes from a machine that shares no key with this one yet;
    // its body is sealed under the pairing code, which the route checks.
    if (source && c.req.method === 'POST' && c.req.path === MACHINE_PAIR_CLAIM_PATH) {
      await next()
      return
    }
    if (source && !options.acceptsMachines?.() && !options.alwaysFromMachines?.(c.req.path)) {
      return c.json(
        { error: 'delegations_disabled', message: 'This machine is not accepting requests from other machines' },
        403,
      )
    }
    // WebSocket messages have their own ordered frame wrapper. The HTTP
    // handshake cannot carry a browser-defined header, so the terminal route
    // validates query-bound device identity before upgrading the connection.
    if (c.req.path === '/api/terminal/ws') {
      await next()
      return
    }
    const isPairingRequest =
      c.req.path.startsWith('/api/e2ee/pair/') && c.req.header(PAIRING_HEADER) === REMOTE_E2EE_VERSION
    if (isPairingRequest) {
      await next()
      return
    }
    // Webhook events the broker verified (Linear / GitHub) ride the same
    // tunnel but come from the broker itself, not from a paired device, so
    // there is no device key to open them with. The surfaces route does its
    // own gate (origin marker + tunnel marker; the broker strips the origin
    // marker off client traffic), so E2EE is skipped for just that prefix.
    if (c.req.path.startsWith(WEBHOOK_EVENTS_PREFIX)) {
      await next()
      return
    }
    if (c.req.header(E2EE_HEADER) !== REMOTE_E2EE_VERSION) {
      if (!source && getRemoteE2EEMode() === 'off') {
        await next()
        return
      }
      c.res = c.json({ error: 'e2ee_required', message: 'Secure pairing is required' }, 426)
      return
    }

    const deviceId = c.req.header(E2EE_DEVICE_HEADER)
    const keyId = c.req.header(E2EE_KEY_HEADER)
    if (!deviceId || !keyId) {
      c.res = c.json({ error: 'e2ee_invalid', message: 'Missing E2EE device identity' }, 400)
      return
    }
    const time = parseE2EETime(c.req.header(E2EE_TIME_HEADER))
    if (time === undefined) {
      return c.json({ error: 'e2ee_time_required', message: 'Update Operon on the device that sent this request' }, 400)
    }
    let keys: DirectionKeys
    let desktopId: string | undefined
    let device: MobilePairingRow | undefined
    if (source) {
      const delegation = delegationKeysFor(source, deviceId, keyId)
      if (!delegation) {
        return c.json(
          {
            error: 'machine_not_paired',
            message: 'This machine is not paired with the one that sent the request. Pair them in Settings → Remote.',
          },
          403,
        )
      }
      keys = delegation
    } else {
      desktopId = getDesktopIdentity().desktopId
      const row = requireState().storage.getMobilePairingByDevice(desktopId, deviceId)
      if (!row || row.status !== 'confirmed') {
        return c.json({ error: 'e2ee_device_untrusted', message: 'This device is not paired' }, 403)
      }
      if (keyId !== row.mobileFingerprint) {
        return c.json({ error: 'e2ee_key_invalid', message: 'Encrypted key identity does not match' }, 403)
      }
      keys = deriveDirectionKeys(row)
      if (!row.pairingNonce.startsWith('intro:')) device = row
    }
    let responseBinding = ''
    let gzip = false
    try {
      const apiPath = `${c.req.path}${new URL(c.req.url).search}`
      const raw = c.req.raw
      const innerContentType = raw.headers.get(E2EE_INNER_CONTENT_TYPE_HEADER) ?? ''
      const aad = requestAad({ method: c.req.method, apiPath, deviceId, keyId, innerContentType, time })
      const hasBody = c.req.method !== 'GET' && c.req.method !== 'HEAD'
      const encoded = hasBody ? await raw.text() : c.req.header(E2EE_PROOF_HEADER)
      if (!encoded) throw new Error('Missing encrypted request payload')
      const envelope = decodeEnvelope(encoded)
      const plaintext = openRemoteEnvelope(envelope, keys.request, aad)
      gzip = envelope.accept === 'gzip'
      // Only now, so nothing unauthenticated is remembered.
      const verdict = remoteReplayGuard.check(`${deviceId}:${envelope.nonce}`, time)
      if (verdict !== 'fresh') {
        // Not 401: that would send the client off to refresh a sign-in that is fine.
        c.res = c.json(
          verdict === 'stale'
            ? {
                error: 'e2ee_stale',
                message: 'The request is too old, or the two clocks differ by more than 5 minutes',
              }
            : { error: 'e2ee_replayed', message: 'This request was already received' },
          409,
        )
        return
      }
      const headers = new Headers(raw.headers)
      for (const name of [
        E2EE_HEADER,
        E2EE_DEVICE_HEADER,
        E2EE_KEY_HEADER,
        E2EE_PROOF_HEADER,
        E2EE_INNER_CONTENT_TYPE_HEADER,
        E2EE_TIME_HEADER,
      ]) {
        headers.delete(name)
      }
      // Kept where a route must tell remote callers apart: machine-to-machine calls,
      // pairing, and the relay to other machines (which only this machine's own UI may use).
      if (
        !c.req.path.startsWith('/api/delegations') &&
        !c.req.path.startsWith('/api/e2ee/') &&
        !c.req.path.startsWith('/api/remote/')
      )
        headers.delete(REMOTE_TUNNEL_HEADER)
      if (innerContentType) headers.set('content-type', innerContentType)
      else headers.delete('content-type')
      headers.delete('content-length')
      const body = hasBody ? toArrayBuffer(plaintext) : undefined
      c.req.raw = new Request(raw.url, {
        method: raw.method,
        headers,
        body,
        signal: raw.signal,
      })
      c.req.bodyCache = {}
      if (device && c.req.path === '/api/e2ee/introductions') approvedDevices.set(c.req.raw, device)
      if (source && c.req.path === DEVICE_INTRODUCTION_PATH) introducingPeers.set(c.req.raw, source)
      responseBinding = responseContext({
        method: c.req.method,
        apiPath,
        requestNonce: envelope.nonce,
      })
    } catch (error) {
      c.res = c.json(
        {
          error: 'e2ee_invalid',
          message: error instanceof Error ? error.message : 'Encrypted request failed',
        },
        400,
      )
      return
    }

    try {
      await next()
    } catch (error) {
      console.error('Server error:', error)
      c.res = c.json(
        {
          error: error instanceof Error ? error.message : 'Internal server error',
        },
        500,
      )
    }
    if (desktopId) requireState().storage.touchMobilePairingLastSeen(desktopId, deviceId, Date.now())
    else if (source) touchPeer(source)
    const encrypted = encryptResponse(c.res, keys.response, {
      deviceId,
      keyId,
      context: responseBinding,
      gzip,
    })
    // Hono's `res` setter copies every header of the response it replaces onto
    // the new one. That put back what encryptResponse removed: a route's own
    // Content-Length (the attachment route sets one) cut the longer ciphertext
    // short, and its immutable Cache-Control let the webview replay a response
    // bound to an earlier request's nonce. Clearing first skips the merge.
    c.res = undefined
    c.res = encrypted
  }
}

/**
 * Keys for another machine of the account, from the key pinned when the two
 * paired — never from the key Broker stamps on the request, which a dishonest
 * Broker could swap for its own. Broker's stamp of which machine sent the
 * request only picks the pinned key: a request it misattributes does not open.
 * Null when this machine is not paired with `source`, or the request claims
 * another identity.
 */
export function delegationKeysFor(source: string, deviceId: string, keyId: string): DirectionKeys | null {
  const target = selfNodeId()
  const peer = trustedPeerKey(source)
  if (!target || !peer || deviceId !== source || peer.fingerprint !== keyId) return null
  return deriveDelegationKeys(getDelegationKeypair().privateKey, peer.publicKey, source, target)
}

export function getConfirmedRemoteDeviceKeys(deviceId: string, keyId?: string): DirectionKeys | null {
  const desktopId = getDesktopIdentity().desktopId
  const row = requireState().storage.getMobilePairingByDevice(desktopId, deviceId)
  if (!row || row.status !== 'confirmed' || (keyId && keyId !== row.mobileFingerprint)) return null
  return deriveDirectionKeys(row)
}

/** Content that gzip makes much smaller. Not event streams: each event has to go out at once, and most are tiny. */
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript|xml)\b|image\/svg)/i

/** Each piece is flushed as it comes, so a body that is produced slowly still arrives as it is produced. */
function gzipBody(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const gzip = createGzip({ flush: constants.Z_SYNC_FLUSH, chunkSize: E2EE_FRAME_BYTES })
  // Ends either side with the other; the reader is told through `gzip`.
  pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), gzip, () => {})
  return Readable.toWeb(gzip) as ReadableStream<Uint8Array>
}

function encryptResponse(
  response: Response,
  key: Uint8Array,
  { gzip: accepted, ...identity }: { deviceId: string; keyId: string; context: string; gzip: boolean },
): Response {
  const headers = new Headers(response.headers)
  const contentType = headers.get('content-type') ?? ''
  const framing: EncryptedResponseFraming = contentType.toLowerCase().includes('text/event-stream') ? 'sse' : 'ndjson'
  const gzip = accepted && response.body !== null && COMPRESSIBLE.test(contentType) && !headers.has('content-encoding')
  const innerContentType = gzip ? gzippedContentType(contentType) : contentType
  headers.set(E2EE_HEADER, REMOTE_E2EE_VERSION)
  headers.set(E2EE_CONTEXT_HEADER, identity.context)
  headers.set(E2EE_FRAMING_HEADER, framing)
  headers.set(E2EE_INNER_CONTENT_TYPE_HEADER, innerContentType)
  headers.set('content-type', framing === 'sse' ? 'text/event-stream' : 'application/x-ndjson')
  // Ciphertext is bound to this request's random nonce. Letting a browser cache
  // and replay it for a later request would correctly fail authentication but
  // look like a broken attachment, so only decrypted application caches may
  // retain content.
  headers.set('cache-control', 'no-store')
  headers.delete('etag')
  headers.delete('last-modified')
  headers.delete('content-length')

  if (!response.body || response.status === 204 || response.status === 304) {
    return new Response(null, { status: response.status, statusText: response.statusText, headers })
  }
  const source = (gzip ? gzipBody(response.body) : response.body).getReader()
  let seq = 0
  let pending: Uint8Array = new Uint8Array()
  const encrypted = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        let final = false
        while (pending.length === 0 && !final) {
          const { value, done } = await source.read()
          if (done) final = true
          else pending = value
        }
        const plaintext = pending.subarray(0, E2EE_FRAME_BYTES)
        pending = pending.subarray(plaintext.length)
        const aad = responseFrameAad({
          ...identity,
          status: response.status,
          framing,
          innerContentType,
          seq,
          final,
        })
        const frame = { ...sealRemoteEnvelope(plaintext, key, aad), seq, final }
        controller.enqueue(utf8(encodeStreamFrame(frame, framing)))
        seq += 1
        if (final) controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
    cancel(reason) {
      return source.cancel(reason)
    },
  })
  return new Response(encrypted, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function deriveDirectionKeys(row: MobilePairingRow): DirectionKeys {
  const shared = x25519.getSharedSecret(getDesktopPrivateKey(), row.mobilePublicKey)
  const salt = sha256(utf8(`${row.desktopId}:${row.mobileDeviceId}`))
  return {
    request: hkdf(sha256, shared, salt, REQUEST_INFO, 32),
    response: hkdf(sha256, shared, salt, RESPONSE_INFO, 32),
  }
}

function derivePairingKey(secret: Uint8Array, pairingId: string): Uint8Array {
  return hkdf(sha256, secret, sha256(utf8(pairingId)), PAIRING_INFO, 32)
}

export function sealRemoteEnvelope(plaintext: Uint8Array, key: Uint8Array, aad: Uint8Array): SealedEnvelope {
  const nonce = crypto.randomBytes(24)
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext)
  return {
    v: 1,
    nonce: bytesToBase64(nonce),
    ciphertext: bytesToBase64(ciphertext),
  }
}

export function openRemoteEnvelope(envelope: SealedEnvelope, key: Uint8Array, aad: Uint8Array): Uint8Array {
  return xchacha20poly1305(key, base64ToBytes(envelope.nonce), aad).decrypt(base64ToBytes(envelope.ciphertext))
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function toSummary(row: MobilePairingRow): MobilePairingSummary {
  return {
    id: row.id,
    desktopId: row.desktopId,
    mobileDeviceId: row.mobileDeviceId,
    mobileFingerprint: row.mobileFingerprint,
    mobileLabel: row.mobileLabel,
    status: row.status,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt,
    lastSeenAt: row.lastSeenAt,
  }
}

export const remoteE2EETestUtils = {
  derivePairingKey,
}

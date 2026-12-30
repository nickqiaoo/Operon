import { DELEGATION_NODE_ID, isPhoneDirectAddress, type DelegationMachine } from '@shared/delegations'
import { createDeviceKeypair, deviceIntroductionKey, fingerprintPublicKey, open, seal } from '@shared/e2ee/crypto'
import {
  PAIRING_HEADER,
  REMOTE_E2EE_VERSION,
  base64ToBytes,
  bytesToBase64,
  decodeEnvelope,
  pairingAad,
  type DeviceIntroduction,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import { remoteTransport, requestVia } from '../api-client'
import { getRouteMode, isAccountless, rememberLocalMachine, saveDirectAddress } from '../remote-route'
import { getRemotePairing, removeRemotePairing, saveRemotePairing } from './device-store'
import { lanOrigin } from '@shared/lan'
import { pairingLan, saveLanInfo } from '../lan-route'
import { lanFetch } from '../lan-transport'

// The QR-approved machine vouches for the device ID and forwards a fresh
// public key. Only the phone and its target can complete the second hop.
async function introduce(source: StoredRemotePairing, target: string, signal: AbortSignal) {
  if (await getRemotePairing(target)) return false
  const directOnly = getRouteMode(target) === 'direct'
  // Keep the private key across a dropped confirmation. The server will only
  // accept the same key on retry. Drafts are never used for normal traffic.
  const draftId = 'intro:' + target
  const draft = await getRemotePairing(draftId)
  const keys =
    draft?.deviceId === source.deviceId
      ? { privateKey: base64ToBytes(draft.devicePrivateKey), publicKey: base64ToBytes(draft.devicePublicKey) }
      : createDeviceKeypair()
  const publicKey = bytesToBase64(keys.publicKey)
  const offer = await requestVia<DeviceIntroduction>(remoteTransport(source.nodeId), '/e2ee/introductions', {
    method: 'POST',
    signal,
    body: JSON.stringify({ target, publicKey, directOnly }),
  })
  if (offer.nodeId !== target || !offer.pairingId.startsWith('intro:') || !offer.desktopId) return false
  const lan = getRouteMode(target) === 'broker' ? null : await pairingLan(target, offer.lan, signal)
  if (directOnly && !lan && !isPhoneDirectAddress(offer.direct)) return false
  const peer = base64ToBytes(offer.nodePublicKey)
  const key = deviceIntroductionKey(keys.privateKey, peer, offer.pairingId, target, source.deviceId)
  const pairing: StoredRemotePairing = {
    v: 1,
    nodeId: target,
    desktopId: offer.desktopId,
    nodePublicKey: offer.nodePublicKey,
    nodeFingerprint: fingerprintPublicKey(peer),
    deviceId: source.deviceId,
    devicePrivateKey: bytesToBase64(keys.privateKey),
    devicePublicKey: publicKey,
    keyId: fingerprintPublicKey(keys.publicKey),
    pairedAt: Date.now(),
    introducedBy: source.nodeId,
  }
  await saveRemotePairing({ ...pairing, nodeId: draftId })
  const base = lan
    ? lanOrigin(lan) + '/api'
    : directOnly
      ? `${offer.direct}/api`
      : await remoteTransport(target).baseUrl()
  const envelope = seal(new Uint8Array(), key, pairingAad(offer.pairingId, 'claim'))
  const init: RequestInit = {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { 'content-type': 'application/json', [PAIRING_HEADER]: REMOTE_E2EE_VERSION },
    body: JSON.stringify({ pairingId: offer.pairingId, envelope }),
  }
  const url = `${base}/e2ee/pair/claim`
  const result = lan ? await lanFetch(lan, new Request(url, init)) : await fetch(url, init)
  if (!result.ok) return false
  const confirmation = open(decodeEnvelope(await result.text()), key, pairingAad(offer.pairingId, 'status-response'))
  if (new TextDecoder().decode(confirmation) !== offer.desktopId || signal.aborted || (await getRemotePairing(target)))
    return false
  await saveRemotePairing(pairing)
  if (offer.direct) saveDirectAddress(target, offer.direct)
  if (offer.lan) saveLanInfo(target, offer.lan)
  if (isAccountless()) rememberLocalMachine({ nodeId: target, label: offer.desktopName })
  await removeRemotePairing(draftId)
  return true
}

/** Reconcile in the background, independently of startup and machine selection.
 * With an account, intersect the encrypted peer list with the account directory.
 * Without one, the paired machine is itself the directory. */
export async function syncDevicePairings(machines: DelegationMachine[], signal: AbortSignal): Promise<boolean> {
  const missing = new Set(machines.filter((m) => m.online && m.paired === false).map((m) => m.nodeId))
  if (!isAccountless() && !missing.size) return false
  let changed = false
  for (const machine of machines) {
    if (signal.aborted || (!isAccountless() && !missing.size)) break
    if (!machine.online || !machine.paired) continue
    const source = await getRemotePairing(machine.nodeId)
    if (!source || source.introducedBy) continue
    const directory = await requestVia<{ peers: string[] }>(remoteTransport(machine.nodeId), '/e2ee/introductions', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    }).catch(() => null)
    if (!Array.isArray(directory?.peers)) continue
    for (const target of directory.peers) {
      if (signal.aborted) return changed
      if (!DELEGATION_NODE_ID.test(target) || target === machine.nodeId || (!isAccountless() && !missing.has(target)))
        continue
      const attempt = () => introduce(source, target, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
      try {
        const paired = globalThis.navigator?.locks
          ? await navigator.locks.request('operon.introduce.' + target, { signal }, attempt)
          : await attempt()
        if (paired) {
          changed = true
          missing.delete(target)
        }
      } catch {
        // A peer can be offline, revoked or on an older build. Never block the next peer.
      }
    }
  }
  return changed
}

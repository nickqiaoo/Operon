import { createDeviceKeypair, fingerprintPublicKey } from '@shared/e2ee/crypto'
import {
  DEVICE_REQUEST_PATH,
  DeviceRequestError,
  askForAccess,
  type DeviceRequestCard,
} from '@shared/e2ee/device-request'
import {
  PAIRING_HEADER,
  REMOTE_E2EE_VERSION,
  base64ToBytes,
  bytesToBase64,
  type RemotePairingClaim,
  type StoredRemotePairing,
} from '@shared/e2ee/protocol'
import { remoteTransport } from '../api-client'
import { nativePlatform } from '../native'
import { getOrCreateDeviceId, saveRemotePairing } from './device-store'

/**
 * Ask a machine of the account to let this device in. `onCode` gets the number
 * to show, which the person types on that machine; resolves once they did, with
 * the pairing saved. Always through Broker, which checks the sign-in. The
 * exchange is described in shared/e2ee/device-request.ts.
 */
export async function requestDeviceAccess(input: {
  nodeId: string
  deviceName: string
  signal: AbortSignal
  onCode: (code: string) => void
}): Promise<StoredRemotePairing> {
  const { nodeId } = input
  const base = `${await remoteTransport(nodeId).baseUrl()}${DEVICE_REQUEST_PATH}`
  const deviceId = await getOrCreateDeviceId()
  const keys = createDeviceKeypair()
  const keyId = fingerprintPublicKey(keys.publicKey)
  const claim = JSON.stringify({
    deviceId,
    deviceName: input.deviceName,
    platform: nativePlatform(),
    devicePublicKey: bytesToBase64(keys.publicKey),
    deviceFingerprint: keyId,
  } satisfies RemotePairingClaim)

  // The question is on the other screen: it goes away with this page.
  const page = new AbortController()
  const leave = () => page.abort(new DeviceRequestError('expired'))
  window.addEventListener('pagehide', leave, { once: true })
  const signal = AbortSignal.any([input.signal, page.signal])
  try {
    const answer = await askForAccess({
      nodeId,
      claim,
      signal,
      onCode: input.onCode,
      send: async (method, path, body) => {
        const response = await fetch(`${base}${path}`, {
          method,
          headers: { 'content-type': 'application/json', [PAIRING_HEADER]: REMOTE_E2EE_VERSION },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          // Sent when the page closes, so it has to outlive it.
          ...(path.endsWith('/cancel') ? { keepalive: true } : { signal }),
        }).catch(() => null)
        return response && { status: response.status, body: await response.json().catch(() => null) }
      },
    })
    const card = JSON.parse(answer) as DeviceRequestCard
    const nodePublicKey = base64ToBytes(card.publicKey)
    if (card.nodeId !== nodeId || !card.desktopId || nodePublicKey.length !== 32) throw new DeviceRequestError('failed')
    const pairing: StoredRemotePairing = {
      v: 1,
      nodeId,
      desktopId: card.desktopId,
      nodePublicKey: card.publicKey,
      nodeFingerprint: fingerprintPublicKey(nodePublicKey),
      deviceId,
      devicePrivateKey: bytesToBase64(keys.privateKey),
      devicePublicKey: bytesToBase64(keys.publicKey),
      keyId,
      pairedAt: Date.now(),
    }
    await saveRemotePairing(pairing)
    return pairing
  } finally {
    window.removeEventListener('pagehide', leave)
  }
}

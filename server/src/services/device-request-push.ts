import os from 'node:os'
import { getSaasConfig } from '../gateway/saas/config.js'
import { relayPushNow } from './push-relay.js'
import { listRemoteDevices } from './remote-e2ee.js'

/**
 * Tells the account's phones that a device asks for access to this machine: a
 * phone paired with it can type the number too (services/device-requests.ts).
 *
 * Fixed wording. The device's name is whatever it says it is, which has no place
 * on a lock screen, and pushes pass through Broker unsealed.
 */
export function pushDeviceRequest(): void {
  // Nobody to answer on a phone.
  if (!listRemoteDevices().some((device) => device.status === 'confirmed')) return
  const machine = (getSaasConfig().label || os.hostname()).replace(/\.local\.?$/i, '')
  relayPushNow({
    severity: 'action',
    kind: 'device_request',
    // One banner however many ask.
    sourceKey: 'device-request',
    title: 'Allow a new device?',
    body: `A device signed in to your account and wants to use ${machine}. If this isn’t you, deny it.`,
  })
}

import { beforeEach, expect, it, vi } from 'vitest'
import type { MobilePairingSummary } from '../types/mobile.js'
import type { PushMessage } from './push-relay.js'

const mocks = vi.hoisted(() => ({
  relayPushNow: vi.fn<(message: PushMessage) => void>(),
  devices: [] as Array<Pick<MobilePairingSummary, 'status'>>,
}))
vi.mock('./push-relay.js', () => ({ relayPushNow: mocks.relayPushNow }))
vi.mock('./remote-e2ee.js', () => ({ listRemoteDevices: () => mocks.devices }))
vi.mock('../gateway/saas/config.js', () => ({ getSaasConfig: () => ({ label: 'Studio.local' }) }))

import { pushDeviceRequest } from './device-request-push.js'

beforeEach(() => mocks.relayPushNow.mockClear())

it('tells the phones which machine, and nothing the asking device said about itself', () => {
  mocks.devices = [{ status: 'revoked' }, { status: 'confirmed' }]
  pushDeviceRequest()
  expect(mocks.relayPushNow.mock.calls).toEqual([
    [
      {
        severity: 'action',
        kind: 'device_request',
        sourceKey: 'device-request',
        title: 'Allow a new device?',
        body: 'A device signed in to your account and wants to use Studio. If this isn’t you, deny it.',
      },
    ],
  ])
})

it('stays quiet when no phone could answer', () => {
  mocks.devices = [{ status: 'revoked' }, { status: 'pending' }]
  pushDeviceRequest()
  expect(mocks.relayPushNow).not.toHaveBeenCalled()
})

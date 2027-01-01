// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RemoteEncryptionSettings } from './RemoteEncryptionSettings'

const mocks = vi.hoisted(() => ({
  remoteE2eePairStart: vi.fn(async () => ({ pairingId: 'p1', nodeFingerprint: 'mac' })),
  remoteE2eePairSession: vi.fn<() => Promise<{ status: string; pairing?: unknown }>>(),
  remoteE2eePairReject: vi.fn(async () => ({ ok: true })),
  remoteE2eeDevices: vi.fn<() => Promise<{ devices: unknown[] }>>(),
  remoteE2eeRevokeDevice: vi.fn<(id: number) => Promise<{ ok: true }>>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks }))
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,' } }))

const phone = { id: 7, status: 'confirmed', mobileLabel: 'iPhone (ios)', mobileFingerprint: 'phone' }
let devices: unknown[]
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.clearAllMocks()
  devices = []
  mocks.remoteE2eeDevices.mockImplementation(async () => ({ devices }))
  mocks.remoteE2eePairSession.mockResolvedValue({ status: 'waiting' })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">
          <RemoteEncryptionSettings />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await pass(10)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
  )
const press = async (label: string) => {
  act(() => button(label)!.click())
  await pass(10)
}
const said = () => document.querySelector('[role="status"]')?.textContent

it('shows a code until a device uses it, with nothing left to approve', async () => {
  await press('Pair device')
  expect(document.querySelector('img')).not.toBeNull()
  expect(document.body.textContent).toContain('The first device to use this code within five minutes gets access')
  expect(said()).toBe('')

  devices = [phone]
  mocks.remoteE2eePairSession.mockResolvedValue({ status: 'confirmed', pairing: phone })
  await pass(1100)
  expect(document.querySelector('img')).toBeNull()
  expect(button('Approve')).toBeUndefined()
  expect(said()).toBe('iPhone (ios) can now use this computer')
  const asked = mocks.remoteE2eePairSession.mock.calls.length
  await pass(3000)
  expect(mocks.remoteE2eePairSession).toHaveBeenCalledTimes(asked)

  // Out again, it no longer can.
  mocks.remoteE2eeRevokeDevice.mockImplementation(async () => {
    devices = []
    return { ok: true }
  })
  await press('Revoke device')
  expect(said()).toBe('')
})

it('offers a new code when one runs out, and takes one back on Cancel', async () => {
  await press('Pair device')
  mocks.remoteE2eePairSession.mockResolvedValue({ status: 'expired' })
  await pass(1100)
  expect(document.body.textContent).toContain('Pairing code expired')
  expect(document.body.textContent).not.toContain('The first device')
  mocks.remoteE2eePairStart.mockResolvedValue({ pairingId: 'p2', nodeFingerprint: 'mac' })
  mocks.remoteE2eePairSession.mockResolvedValue({ status: 'waiting' })
  await press('New code')
  expect(document.body.textContent).toContain('Scan with your device')
  await press('Cancel')
  expect(mocks.remoteE2eePairReject).toHaveBeenCalledWith('p2')
  expect(document.querySelector('img')).toBeNull()
})

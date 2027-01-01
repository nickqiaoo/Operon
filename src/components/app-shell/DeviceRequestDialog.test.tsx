// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceRequest, DeviceRequestApproval } from '@shared/e2ee/device-request'
import { showDeviceRequests } from '@/lib/device-request-queries'
import { machinePeerKeys } from '@/lib/machine-peer-queries'
import { useDeviceRequestStore } from '@/stores/device-request-store'
import { DeviceRequestHost, MachineDeviceRequestHost } from './DeviceRequestDialog'

const mocks = vi.hoisted(() => ({
  deviceRequests: vi.fn<() => Promise<{ requests: unknown[] }>>(),
  approveDeviceRequest: vi.fn<(id: string, code: string) => Promise<DeviceRequestApproval>>(),
  declineDeviceRequest: vi.fn(async () => ({ ok: true })),
  delegationMachines: vi.fn(),
  /** The api of another machine, by its id. */
  others: new Map<string, Record<string, unknown>>(),
  success: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: mocks, apiFor: (nodeId: string) => mocks.others.get(nodeId) }))
vi.mock('@/lib/web-auth', () => ({ getSelectedNodeId: () => 'mini', hasDocumentNode: () => false }))
vi.mock('@/lib/web-machines', () => ({ webDirectory: vi.fn() }))
vi.mock('@/lib/settings-queries', () => ({ settingsKeys: { remoteDevices: () => ['devices'] } }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

const approve = mocks.approveDeviceRequest
const request = (id: string, deviceName: string, expiresAt = Date.now() + 60_000): DeviceRequest => ({
  id,
  kind: 'device',
  deviceName,
  createdAt: Date.now(),
  expiresAt,
})
let waiting: DeviceRequest[]
let root: Root
let client: QueryClient

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.clearAllMocks()
  approve.mockReset()
  mocks.others.clear()
  useDeviceRequestStore.setState({ putAway: [] })
  client = new QueryClient()
  waiting = [request('1', 'iPhone')]
  mocks.deviceRequests.mockImplementation(async () => ({ requests: waiting }))
  Object.assign(window, { electronAPI: {} })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'electronAPI')
  vi.unstubAllGlobals()
})

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)))
async function show(host = <DeviceRequestHost />) {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">{host}</IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}
const dialog = () => document.querySelector('[role="dialog"]')
const input = () => document.querySelector<HTMLInputElement>('#device-request-code')!
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent === label) as HTMLButtonElement
async function type(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = async (label: string) => {
  act(() => button(label).click())
  await settle()
}

it('allows only with a whole number', async () => {
  await show()
  expect(dialog()?.textContent).toContain('iPhone signed in to your account')
  expect(button('Allow').disabled).toBe(true)
  await type('482 91')
  expect(button('Allow').disabled).toBe(true)
  await type('482 9137')
  expect(input().value).toBe('482913')

  approve.mockImplementation(async () => {
    waiting = []
    return { ok: true }
  })
  await press('Allow')
  expect(approve.mock.calls).toEqual([['1', '482913']])
  expect(dialog()).toBeNull()
  expect(mocks.success).toHaveBeenCalledWith('iPhone can now use this computer')
})

it('says a number was wrong and how many tries are left', async () => {
  await show()
  approve.mockResolvedValueOnce({ ok: false, triesLeft: 1 })
  await type('111111')
  button('Allow').focus()
  await press('Allow')
  expect(dialog()?.textContent).toContain('That number doesn’t match. 1 try left.')
  expect(input().value).toBe('')
  expect(document.activeElement).toBe(input())

  approve.mockImplementationOnce(async () => {
    waiting = []
    return { ok: false, triesLeft: 0 }
  })
  await type('111111')
  await press('Allow')
  expect(dialog()).toBeNull()
  expect(mocks.error).toHaveBeenCalledTimes(1)
})

it('says so when the device does not answer, and keeps asking', async () => {
  await show()
  approve.mockResolvedValueOnce({ ok: false, triesLeft: 3, unanswered: true })
  await type('482913')
  await press('Allow')
  expect(dialog()?.textContent).toContain('iPhone isn’t answering. Open Operon on it')
  expect(dialog()?.textContent).not.toContain('tries left')
})

it('says that pairing with another computer goes both ways, and refreshes the machines', async () => {
  waiting = [{ ...request('1', 'MacBook-Pro.local'), kind: 'machine' }]
  const refreshed = vi.spyOn(client, 'invalidateQueries')
  await show()
  expect(dialog()?.textContent).toContain('Pair with another computer?')
  expect(dialog()?.textContent).toContain('MacBook-Pro signed in to your account and wants to pair with this computer.')
  expect(dialog()?.textContent).toContain('each can use the files, terminal and agents on the other')
  approve.mockResolvedValueOnce({ ok: true })
  await type('482913')
  await press('Allow')
  expect(mocks.success).toHaveBeenCalledWith('MacBook-Pro is now paired with this computer')
  expect(refreshed).toHaveBeenCalledWith({ queryKey: machinePeerKeys.all })
})

it('denies one and then asks about the next, with an empty field', async () => {
  waiting = [request('1', 'Stranger'), request('2', 'iPad')]
  await show()
  await type('12')
  mocks.declineDeviceRequest.mockImplementationOnce(async () => {
    waiting = waiting.slice(1)
    return { ok: true }
  })
  await press('Deny')
  expect(mocks.declineDeviceRequest).toHaveBeenCalledWith('1')
  expect(dialog()?.textContent).toContain('iPad signed in')
  expect(input().value).toBe('')
})

it('stays until answered: Esc does not put it away', async () => {
  await show()
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await settle()
  expect(dialog()).not.toBeNull()
})

it('leaves out one that ran out, and never asks in a browser on this computer', async () => {
  waiting = [request('1', 'iPhone', Date.now() - 1)]
  await show()
  expect(dialog()).toBeNull()

  act(() => root.unmount())
  root = createRoot(document.body.appendChild(document.createElement('div')))
  Reflect.deleteProperty(window, 'electronAPI')
  mocks.deviceRequests.mockClear()
  await show()
  expect(mocks.deviceRequests).not.toHaveBeenCalled()
})

describe('on a phone or in a browser', () => {
  const studio = {
    deviceRequests: vi.fn(async () => ({ requests: [request('9', 'Edge on Windows')] })),
    approveDeviceRequest: vi.fn<(id: string, code: string) => Promise<DeviceRequestApproval>>(),
    declineDeviceRequest: vi.fn(async () => ({ ok: true })),
  }
  beforeEach(() => {
    waiting = []
    Reflect.deleteProperty(window, 'electronAPI')
    studio.approveDeviceRequest.mockResolvedValue({ ok: true })
    mocks.others.set('studio', studio)
    // A version from before this, and one that cannot be reached: neither hides the others.
    mocks.others.set('old', { deviceRequests: vi.fn().mockRejectedValue(new Error('404')) })
    const machine = (nodeId: string, more = {}) => ({ nodeId, label: `${nodeId}.local`, online: true, ...more })
    mocks.delegationMachines.mockResolvedValue({
      machines: [
        machine('mini', { current: true, paired: true }),
        machine('old', { paired: true }),
        machine('studio', { paired: true }),
        machine('unpaired', { paired: false }),
        machine('off', { online: false, paired: true }),
      ],
    })
  })

  it('asks for the machine that is meant, and sends the number there', async () => {
    await show(<MachineDeviceRequestHost />)
    expect(dialog()?.textContent).toContain('Edge on Windows signed in to your account and wants to use studio.')
    await type('482913')
    await press('Allow')
    expect(studio.approveDeviceRequest.mock.calls).toEqual([['9', '482913']])
    expect(mocks.success).toHaveBeenCalledWith('Edge on Windows can now use studio')
  })

  it('denies on that machine too', async () => {
    await show(<MachineDeviceRequestHost />)
    await press('Deny')
    expect(studio.declineDeviceRequest).toHaveBeenCalledWith('9')
    expect(mocks.declineDeviceRequest).not.toHaveBeenCalled()
  })

  it('can be put away without an answer, and its notification brings it back', async () => {
    await show(<MachineDeviceRequestHost />)
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await settle()
    expect(dialog()).toBeNull()
    expect(studio.declineDeviceRequest).not.toHaveBeenCalled()

    await act(async () => expect(await showDeviceRequests(client, 'studio')).toBe(true))
    await settle()
    expect(dialog()).not.toBeNull()
  })

  it('knows when a notification is for a request that is over, or a machine it cannot ask', async () => {
    await show(<MachineDeviceRequestHost />)
    expect(await showDeviceRequests(client, 'mini')).toBe(false)
    await expect(showDeviceRequests(client, 'old')).rejects.toThrow()
  })
})

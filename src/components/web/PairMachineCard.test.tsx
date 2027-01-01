// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeviceRequestError } from '@shared/e2ee/device-request'
import { PairMachineCard } from './PairMachineCard'

type Request = { nodeId: string; signal: AbortSignal; onCode: (code: string) => void }
const mocks = vi.hoisted(() => ({
  request: vi.fn<(input: Request) => Promise<void>>(),
  route: 'auto',
  accountless: false,
}))
vi.mock('@/lib/e2ee/device-request', () => ({ requestDeviceAccess: mocks.request }))
vi.mock('@/lib/remote-route', () => ({
  getRouteMode: () => mocks.route,
  isAccountless: () => mocks.accountless,
}))
vi.mock('@/lib/e2ee/pairing', () => ({ pairRemoteNode: vi.fn(), parsePairingQr: vi.fn() }))

const onPaired = vi.fn()
let root: Root
let host: HTMLDivElement
let answer: { resolve: () => void; reject: (error: Error) => void }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  mocks.route = 'auto'
  mocks.accountless = false
  onPaired.mockReset()
  mocks.request
    .mockReset()
    .mockImplementation(() => new Promise<void>((resolve, reject) => (answer = { resolve, reject })))
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

const show = (ask: boolean) =>
  act(async () =>
    root.render(
      <IntlProvider locale="en">
        <PairMachineCard nodeId="studio" nodeLabel="Studio.local" ask={ask} onPaired={onPaired} onBack={() => {}} />
      </IntlProvider>,
    ),
  )
const button = (label: string) => [...host.querySelectorAll('button')].find((item) => item.textContent === label)
const code = () => host.querySelector('[data-testid="device-request-code"]')?.textContent

it('asks at once after signing in, shows the number, and goes on when allowed', async () => {
  await show(true)
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(code()).toBeUndefined()
  await act(async () => mocks.request.mock.calls[0][0].onCode('004217'))
  expect(code()).toBe('004 217')
  expect(host.textContent).toContain('Operon on Studio is asking')
  await act(async () => answer.resolve())
  expect(onPaired).toHaveBeenCalledTimes(1)
})

it('waits for a click when the device was sent back here', async () => {
  await show(false)
  expect(mocks.request).not.toHaveBeenCalled()
  await act(async () => button('Ask for access')!.click())
  expect(mocks.request).toHaveBeenCalledTimes(1)
})

it('says why it stopped and can ask again', async () => {
  await show(true)
  await act(async () => mocks.request.mock.calls[0][0].onCode('004217'))
  await act(async () => answer.reject(new DeviceRequestError('declined')))
  expect(code()).toBeUndefined()
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('The request to use Studio was denied')
  await act(async () => button('Ask again')!.click())
  expect(mocks.request).toHaveBeenCalledTimes(2)
  expect(onPaired).not.toHaveBeenCalled()
})

it('turns to a pairing code by itself where nobody can be asked, and stops asking when told to', async () => {
  await show(true)
  await act(async () => answer.reject(new DeviceRequestError('unavailable')))
  expect(button('Pair device')).toBeDefined()

  act(() => root.unmount())
  root = createRoot(host)
  await show(true)
  await act(async () => button('Use a pairing code')!.click())
  expect(button('Pair device')).toBeDefined()
  expect(mocks.request.mock.calls[1][0].signal.aborted).toBe(true)
})

it.each(['direct', 'accountless'])('never asks through Broker when that is not in use: %s', async (reason) => {
  if (reason === 'direct') mocks.route = 'direct'
  else mocks.accountless = true
  await show(true)
  expect(button('Pair device')).toBeDefined()
  expect(mocks.request).not.toHaveBeenCalled()
})

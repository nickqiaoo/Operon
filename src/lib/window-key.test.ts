import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WINDOW_KEY_HEADER } from '@shared/e2ee/protocol'
import { api, apiFor } from './api'
import { askMachine } from './ask-machine'

const other = 'b'.repeat(32)
/** Path → the window key that went with it. */
const sent = new Map<string, string | null>()

beforeEach(() => {
  sent.clear()
  vi.stubGlobal('window', {
    electronAPI: {
      getServerPort: async () => 4000,
      getServerToken: async () => 'api-token',
      getWindowKey: async () => 'window-key',
    },
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      sent.set(new URL(input).pathname, new Headers(init?.headers).get(WINDOW_KEY_HEADER))
      return Response.json({})
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

it('goes with every call that lets another device in, and with no other', async () => {
  await api.remoteE2eePairStart()
  await api.approveDeviceRequest('1', '482913')
  await api.startMachinePairing()
  await api.joinMachinePairing('code')
  await api.startNodeEnrollment()
  await askMachine({ nodeId: other, signal: new AbortController().signal, onCode: () => {} }).catch(() => undefined)
  expect([...sent]).toEqual([
    ['/api/e2ee/pair/start', 'window-key'],
    ['/api/e2ee/requests/1/approve', 'window-key'],
    ['/api/delegations/local/pair/code', 'window-key'],
    ['/api/delegations/local/pair/join', 'window-key'],
    ['/api/delegations/local/enroll/code', 'window-key'],
    ['/api/delegations/local/pair/ask', 'window-key'],
  ])

  sent.clear()
  await api.deviceRequests()
  await api.declineDeviceRequest('1')
  await api.cancelMachinePairing()
  await api.remoteE2eeDevices()
  expect([...sent.values()]).toEqual([null, null, null, null])
})

it('never leaves for another machine', async () => {
  await apiFor(other).approveDeviceRequest('1', '482913')
  expect([...sent]).toEqual([[`/api/remote/${other}/e2ee/requests/1/approve`, null]])
})

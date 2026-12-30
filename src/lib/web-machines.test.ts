import { beforeEach, expect, it, vi } from 'vitest'
import { bootstrapTransport, preferredLanMachine, webDirectory, webMachines } from './web-machines'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  accountless: vi.fn(),
  list: vi.fn(),
  paired: vi.fn(),
  requires: vi.fn(),
  native: vi.fn(),
  lan: vi.fn(),
  mode: vi.fn(),
  user: vi.fn(),
}))
vi.mock('./web-auth', () => ({
  fetchNodes: mocks.fetch,
  getSelectedNodeId: () => 'air',
  getSelectedNodeLabel: () => 'Mac',
  getUserId: mocks.user,
}))
vi.mock('./remote-route', () => ({
  isAccountless: mocks.accountless,
  listLocalMachines: mocks.list,
  getRouteMode: mocks.mode,
}))
vi.mock('./lan-route', () => ({ reachableLan: mocks.lan }))
vi.mock('./lan-transport', () => ({ supportsLan: mocks.native }))
vi.mock('./e2ee/device-store', () => ({ hasRemotePairing: mocks.paired }))
vi.mock('./e2ee/node-mode', () => ({ nodeRequiresPairing: mocks.requires }))

const node = (nodeId: string, online = true, revoked = false) => ({ nodeId, label: 'Mac', online, revoked })
beforeEach(() => {
  vi.resetAllMocks()
  mocks.accountless.mockReturnValue(false)
  mocks.paired.mockImplementation(async (id: string) => id === 'air' || id === 'offline')
  mocks.requires.mockImplementation(async (id: string) => id !== 'headless')
})

it('can open a verified local desktop with no cloud connection', async () => {
  mocks.native.mockReturnValue(true)
  mocks.user.mockReturnValue('user')
  mocks.lan.mockResolvedValue({ host: '10.0.0.9' })
  expect(await preferredLanMachine()).toEqual(node('air'))
  expect(mocks.fetch).not.toHaveBeenCalled()
  mocks.fetch.mockResolvedValue({ ok: false, message: 'Offline' })
  expect(await webMachines()).toEqual([node('air')])
  mocks.lan.mockResolvedValue(null)
  await expect(webMachines()).rejects.toThrow('Offline')
})

it('keeps the directory usable on Wi-Fi without waiting for Internet access', async () => {
  mocks.native.mockReturnValue(true)
  mocks.user.mockReturnValue('user')
  mocks.lan.mockResolvedValue({ host: '10.0.0.9' })
  vi.stubGlobal('navigator', { onLine: false })
  try {
    expect(await webMachines()).toEqual([node('air')])
    expect(mocks.fetch).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('ignores revoked nodes and skips discovery without an account selection or in Broker only', async () => {
  mocks.native.mockReturnValue(true)
  mocks.lan.mockResolvedValue({ host: '10.0.0.9' })
  expect(await preferredLanMachine()).toBeNull()
  mocks.user.mockReturnValue('user')
  mocks.mode.mockReturnValue('broker')
  expect(await preferredLanMachine()).toBeNull()
  mocks.fetch.mockResolvedValue({ ok: true, nodes: [node('air', false), node('old', false, true)] })
  expect(await webMachines()).toEqual([node('air', false)])
  expect(mocks.lan).not.toHaveBeenCalled()
  mocks.mode.mockReturnValue('auto')
  expect(await webMachines()).toEqual([node('air')])
  expect(mocks.lan).toHaveBeenCalledOnce()
})

it('starts on an online paired transport without probing, ignoring revoked and offline machines', async () => {
  expect(await bootstrapTransport([node('offline', false), node('old', true, true), node('new'), node('air')])).toEqual(
    node('air'),
  )
  expect(mocks.requires).not.toHaveBeenCalled()
  expect(mocks.paired.mock.calls.flat()).toEqual(['new', 'air'])
})

it('only falls through to an explicitly accessible host, otherwise shows pairing', async () => {
  expect(await bootstrapTransport([node('new'), node('headless')])).toEqual(node('headless'))
  expect(await bootstrapTransport([node('new')])).toBeUndefined()
  expect(await bootstrapTransport([])).toBeUndefined()
})

it('uses browser pairing per host, keeps duplicate labels distinct and drops revoked devices', async () => {
  mocks.fetch.mockResolvedValue({
    ok: true,
    nodes: [node('air'), node('new'), node('air'), node('headless'), node('offline', false), node('old', true, true)],
  })
  const { machines } = await webDirectory()
  expect(machines.map((m) => [m.nodeId, m.current, m.paired, m.online])).toEqual([
    ['air', true, true, true],
    ['new', false, false, true],
    ['headless', false, true, true],
    ['offline', false, true, false],
  ])
  expect(mocks.requires.mock.calls.flat()).toEqual(['new', 'headless'])
})

it('does not probe accountless machines over the broker', async () => {
  mocks.accountless.mockReturnValue(true)
  mocks.list.mockReturnValue([node('air'), node('headless')])
  expect(await bootstrapTransport(await webMachines())).toEqual(node('air'))
  expect((await webDirectory()).machines[1].paired).toBe(false)
  expect(mocks.fetch).not.toHaveBeenCalled()
  expect(mocks.requires).not.toHaveBeenCalled()
})

it('starts from the last transport when it is still online and paired, and moves on when it is not', async () => {
  mocks.paired.mockImplementation(async (id: string) => id === 'air' || id === 'studio')
  expect(await bootstrapTransport([node('air'), node('studio')], 'studio')).toEqual(node('studio'))
  expect(await bootstrapTransport([node('air'), node('studio', false)], 'studio')).toEqual(node('air'))
  mocks.paired.mockImplementation(async (id: string) => id === 'air')
  expect(await bootstrapTransport([node('studio'), node('air')], 'studio')).toEqual(node('air'))
})

import { beforeEach, expect, it, vi } from 'vitest'
import { bootstrapTransport, webDirectory, webMachines } from './web-machines'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), accountless: vi.fn(), list: vi.fn(), paired: vi.fn(), requires: vi.fn(),
}))
vi.mock('./web-auth', () => ({ fetchNodes: mocks.fetch, getSelectedNodeId: () => 'air' }))
vi.mock('./remote-route', () => ({ isAccountless: mocks.accountless, listLocalMachines: mocks.list }))
vi.mock('./e2ee/device-store', () => ({ hasRemotePairing: mocks.paired }))
vi.mock('./e2ee/node-mode', () => ({ nodeRequiresPairing: mocks.requires }))

const node = (nodeId: string, online = true, revoked = false) => ({ nodeId, label: 'Mac', online, revoked })
beforeEach(() => {
  vi.resetAllMocks()
  mocks.accountless.mockReturnValue(false)
  mocks.paired.mockImplementation(async (id: string) => id === 'air' || id === 'offline')
  mocks.requires.mockImplementation(async (id: string) => id !== 'headless')
})

it('starts on an online paired transport without probing, ignoring revoked and offline machines', async () => {
  expect(await bootstrapTransport([node('offline', false), node('old', true, true), node('new'), node('air')])).toEqual(node('air'))
  expect(mocks.requires).not.toHaveBeenCalled()
  expect(mocks.paired.mock.calls.flat()).toEqual(['new', 'air'])
})

it('only falls through to an explicitly accessible host, otherwise shows pairing', async () => {
  expect(await bootstrapTransport([node('new'), node('headless')])).toEqual(node('headless'))
  expect(await bootstrapTransport([node('new')])).toBeUndefined()
  expect(await bootstrapTransport([])).toBeUndefined()
})

it('uses browser pairing per host, keeps duplicate labels distinct and drops revoked devices', async () => {
  mocks.fetch.mockResolvedValue({ ok: true, nodes: [node('air'), node('new'), node('air'), node('headless'), node('offline', false), node('old', true, true)] })
  const { machines } = await webDirectory()
  expect(machines.map(m => [m.nodeId, m.current, m.paired, m.online])).toEqual([
    ['air', true, true, true], ['new', false, false, true], ['headless', false, true, true], ['offline', false, true, false],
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

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CronjobTask } from '@/types/cronjob'
import { cronjobActionsFor, cronjobKeys, cronjobsQueryFor, watchCronjobs } from './cronjob-queries'
import { queryClient } from './query-client'

const mocks = vi.hoisted(() => ({
  local: { cronjobList: vi.fn() },
  air: {
    cronjobList: vi.fn(),
    cronjobCreate: vi.fn(),
    cronjobUpdate: vi.fn(),
    cronjobDelete: vi.fn(),
    cronjobRun: vi.fn(),
  },
  subscribe: vi.fn(),
}))
vi.mock('./api', () => ({
  apiFor: (node?: string) => {
    if (node === undefined) return mocks.local
    if (node === 'air') return mocks.air
    throw new Error('Unknown target')
  },
}))
vi.mock('./event-stream', () => ({ subscribeEvents: mocks.subscribe }))

const job = (name: string): CronjobTask => ({
  id: 7,
  name,
  enabled: true,
  prompt: 'Check the build',
  providerId: 'fake',
  taskType: 'chat',
  workspaceId: 4,
  schedule: { type: 'daily', time: '09:00', days: [1] },
  createdAt: 1,
  updatedAt: 1,
})

afterEach(() => {
  queryClient.clear()
  vi.resetAllMocks()
})

describe('schedule ownership', () => {
  it('routes every write and its cache patches to the schedule host, including on a failed run', async () => {
    const local = job('Local')
    const remote = job('Remote')
    mocks.local.cronjobList.mockResolvedValue({ cronjobs: [local] })
    mocks.air.cronjobList.mockResolvedValue({ cronjobs: [remote] })
    await Promise.all([queryClient.fetchQuery(cronjobsQueryFor()), queryClient.fetchQuery(cronjobsQueryFor('air'))])
    queryClient.setQueryData(cronjobKeys.history(7), ['Local run'])
    queryClient.setQueryData(cronjobKeys.history(7, 'air'), ['Remote run'])
    const actions = cronjobActionsFor('air')
    const paused = { ...remote, enabled: false }
    mocks.air.cronjobUpdate.mockResolvedValue({ cronjob: paused })
    await actions.setEnabled(remote, false)
    expect(mocks.air.cronjobUpdate).toHaveBeenCalledWith(7, expect.objectContaining({ enabled: false, name: 'Remote' }))
    expect(queryClient.getQueryData(cronjobKeys.list('air'))).toEqual({ cronjobs: [paused] })
    mocks.air.cronjobRun.mockRejectedValue(new Error('Offline'))
    await expect(actions.run(remote)).rejects.toThrow('Offline')
    expect(mocks.air.cronjobRun).toHaveBeenCalledWith(7)
    await actions.remove(7)
    expect(mocks.air.cronjobDelete).toHaveBeenCalledWith(7)
    expect(queryClient.getQueryData(cronjobKeys.history(7, 'air'))).toBeUndefined()
    expect(queryClient.getQueryData(cronjobKeys.list('air'))).toEqual({ cronjobs: [] })
    mocks.air.cronjobCreate.mockResolvedValue({ cronjob: remote })
    await actions.create(remote)
    expect(queryClient.getQueryData(cronjobKeys.list('air'))).toEqual({ cronjobs: [remote] })
    expect(queryClient.getQueryData(cronjobKeys.list())).toEqual({ cronjobs: [local] })
    expect(queryClient.getQueryData(cronjobKeys.history(7))).toEqual(['Local run'])
  })

  it('isolates running ids and invalidates only the sending machine on change or reconnect', () => {
    for (const host of [undefined, 'air']) {
      queryClient.setQueryData(cronjobKeys.list(host), { cronjobs: [job('Build')], runningJobIds: [] })
      queryClient.setQueryData(cronjobKeys.history(7, host), [])
      queryClient.setQueryData(cronjobKeys.history(8, host), [])
    }
    watchCronjobs('air')
    const [channel, listener, node] = mocks.subscribe.mock.calls[0]
    expect([channel, node]).toEqual(['cronjobs', 'air'])
    listener.onEvent({ type: 'sync', runningJobIds: [] })
    listener.onEvent({ type: 'changed', jobId: 7, runningJobIds: [7] })
    expect(queryClient.getQueryData(cronjobKeys.list('air'))).toMatchObject({ runningJobIds: [7] })
    expect(queryClient.getQueryData(cronjobKeys.list())).toMatchObject({ runningJobIds: [] })
    expect(queryClient.getQueryState(cronjobKeys.history(7, 'air'))?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(cronjobKeys.history(8, 'air'))?.isInvalidated).toBe(false)
    listener.onEvent({ type: 'sync', runningJobIds: [] })
    expect(queryClient.getQueryState(cronjobKeys.history(8, 'air'))?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(cronjobKeys.history(7))?.isInvalidated).toBe(false)
  })
})

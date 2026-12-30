import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskDetail } from '@/types/task'

const mocks = vi.hoisted(() => ({
  local: { taskList: vi.fn(), taskGet: vi.fn(), taskLabelList: vi.fn() },
  air: { taskList: vi.fn(), taskGet: vi.fn(), taskUpdate: vi.fn(), taskLabelList: vi.fn() },
  subscribeEvents: vi.fn(),
  close: vi.fn(),
  markArchived: vi.fn(),
}))
vi.mock('./api', () => ({
  api: mocks.local,
  apiFor: (node: string) => {
    if (node !== 'air') throw new Error('Unexpected node')
    return mocks.air
  },
}))
vi.mock('./event-stream', () => ({ subscribeEvents: mocks.subscribeEvents }))
vi.mock('./delegation-queries', () => ({ delegationMachinesQuery: vi.fn() }))
vi.mock('@/stores/project-store', () => ({
  useProjectStore: { getState: () => ({ setWorkspaceTaskArchived: mocks.markArchived }) },
}))
vi.mock('@/lib/analytics', () => ({ trackEvent: vi.fn() }))

import { boardKey, otherBoardMachines, watchBoard } from './machine-task-queries'
import { createTaskStore } from '@/stores/task-store'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

function task(id: number, title: string): TaskDetail {
  return {
    id,
    projectId: 1,
    number: id,
    title,
    description: '',
    attachments: [],
    workspaceMode: 'shared',
    pullRequest: null,
    status: 'todo',
    priority: 0,
    assignedAgentId: null,
    parentTaskId: null,
    sourceChannelId: null,
    sourceMessageId: null,
    branchName: null,
    workspaceId: null,
    executionChatId: null,
    specStage: null,
    blockedBy: null,
    createdBy: 'human',
    archivedAt: null,
    createdAt: 1,
    updatedAt: 1,
    labels: [],
    activity: [],
    children: [],
    surfaces: [],
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  mocks.air.taskLabelList.mockResolvedValue({ labels: [] })
  mocks.local.taskLabelList.mockResolvedValue({ labels: [] })
  mocks.subscribeEvents.mockReturnValue({ close: mocks.close })
})
afterEach(() => vi.useRealTimers())

describe('machine task boards', () => {
  it('separates task and assignee keys and keeps paired offline hosts', () => {
    const base = { label: 'Office', online: true, current: false }
    const offline = { ...base, nodeId: 'air', paired: true, online: false }
    expect(
      otherBoardMachines([
        offline,
        { ...base, nodeId: 'other', paired: false },
        { ...base, nodeId: 'here', current: true },
      ]),
    ).toEqual([offline])
    expect(new Set([boardKey('air', 1), boardKey('mini', 1), boardKey(undefined, 1)]).size).toBe(3)
  })

  it('keeps an event that arrived after a list read began and ignores responses after disconnect', async () => {
    const store = createTaskStore('air')
    const pending = deferred<{ tasks: TaskDetail[] }>()
    mocks.air.taskList.mockReturnValueOnce(pending.promise)
    const close = watchBoard('air', store)
    const [channel, events, node] = mocks.subscribeEvents.mock.calls[0]
    expect([channel, node]).toEqual(['tasks', 'air'])
    events.onEvent({ type: 'task_upsert', task: task(1, 'new event') })
    pending.resolve({ tasks: [task(1, 'old snapshot')] })
    await vi.advanceTimersByTimeAsync(1)
    expect(store.getState().tasks[0].title).toBe('new event')
    expect(mocks.markArchived).not.toHaveBeenCalled()
    const delayed = deferred<{ tasks: TaskDetail[] }>()
    mocks.air.taskList.mockReturnValueOnce(delayed.promise)
    events.onOpen()
    events.onError()
    events.onOpen()
    await vi.advanceTimersByTimeAsync(300)
    expect(mocks.air.taskList).toHaveBeenCalledTimes(2)
    close()
    delayed.resolve({ tasks: [] })
    events.onEvent({ type: 'task_upsert', task: task(1, 'after close') })
    await vi.advanceTimersByTimeAsync(60_001)
    expect(store.getState().tasks[0].title).toBe('new event')
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.air.taskList).toHaveBeenCalledTimes(2)
  })

  it('does not roll back another row or reopen a detail after a failed drop', async () => {
    const store = createTaskStore('air')
    const one = task(1, 'one')
    store.setState({ tasks: [one, task(2, 'two')], detail: one })
    const patch = deferred<never>()
    mocks.air.taskUpdate.mockReturnValue(patch.promise)
    const dropping = store.getState().update(1, { priority: 3 })
    store.getState().closeDetail()
    store.getState().applyUpsert(task(2, 'edited elsewhere'))
    patch.reject(new Error('offline'))
    await expect(dropping).rejects.toThrow('offline')
    expect(store.getState().tasks.map((t) => [t.title, t.priority])).toEqual([
      ['one', 0],
      ['edited elsewhere', 0],
    ])
    expect(store.getState().detail).toBeNull()
  })

  it('refreshes a stale host independently and ignores an older same-id detail', async () => {
    const air = createTaskStore('air')
    const local = createTaskStore()
    mocks.local.taskList.mockResolvedValue({ tasks: [task(1, 'local')] })
    mocks.air.taskList
      .mockResolvedValueOnce({ tasks: [task(1, 'remote')] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ tasks: [] })
    await Promise.all([air.getState().load(null), local.getState().load(null)])
    await air.getState().load(null)
    expect(air.getState()).toMatchObject({ loadFailed: true, tasks: [{ title: 'remote' }] })
    expect(local.getState()).toMatchObject({ loadFailed: false, tasks: [{ title: 'local' }] })
    const delayed = deferred<{ task: TaskDetail }>()
    mocks.air.taskGet.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce({ task: task(1, 'fresh') })
    const first = air.getState().openDetail(1)
    await air.getState().openDetail(1)
    delayed.resolve({ task: task(1, 'old') })
    await first
    expect(air.getState().detail?.title).toBe('fresh')
    await air.getState().load(null)
    expect(air.getState()).toMatchObject({ loadFailed: false, tasks: [] })
  })
})

// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { DispatchInput, LogicalProject, WorkItem } from '@shared/coordinators'
import { api, apiFor } from './api'
import { performWorkAction, retryWorkAction } from './coordinator-actions'
import { ApiError } from './api-client'
import { dispatchThread, recheckThread, useThreadAttempts } from './coordinator-dispatch'
import { mergeOfflineWork } from './coordinator-queries'
import { projectHas } from './coordinator-machines'

const project: LogicalProject = {
  logicalProjectId: 'release',
  name: 'Release',
  description: '',
  instructions: '',
  archived: false,
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  coordinatorRef: { nodeId: 'studio', chatId: 5, owner: { kind: 'project', logicalProjectId: 'release' } },
  links: [{ linkId: 'bot', target: { kind: 'bot', nodeId: 'air', id: 2 }, origin: 'manual' }],
}
const input: Omit<DispatchInput, 'operationId'> = {
  prompt: 'Check release',
  worktree: 'shared',
  place: { kind: 'workspace', nodeId: 'air', workspaceId: 7 },
  assignee: { kind: 'bot', nodeId: 'air', botId: 2 },
}
const chat = { nodeId: 'air', chatId: 4 }

afterEach(() => {
  vi.restoreAllMocks()
  useThreadAttempts.setState({ attempts: [] })
})

it.each(['pending', 'uncertain'] as const)(
  'checks the same %s operation without dispatching it twice',
  async (state) => {
    const dispatch = vi
      .spyOn(api, 'coordinatorDispatch')
      .mockImplementation(async (_, { operationId }) => ({ operationId, state }))
    const check = vi.spyOn(api, 'coordinatorOperation').mockImplementation(async (_, operationId) => ({
      state: 'accepted' as const,
      operationId,
      chat,
      requestId: 'r',
    }))
    await dispatchThread(project, input)
    const [attempt] = useThreadAttempts.getState().attempts
    expect(attempt.input).toEqual(dispatch.mock.calls[0][1])
    expect(await dispatchThread(project, input)).toEqual(chat)
    expect(check).toHaveBeenCalledWith(5, attempt.input.operationId)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(useThreadAttempts.getState().attempts).toEqual([])
  },
)

it('retains the operation after a lost response, retrying only if the host never recorded it', async () => {
  const dispatch = vi
    .spyOn(api, 'coordinatorDispatch')
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockImplementation(async (_, { operationId }) => ({
      operationId,
      state: 'accepted' as const,
      chat,
      requestId: 'r',
    }))
  const check = vi
    .spyOn(api, 'coordinatorOperation')
    .mockRejectedValueOnce(new ApiError(503, 'offline'))
    .mockRejectedValueOnce(new ApiError(404, 'unknown', 'operation_not_found'))
  await expect(dispatchThread(project, input)).rejects.toThrow('Failed to fetch')
  await expect(recheckThread(useThreadAttempts.getState().attempts[0])).rejects.toThrow('offline')
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(await recheckThread(useThreadAttempts.getState().attempts[0])).toEqual(chat)
  expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0])
  expect(check.mock.calls[1]).toEqual(check.mock.calls[0])
})

it("keeps only the unreachable node's snapshot even if another machine has the same numbers", () => {
  const previous: WorkItem = { title: 'Test', chat, state: 'working', sources: [], allowed: ['stop'], observedAt: 1 }
  const local = { ...previous, chat: { nodeId: 'studio', chatId: 4 } }
  const work = mergeOfflineWork(
    { items: [local], unavailableNodes: ['air'] },
    { items: [previous, local], unavailableNodes: [] },
  )
  expect(work.items).toEqual([local, previous])
  expect(mergeOfflineWork({ items: [local], unavailableNodes: [] }, work).items).toEqual([local])
  expect(projectHas(project, { kind: 'bot', nodeId: 'studio', id: 2 })).toBe(false)
  expect(projectHas(project, { kind: 'bot', nodeId: 'air', id: 2 })).toBe(true)
})

it('routes dispatch, follow-up, stop and receipt checks through the Project host even when the target differs', async () => {
  const host = apiFor('studio')
  const local = vi.spyOn(api, 'coordinatorAction')
  const dispatch = vi.spyOn(host, 'coordinatorDispatch').mockImplementation(async (_, { operationId }) => ({
    operationId,
    state: 'uncertain' as const,
  }))
  const check = vi.spyOn(host, 'coordinatorOperation').mockImplementation(async (_, operationId) => ({
    state: 'accepted' as const,
    operationId,
    chat,
    requestId: 'r',
  }))
  await dispatchThread(project, input, 'studio', 'air')
  expect(await recheckThread(useThreadAttempts.getState().attempts[0])).toEqual(chat)
  expect(check).toHaveBeenCalledWith(5, dispatch.mock.calls[0][1].operationId)
  const action = vi
    .spyOn(host, 'coordinatorAction')
    .mockRejectedValueOnce(new TypeError('Lost response'))
    .mockImplementation(async (_, { operationId }) => ({ state: 'accepted' as const, operationId, chat }))
  const item: WorkItem = {
    title: 'Run checks',
    chat,
    state: 'working',
    sources: [],
    allowed: ['send', 'stop'],
    observedAt: 1,
    turnId: 't',
  }
  await performWorkAction(5, item, { action: 'stop' }, 'studio')
  expect(await retryWorkAction(5, item)).toEqual({ kind: 'busy' })
  await retryWorkAction(5, item, 'studio')
  await performWorkAction(5, item, { action: 'send', text: 'Check again' }, 'studio')
  expect(action.mock.calls[0]).toEqual(action.mock.calls[1])
  expect(action.mock.calls[2][1]).toMatchObject({ target: chat, action: 'send' })
  expect(local).not.toHaveBeenCalled()
})

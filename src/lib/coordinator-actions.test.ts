import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkActionInput, WorkActionReceipt, WorkItem } from '@shared/coordinators'

const coordinatorAction = vi.fn<(chatId: number, input: WorkActionInput) => Promise<WorkActionReceipt>>()
vi.mock('./api', () => ({
  api: { coordinatorAction: (chatId: number, input: WorkActionInput) => coordinatorAction(chatId, input) },
}))

const { ApiError } = await import('./api-client')
const { queryClient } = await import('./query-client')
const {
  availableWorkActions,
  dismissWorkAction,
  performWorkAction,
  retryWorkAction,
  useWorkActionsStore,
  workItemKey,
} = await import('./coordinator-actions')

const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  chat: { nodeId: 'n', chatId: 5 },
  title: 'Fix it',
  state: 'working',
  observedAt: 0,
  allowed: ['inspect', 'send', 'stop'],
  sources: [],
  turnId: 't1',
  linkId: 'link-1',
  ...over,
})
const receipt = (input: WorkActionInput, over: Partial<WorkActionReceipt> = {}): WorkActionReceipt => ({
  operationId: input.operationId,
  chat: input.target,
  state: 'accepted',
  requestId: 'r',
  ...over,
})
const pendingOf = (w: WorkItem) => useWorkActionsStore.getState().pending[workItemKey(99, w)]

beforeEach(() => {
  coordinatorAction.mockReset()
  useWorkActionsStore.setState({ pending: {} })
  vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
})
afterEach(() => vi.restoreAllMocks())

describe('what a row offers', () => {
  it('follows the server and needs a turn to stop', () => {
    expect(availableWorkActions(item())).toEqual({ send: true, stop: true })
    expect(availableWorkActions(item({ allowed: ['inspect'] }))).toEqual({ send: false, stop: false })
    expect(availableWorkActions(item({ turnId: undefined }))).toEqual({ send: true, stop: false })
  })
})

describe('work actions', () => {
  it('stops the turn it saw, through the link that holds the chat', async () => {
    coordinatorAction.mockImplementation(async (_, input) => receipt(input, { delivery: 'stopped' }))
    const outcome = await performWorkAction(99, item(), { action: 'stop' })
    expect(outcome.kind).toBe('accepted')
    const [chatId, input] = coordinatorAction.mock.calls[0]
    expect(chatId).toBe(99)
    expect(input).toMatchObject({
      action: 'stop',
      expectedTurnId: 't1',
      linkId: 'link-1',
      target: { nodeId: 'n', chatId: 5 },
    })
    expect(pendingOf(item())).toBeUndefined()
  })

  it('leaves linkId out when the chat came in some other way', async () => {
    coordinatorAction.mockImplementation(async (_, input) => receipt(input))
    await performWorkAction(99, item({ linkId: undefined }), { action: 'send', text: 'next' })
    expect(coordinatorAction.mock.calls[0][1]).not.toHaveProperty('linkId')
    expect(coordinatorAction.mock.calls[0][1]).toMatchObject({ action: 'send', text: 'next' })
  })

  it('sends one request however often it is clicked', async () => {
    let answer!: (r: WorkActionReceipt) => void
    coordinatorAction.mockImplementation(
      (_, input) =>
        new Promise((resolve) => {
          answer = () => resolve(receipt(input))
        }),
    )
    const first = performWorkAction(99, item(), { action: 'stop' })
    const second = await performWorkAction(99, item(), { action: 'stop' })
    expect(second.kind).toBe('busy')
    expect(pendingOf(item())?.status).toBe('sending')
    answer(receipt({} as WorkActionInput))
    await first
    expect(coordinatorAction).toHaveBeenCalledTimes(1)
  })

  it('keeps an unanswered action, and retries it as the same operation only', async () => {
    coordinatorAction.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const outcome = await performWorkAction(99, item(), { action: 'send', text: 'again?' })
    expect(outcome).toEqual({ kind: 'unconfirmed', offline: false })
    expect(pendingOf(item())?.status).toBe('unconfirmed')

    // Nothing new goes out while it is unconfirmed.
    expect((await performWorkAction(99, item(), { action: 'send', text: 'other' })).kind).toBe('busy')
    expect(coordinatorAction).toHaveBeenCalledTimes(1)

    coordinatorAction.mockImplementation(async (_, input) => receipt(input))
    expect((await retryWorkAction(99, item())).kind).toBe('accepted')
    const [first, retry] = coordinatorAction.mock.calls.map(([, input]) => input)
    expect(retry).toEqual(first)
    expect(pendingOf(item())).toBeUndefined()
  })

  it('treats a pending or uncertain receipt as unconfirmed', async () => {
    coordinatorAction.mockImplementation(async (_, input) => receipt(input, { state: 'uncertain' }))
    expect(await performWorkAction(99, item(), { action: 'stop' })).toEqual({ kind: 'unconfirmed', offline: false })
    expect(pendingOf(item())?.status).toBe('unconfirmed')
  })

  it('says when the machine is offline', async () => {
    coordinatorAction.mockRejectedValueOnce(new ApiError(503, 'offline', 'node_offline'))
    expect(await performWorkAction(99, item(), { action: 'stop' })).toEqual({ kind: 'unconfirmed', offline: true })
  })

  it.each([400, 403, 404, 409, 422])('forgets an action refused with %i and reads the work again', async (status) => {
    coordinatorAction.mockRejectedValueOnce(new ApiError(status, 'no'))
    const outcome = await performWorkAction(99, item(), { action: 'stop' })
    expect(outcome.kind).toBe('rejected')
    expect(pendingOf(item())).toBeUndefined()
    expect(queryClient.invalidateQueries).toHaveBeenCalled()
  })

  it('reports a failed receipt with its code and lets a new action through', async () => {
    coordinatorAction.mockImplementationOnce(async (_, input) =>
      receipt(input, { state: 'failed', code: 'not_running' }),
    )
    expect(await performWorkAction(99, item(), { action: 'stop' })).toEqual({ kind: 'failed', code: 'not_running' })
    coordinatorAction.mockImplementation(async (_, input) => receipt(input))
    expect((await performWorkAction(99, item(), { action: 'send', text: 'x' })).kind).toBe('accepted')
    const [a, b] = coordinatorAction.mock.calls.map(([, input]) => input.operationId)
    expect(a).not.toBe(b)
  })

  it('does not stop without a turn to name', async () => {
    expect((await performWorkAction(99, item({ turnId: undefined }), { action: 'stop' })).kind).toBe('rejected')
    expect(coordinatorAction).not.toHaveBeenCalled()
  })

  it('dismisses only an unconfirmed action', async () => {
    coordinatorAction.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await performWorkAction(99, item(), { action: 'stop' })
    dismissWorkAction(99, item())
    expect(pendingOf(item())).toBeUndefined()
  })
})

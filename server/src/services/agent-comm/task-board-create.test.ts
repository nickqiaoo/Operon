import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../task-events.js', () => ({ broadcastTask: vi.fn() }))
vi.mock('../notification-service.js', () => ({ notifyTaskStatusChange: vi.fn() }))
vi.mock('../../gateway/surfaces/surface-sync.js', () => ({ mirrorAgentComment: vi.fn() }))
vi.mock('../../gateway/surfaces/pull-request-tool.js', () => ({ submitPullRequest: vi.fn() }))
vi.mock('../channel/agent-orchestrator.js', () => ({
  maybeAutoDispatchTask: vi.fn(async () => {}),
  maybeAutoIntegrate: vi.fn(),
}))
vi.mock('../ai/state.js', () => ({ getChatStorage: () => null }))
vi.mock('../ai/providers.js', () => ({ getProviders: () => [] }))
vi.mock('../spec/build-run.js', () => ({ isReviewedTicket: () => false }))

import { TaskBoardService, type TaskBoardStorage } from './task-board-service.js'

const taskCreate = vi.fn((input: { title: string }) => ({ id: 71, number: 8, title: input.title }))
const cards: Record<number, object> = {
  3: { id: 30, number: 3, parentTaskId: null, specStage: null, archivedAt: null },
  4: { id: 40, number: 4, parentTaskId: 30, specStage: null, archivedAt: null },
}
const storage = {
  taskCreate,
  taskGetByNumber: (_project: number, number: number) => cards[number] ?? null,
  getAgent: () => ({ id: 2, name: 'Workspace Assistant' }),
  listAgents: () => [
    { name: 'builder', provider: 'codex', model: 'gpt-5', hidden: false },
    { name: 'Workspace Assistant', provider: 'codex', model: 'gpt-5', hidden: true },
  ],
} as unknown as TaskBoardStorage

describe('the board from a chat', () => {
  beforeEach(() => vi.clearAllMocks())

  it('creates a plain task from a direct chat, with what the transcript card needs', () => {
    const result = new TaskBoardService(storage, 5).createTask(
      { title: ' Add divide ', description: 'Details', priority: 2 },
      2,
    )
    expect(taskCreate).toHaveBeenCalledWith({
      projectId: 5,
      title: 'Add divide',
      description: 'Details',
      priority: 2,
      createdBy: 'agent',
      actorId: 2,
      actorName: 'Workspace Assistant',
    })
    expect(result.structured).toEqual({ kind: 'created-task', taskId: 71, taskNumber: 8, title: 'Add divide' })
  })

  it('creates from a channel session too', () => {
    const result = new TaskBoardService(storage, 5).createTask({ title: 'From channel' }, 2)
    expect(result.isError).toBeFalsy()
    expect(taskCreate).toHaveBeenCalledTimes(1)
  })

  it('makes a sub-task that waits for others, by the numbers the chat knows', () => {
    const board = new TaskBoardService(storage, 5)
    board.createTask({ title: 'Page', parent: 3, blockedBy: [4] }, 2)
    expect(taskCreate).toHaveBeenCalledWith(expect.objectContaining({ parentTaskId: 30, blockedBy: [40] }))
    expect(board.createTask({ title: 'Deeper', parent: 4 }, 2).isError).toBe(true)
    expect(() => board.createTask({ title: 'Lost', blockedBy: [9] }, 2)).toThrow('#9 not found')
    expect(taskCreate).toHaveBeenCalledTimes(1)
  })

  it('refuses an empty title', () => {
    expect(new TaskBoardService(storage, 5).createTask({ title: '  ' }, 2).isError).toBe(true)
    expect(taskCreate).not.toHaveBeenCalled()
  })

  it('lists only the agents a person could pick', () => {
    expect(new TaskBoardService(storage, 5).listAgents()).toBe('- @builder — codex, gpt-5')
  })
})

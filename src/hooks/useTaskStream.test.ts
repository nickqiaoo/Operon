// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/stores/project-store'
import type { TaskListItem } from '@/types/task'

const mocks = vi.hoisted(() => ({
  projects: [] as Project[],
  loadProjects: vi.fn<() => Promise<void>>(),
  applyUpsert: vi.fn(),
  subscribeEvents: vi.fn(),
  close: vi.fn(),
}))
vi.mock('@/lib/event-stream', () => ({ subscribeEvents: mocks.subscribeEvents }))
vi.mock('@/stores/task-store', () => ({
  useTaskStore: (select: (state: { applyUpsert: typeof mocks.applyUpsert }) => unknown) =>
    select({ applyUpsert: mocks.applyUpsert }),
}))
vi.mock('@/stores/project-store', () => ({
  useProjectStore: { getState: () => ({ projects: mocks.projects, loadProjects: mocks.loadProjects }) },
}))

import { taskChangesProjectTree, useTaskStream } from './useTaskStream'

const task: TaskListItem = {
  id: 25,
  projectId: 1,
  number: 25,
  title: 'Reading time',
  description: '',
  attachments: [],
  workspaceMode: 'new',
  pullRequest: null,
  status: 'in_progress',
  priority: 0,
  assignedAgentId: null,
  parentTaskId: null,
  sourceChannelId: null,
  sourceMessageId: null,
  branchName: 'spec-25',
  workspaceId: 2,
  executionChatId: null,
  specStage: 'grounding',
  blockedBy: null,
  createdBy: 'agent',
  archivedAt: null,
  createdAt: 0,
  updatedAt: 0,
  labels: [],
}
const project: Project = {
  id: 1,
  name: 'Blog',
  rootPath: '/blog',
  createdAt: 0,
  updatedAt: 0,
  workspaces: [{ id: 2, name: 'Spec 25', branchName: 'spec-25', worktreePath: '/spec-25', task }],
  specs: [task],
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.projects = [project]
  mocks.loadProjects.mockResolvedValue()
  mocks.subscribeEvents.mockReturnValue({ close: mocks.close })
})
afterEach(() => vi.useRealTimers())

function Stream() {
  useTaskStream()
  return null
}

function mount() {
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Stream)))
  expect(mocks.subscribeEvents.mock.calls[0][0]).toBe('tasks')
  const { onEvent } = mocks.subscribeEvents.mock.calls[0][1] as {
    onEvent: (event: { type: 'task_upsert'; task: TaskListItem }) => void
  }
  return {
    cleanup: () => act(() => root.unmount()),
    emit: (next: TaskListItem) => onEvent({ type: 'task_upsert', task: next }),
  }
}

describe('global task navigation sync', () => {
  it('ignores repeated snapshots and execution-only changes', async () => {
    const { emit, cleanup } = mount()
    emit({ ...task })
    emit({ ...task, updatedAt: 100, executionStatus: 'active' })
    await vi.runAllTimersAsync()
    expect(mocks.loadProjects).not.toHaveBeenCalled()
    expect(mocks.applyUpsert).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it('coalesces a new Spec and its stage updates into one project refresh', async () => {
    const { emit, cleanup } = mount()
    emit({ ...task, id: 26, workspaceId: 3 })
    emit({ ...task, id: 26, workspaceId: 3, specStage: 'designing' })
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.loadProjects).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('skips a queued refresh when the latest event matches the current tree', async () => {
    const { emit, cleanup } = mount()
    emit({ ...task, specStage: 'designing' })
    emit({ ...task })
    await vi.runAllTimersAsync()
    expect(mocks.loadProjects).not.toHaveBeenCalled()
    cleanup()
  })

  it('does not refetch when an in-flight response already contains the later event', async () => {
    let finish: () => void = () => {}
    mocks.loadProjects.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const { emit, cleanup } = mount()
    emit({ ...task, specStage: 'designing' })
    await vi.advanceTimersByTimeAsync(100)
    emit({ ...task, specStage: 'stopped' })
    mocks.projects = [
      { ...project, workspaces: [{ ...project.workspaces[0], task: { ...task, specStage: 'stopped' } }] },
    ]
    finish()
    await vi.runAllTimersAsync()
    expect(mocks.loadProjects).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('refreshes again when a later event is missing from the in-flight response', async () => {
    let finish: () => void = () => {}
    mocks.loadProjects.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const { emit, cleanup } = mount()
    emit({ ...task, specStage: 'designing' })
    await vi.advanceTimersByTimeAsync(100)
    emit({ ...task, specStage: 'stopped' })
    finish()
    await vi.runAllTimersAsync()
    expect(mocks.loadProjects).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it('cancels queued refreshes and closes the subscription on unmount', async () => {
    const { emit, cleanup } = mount()
    emit({ ...task, specStage: 'stopped' })
    cleanup()
    await vi.runAllTimersAsync()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.loadProjects).not.toHaveBeenCalled()
  })

  it('refreshes on workspace creation or removal, but ignores ordinary tasks without a workspace', () => {
    expect(taskChangesProjectTree({ ...task, workspaceId: null }, [project])).toBe(true)
    expect(taskChangesProjectTree({ ...task, id: 26, workspaceId: 3 }, [project])).toBe(true)
    expect(taskChangesProjectTree({ ...task, id: 26, specStage: null, workspaceId: null }, [project])).toBe(false)
  })

  it('ignores shared-workspace tasks, and refreshes once for a sub-task session that may nest', () => {
    const shared = { ...task, id: 30, specStage: null, workspaceMode: 'shared' as const, workspaceId: 2 }
    expect(taskChangesProjectTree(shared, [project])).toBe(false)
    const child = { ...task, id: 31, specStage: null, parentTaskId: 30, workspaceId: 9, executionChatId: 4 }
    expect(taskChangesProjectTree(child, [project])).toBe(true)
    // Once asked about, an unlisted session does not re-read the tree on every update.
    expect(taskChangesProjectTree({ ...child, workspaceMode: 'shared' }, [project])).toBe(false)
    const nested: Project = {
      ...project,
      taskChildren: [
        {
          taskId: 31,
          number: 31,
          title: child.title,
          status: 'in_progress',
          parentChatId: 1,
          chatId: 2,
          workspaceId: 9,
          providerId: null,
          modelId: null,
          updatedAt: 0,
        },
      ],
    }
    expect(taskChangesProjectTree({ ...child, workspaceMode: 'shared' }, [nested])).toBe(false)
    expect(taskChangesProjectTree({ ...child, workspaceMode: 'shared', status: 'in_review' }, [nested])).toBe(true)
  })
})

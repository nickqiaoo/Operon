import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const orchestrator = vi.hoisted(() => ({
  dispatchProjectTask: vi.fn(async (_taskId: number, _agentId: number): Promise<void> => undefined),
  projectOfTask: vi.fn((_task: { id: number }): string | null => null),
  wakeTaskChat: vi.fn(async (_executionChatId: number, _message: string): Promise<boolean> => true),
}))
vi.mock('../services/channel/agent-orchestrator.js', () => orchestrator)

import { SqliteStorage } from './sqlite.js'
import {
  SubtaskProposalError,
  confirmSubtaskProposal,
  dismissSubtaskProposal,
  initSubtaskReports,
  proposeSubtasks,
} from '../services/task-subtasks.js'
import type { SubtaskProposalMeta, Task } from '../types/task.js'

// Run under Electron's Node to match the native SQLite ABI.
let storage: SqliteStorage
let projectId: number
let lead: number
let builder: number
let parent: Task

beforeEach(() => {
  orchestrator.dispatchProjectTask.mockClear()
  orchestrator.wakeTaskChat.mockClear()
  storage = new SqliteStorage(':memory:')
  projectId = storage.createProject({ name: 'Subtasks', rootPath: '/tmp/subtasks-test' }).id
  lead = storage.createAgent({ name: 'lead', provider: 'claude', model: 'm' }).id
  builder = storage.createAgent({ name: 'builder', provider: 'codex', model: 'm' }).id
  const task = storage.taskCreate({ projectId, title: 'Parent', assignedAgentId: lead })
  const binding = storage.ensureScopedChat({
    agentId: lead,
    scopeKind: 'task',
    scopeKey: String(task.id),
    projectId,
    status: 'idle',
  })
  parent = storage.taskUpdate(task.id, { executionChatId: binding.id, status: 'in_progress' })!
})
afterEach(() => storage?.close())

const proposalOf = (activityId: number) =>
  storage.taskGetActivity(parent.id, activityId)!.meta as unknown as SubtaskProposalMeta

describe('sub-task proposals', () => {
  it('records what the agent was told and leaves the rest to the person', () => {
    expect(() => proposeSubtasks(storage, parent, builder, 'builder', [{ title: 'x', description: '' }])).toThrow(
      SubtaskProposalError,
    )

    const { activity, unknownAssignees } = proposeSubtasks(storage, parent, lead, 'lead', [
      { title: 'API', description: 'Build the API', assignee: '@builder', workspace: 'new' },
      { title: 'Docs', description: 'Write docs', assignee: 'nobody' },
    ])
    expect(unknownAssignees).toEqual(['nobody'])
    expect(proposalOf(activity.id)).toMatchObject({
      state: 'pending',
      items: [
        { title: 'API', assignedAgentId: builder, workspaceMode: 'new' },
        { title: 'Docs', assignedAgentId: null, workspaceMode: null },
      ],
    })
    expect(storage.taskGet(parent.id)?.status).toBe('needs_input')
    // One open proposal at a time.
    expect(() =>
      proposeSubtasks(storage, storage.taskGet(parent.id)!, lead, 'lead', [{ title: 'y', description: '' }]),
    ).toThrow(/already has a proposal/)
  })

  it('creates and dispatches each confirmed item where the person said, then tells the agent', async () => {
    const { activity } = proposeSubtasks(storage, parent, lead, 'lead', [{ title: 'API', description: 'Build it' }])
    const results = await confirmSubtaskProposal(
      storage,
      parent,
      activity.id,
      [
        { title: 'API', description: 'Build it', assignedAgentId: builder, workspaceMode: 'shared' },
        { title: 'Tests', description: '', assignedAgentId: lead, workspaceMode: 'new' },
      ],
      'You',
    )

    const children = storage.taskListChildren(parent.id)
    expect(children.map((c) => [c.title, c.assignedAgentId, c.workspaceMode])).toEqual([
      ['API', builder, 'shared'],
      ['Tests', lead, 'new'],
    ])
    expect(orchestrator.dispatchProjectTask.mock.calls.map((call) => call[0])).toEqual(children.map((c) => c.id))
    expect(proposalOf(activity.id)).toMatchObject({ state: 'confirmed', items: results })
    expect(orchestrator.wakeTaskChat).toHaveBeenCalledWith(
      parent.executionChatId,
      expect.stringContaining('shared workspace'),
    )
    await expect(
      confirmSubtaskProposal(
        storage,
        parent,
        activity.id,
        results.map((r) => ({
          title: r.title,
          description: r.description,
          assignedAgentId: r.assignedAgentId!,
          workspaceMode: r.workspaceMode!,
        })),
        'You',
      ),
    ).rejects.toThrow(/already confirmed/)
  })

  it('dismisses without creating anything', () => {
    const { activity } = proposeSubtasks(storage, parent, lead, 'lead', [{ title: 'API', description: '' }])
    dismissSubtaskProposal(storage, parent, activity.id, 'You')
    expect(proposalOf(activity.id).state).toBe('dismissed')
    expect(storage.taskListChildren(parent.id)).toEqual([])
    expect(orchestrator.wakeTaskChat).toHaveBeenCalledWith(parent.executionChatId, expect.stringContaining('dismissed'))
  })

  it('reports a sub-task reaching review to its parent', () => {
    initSubtaskReports(storage)
    const child = storage.taskCreate({ projectId, title: 'Child', parentTaskId: parent.id, assignedAgentId: builder })
    storage.taskUpdate(child.id, { status: 'in_progress' })
    expect(orchestrator.wakeTaskChat).not.toHaveBeenCalled()
    storage.taskAppendActivity(child.id, {
      kind: 'comment',
      actorType: 'agent',
      actorName: 'builder',
      body: 'Done: added the endpoint',
    })
    storage.taskUpdate(child.id, { status: 'in_review' })
    expect(orchestrator.wakeTaskChat).toHaveBeenCalledWith(
      parent.executionChatId,
      expect.stringContaining('added the endpoint'),
    )
    expect(storage.taskListActivity(parent.id).at(-1)?.meta).toMatchObject({ event: 'subtask.status', to: 'in_review' })
    // Done by a person: recorded on the parent, the agent is not woken for it.
    orchestrator.wakeTaskChat.mockClear()
    storage.taskUpdate(child.id, { status: 'done' }, { type: 'human', name: 'You' })
    expect(orchestrator.wakeTaskChat).not.toHaveBeenCalled()
    expect(storage.taskListActivity(parent.id).at(-1)?.meta).toMatchObject({ event: 'subtask.status', to: 'done' })
  })
})

describe('a change to the shared description', () => {
  const session = (task: Task) => {
    const binding = storage.ensureScopedChat({
      agentId: builder,
      scopeKind: 'task',
      scopeKey: String(task.id),
      projectId,
      status: 'idle',
    })
    return storage.taskUpdate(task.id, { executionChatId: binding.id, status: 'in_progress' })!
  }
  const child = (title: string) =>
    storage.taskCreate({ projectId, title, parentTaskId: parent.id, assignedAgentId: builder })
  const woken = () => orchestrator.wakeTaskChat.mock.calls.map(([chatId]) => chatId)

  it('reaches the sub-tasks at work, and nobody else', () => {
    const working = session(child('Working'))
    const approving = session(child('Waiting for an approval'))
    storage.taskUpdate(approving.id, { status: 'needs_input' }, { type: 'system', name: 'Pending input' })
    const asking = session(child('Asked the user'))
    storage.taskUpdate(asking.id, { status: 'needs_input' }, { type: 'agent', id: builder, name: 'builder' })
    const reviewed = session(child('In review'))
    storage.taskUpdate(reviewed.id, { status: 'in_review' })
    child('Not started')
    initSubtaskReports(storage)

    storage.taskUpdate(parent.id, { title: 'Renamed' })
    expect(woken()).toEqual([])
    storage.taskUpdate(parent.id, { description: 'Prices are in cents.' })
    expect(woken().sort()).toEqual([working.executionChatId, approving.executionChatId].sort())
    expect(orchestrator.wakeTaskChat.mock.calls[0][1]).toContain(`parent task #${parent.number} changed`)
  })

  it('is left to the spec for its tickets', () => {
    storage.specRunCreate({ taskId: parent.id, stage: 'building', config: {} } as unknown as Parameters<
      SqliteStorage['specRunCreate']
    >[0])
    session(child('Ticket'))
    initSubtaskReports(storage)
    storage.taskUpdate(parent.id, { description: 'Changed' })
    expect(woken()).toEqual([])
  })
})

describe('shared workspace mode', () => {
  it('is stored on the task, and a shared task does not own its workspace', () => {
    const ws = storage.createWorkspace(projectId, {
      name: 'main',
      branchName: 'main',
      worktreePath: '/tmp/subtasks-test',
    })
    const shared = storage.taskCreate({ projectId, title: 'Shared', workspaceMode: 'shared' })
    expect(shared.workspaceMode).toBe('shared')
    storage.taskUpdate(shared.id, { workspaceId: ws.id })
    expect(storage.taskGetByWorkspace(ws.id)).toBeNull()
    expect(storage.taskCreate({ projectId, title: 'Own' }).workspaceMode).toBe('new')
  })
})

describe('sub-task sessions in the project tree', () => {
  it('lists a sub-task session under its parent task session, and files its worktree under that chat', async () => {
    const { projectRoutes } = await import('../routes/project.js')
    const parentChat = parent.executionChatId!
    storage.updateScopedChat(parent.executionChatId!, { firstStartedAt: parentChat })
    const child = storage.taskCreate({ projectId, title: 'API', parentTaskId: parent.id, assignedAgentId: builder })
    const ws = storage.createWorkspace(projectId, {
      name: 'builder · task #2',
      branchName: 'operon/2',
      worktreePath: '/tmp/subtasks-test-2',
    })
    storage.setWorkspaceOriginChat(ws.id, parentChat)
    const binding = storage.ensureScopedChat({
      agentId: builder,
      scopeKind: 'task',
      scopeKey: String(child.id),
      projectId,
      status: 'idle',
    })
    const childChat = binding.id
    storage.updateScopedChat(binding.id, { firstStartedAt: Date.now(), workspaceId: ws.id })
    storage.taskUpdate(child.id, { executionChatId: binding.id, workspaceId: ws.id, status: 'in_progress' })

    const res = await projectRoutes(storage).request('/?include=workspaces')
    const { projects } = (await res.json()) as {
      projects: Array<{
        id: number
        taskChildren: unknown[]
        workspaces: Array<{ id: number; originChatId: number | null }>
      }>
    }
    const project = projects.find((p) => p.id === projectId)!
    expect(project.taskChildren).toEqual([
      expect.objectContaining({
        taskId: child.id,
        parentChatId: parentChat,
        chatId: childChat,
        workspaceId: ws.id,
        status: 'in_progress',
      }),
    ])
    expect(project.workspaces.find((w) => w.id === ws.id)?.originChatId).toBe(parentChat)
  })
})

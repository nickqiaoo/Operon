import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestApp, type TestApp } from './helpers/make-app.js'
import { AgentInbox } from '../src/storage/agent-inbox.js'
import { recoverTaskInbox } from '../src/services/channel/agent-orchestrator.js'
import { commentOnTaskAsHuman } from '../src/services/task-human-actions.js'
import { isChatTurnBusy } from '../src/services/ai/chat-turn-lifecycle.js'
import { shutdown } from '../src/services/ai/state.js'

let app: TestApp
beforeEach(async () => {
  app = await makeTestApp()
})
afterEach(async () => {
  await shutdown()
  app.storage.close()
  app.cleanup()
})

function setup() {
  const s = app.storage
  const projectId = s.getWorkspace(app.workspaceId)!.projectId
  const agent = s.createAgent({ name: 'Builder', provider: 'fake', model: 'fake-1' })
  const task = s.taskCreate({ projectId, title: 'Build', assignedAgentId: agent.id })
  const chat = s.ensureScopedChat({
    agentId: agent.id,
    scopeKind: 'task',
    scopeKey: String(task.id),
    scopeDisplayName: 'Build',
    channelKind: 'channel',
    projectId,
    workspaceId: app.workspaceId,
    status: 'offline',
    agentSessionId: 'builder',
  })
  const active = s.taskUpdate(task.id, { executionChatId: chat.id, workspaceId: app.workspaceId })!
  const state = () => s.getDatabase().prepare("SELECT state FROM agent_inbox WHERE policy='task'").pluck().all()
  return { s, task: active, chat, state }
}

it('commits a comment and its pending delivery together, without redirecting it on reassignment', async () => {
  const { s, task, chat, state } = setup()
  const result = commentOnTaskAsHuman(s, task, 'first')
  expect(result.woke).toBe(true)
  expect(state()).toEqual(['pending'])
  const other = s.createAgent({ name: 'New', provider: 'fake', model: 'fake-1' })
  s.taskUpdate(task.id, { assignedAgentId: other.id, executionChatId: null })
  recoverTaskInbox(s.coordinators)
  await vi.waitFor(() => expect(state()).toEqual(['cancelled']))
  // Let the asynchronous session teardown finish before closing its database.
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(s.getChatEntry(chat.id)?.messages).toHaveLength(0)
})

it('rolls back the comment when the inbox write fails', () => {
  const { s, task } = setup()
  s.getDatabase().exec(
    "CREATE TRIGGER refuse_delivery BEFORE INSERT ON agent_inbox BEGIN SELECT RAISE(ABORT,'full'); END",
  )
  expect(() => commentOnTaskAsHuman(s, task, 'rollback')).toThrow('full')
  expect(s.taskListActivity(task.id).some((a) => a.body === 'rollback')).toBe(false)
})

it('resumes a queued task with the original scope exactly once', async () => {
  const { s, chat, state } = setup()
  new AgentInbox(s.getDatabase()).enqueue('task', chat.id, 'task/comment/1', { notification: 'hello', files: [] })
  recoverTaskInbox(s.coordinators)
  await vi.waitFor(
    () => {
      expect(state()).toEqual(['done'])
      expect(isChatTurnBusy(chat.id)).toBe(false)
    },
    { timeout: 5000 },
  )
  recoverTaskInbox(s.coordinators)
  expect(s.getChatEntry(chat.id)?.messages.filter((m) => m.role === 'user')).toHaveLength(1)
})

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  turns: [] as { chatId: number; text: string }[],
  failStart: false,
  viewed: false,
}))

vi.mock('./local-identity.js', async (original) => ({
  ...(await original<typeof import('./local-identity.js')>()),
  selfNodeId: () => 'studio',
}))
vi.mock('./ai/providers.js', async (original) => ({
  ...(await original<typeof import('./ai/providers.js')>()),
  getProviders: () => [
    { id: 'codex', label: 'Codex', logo: '', available: true },
    { id: 'grok', label: 'Grok', logo: '', available: false },
  ],
}))
// Never the real one: it reaches the user's phone.
vi.mock('./push-relay.js', () => ({ relayPush: vi.fn() }))
vi.mock('./notification-service.js', async (original) => ({
  ...(await original<typeof import('./notification-service.js')>()),
  notifyTaskStatusChange: vi.fn(),
}))
vi.mock('./chat-viewers.js', async (original) => ({
  ...(await original<typeof import('./chat-viewers.js')>()),
  isChatBeingViewed: () => host.viewed,
}))
vi.mock('./ai/chat-flow.js', async (original) => {
  const lifecycle = await import('./ai/chat-turn-lifecycle.js')
  return {
    ...(await original<typeof import('./ai/chat-flow.js')>()),
    runChatTurn: vi.fn(
      async (
        payload: { chatId: number; requestId: string; messages: UIMessage[] },
        options: { beforeSend?: () => void },
      ) => {
        if (host.failStart) throw new Error('codex is not signed in')
        lifecycle.beginChatTurn(payload.chatId, payload.requestId)
        options.beforeSend?.()
        host.turns.push({
          chatId: payload.chatId,
          text: payload.messages[0].parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
        })
        lifecycle.emitChatTurnStarted(payload as Parameters<typeof lifecycle.emitChatTurnStarted>[0])
      },
    ),
  }
})
vi.mock('./external-agent.js', async (original) => {
  const lifecycle = await import('./ai/chat-turn-lifecycle.js')
  return {
    ...(await original<typeof import('./external-agent.js')>()),
    resolveAgentConfig: async (config: { model: string; effort?: string; modeId?: string }) => ({
      modelId: config.model,
      effort: config.effort,
      modeId: config.modeId ?? 'approveForMe',
    }),
    startExternalChat: vi.fn(async (_owner: unknown, chatId: number, _agentId: string, text: string) => {
      const turnId = 'thread-' + chatId
      lifecycle.beginChatTurn(chatId, turnId)
      host.turns.push({ chatId, text })
      lifecycle.emitChatTurnStarted({ chatId } as Parameters<typeof lifecycle.emitChatTurnStarted>[0])
      return { turn_id: turnId }
    }),
  }
})

import { SqliteStorage } from '../storage/sqlite.js'
import type { CreateTaskInput, Task } from '../types/task.js'
import { beginChatTurn, emitChatTurnFinished, getChatTurnStatus, listBusyChats } from './ai/chat-turn-lifecycle.js'
import { initAiService } from './ai/state.js'
import { dispatchProjectTask, initOrchestrator } from './channel/agent-orchestrator.js'
import { notifyTaskStatusChange } from './notification-service.js'
import { coordinatorDirectory, prepareCoordinatorTurn } from './coordinator/runtime.js'
import { dispatchTaskConversation, initTaskConversations, lastReply } from './task-conversation.js'
import { withTaskExecution } from './task-execution.js'
import { commentOnTaskAsHuman, updateTaskAsHuman } from './task-human-actions.js'

// Run under Electron's Node to match the native SQLite ABI.
const codex = { providerId: 'codex', model: 'gpt-6', effort: 'high' }
const logicalProjectId = randomUUID()
let home: string
let repo: string
let storage: SqliteStorage
let projectId: number
let mainWorkspace: number
let main: number
let stop: () => void

const card = (input: Partial<CreateTaskInput> = {}) =>
  storage.taskCreate({ projectId, title: 'Fix prices', description: 'Round them once.', ...input })
const link = (task: Task) =>
  storage.coordinators.link('studio', logicalProjectId, { nodeId: 'studio', kind: 'task', id: task.id }, randomUUID())
const read = (task: Task) => storage.taskGet(task.id)!
const comments = (task: Task) => storage.taskListActivity(task.id).filter((a) => a.kind === 'comment')
const reply = (text: string): UIMessage => ({ id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text }] })
const end = (
  task: Task,
  event: { status: 'completed' | 'failed' | 'cancelled'; message?: UIMessage; error?: string },
) => {
  const chatId = read(task).executionChatId!
  emitChatTurnFinished({ chatId, turnId: getChatTurnStatus(chatId).turnId!, ...event })
}

beforeEach(() => {
  home = mkdtempSync(join(realpathSync(tmpdir()), 'task-conversation-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('HOME', home)
  repo = join(home, 'shop')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' })
  git('init', '-qb', 'main', repo)
  writeFileSync(join(repo, 'README.md'), '# Shop\n')
  git('-C', repo, 'add', '.')
  git('-C', repo, 'commit', '-qm', 'init')
  storage = new SqliteStorage(':memory:')
  initAiService(storage)
  initOrchestrator(storage)
  projectId = storage.createProject({ name: 'shop', rootPath: repo }).id
  mainWorkspace = storage.createWorkspace(projectId, { name: 'main', branchName: 'main', worktreePath: repo }).id
  main = storage.coordinators.create('studio', { logicalProjectId, name: 'Shop', providerId: 'codex', model: 'gpt-6' })
    .coordinatorRef.chatId
  stop = initTaskConversations(storage.coordinators)
})
afterEach(() => {
  stop()
  for (const chatId of listBusyChats())
    emitChatTurnFinished({ chatId, turnId: getChatTurnStatus(chatId).turnId!, status: 'cancelled' })
  Object.assign(host, { turns: [], failStart: false, viewed: false })
  vi.mocked(notifyTaskStatusChange).mockClear()
  storage.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('dispatching a card that is on no Project', () => {
  it('starts an ordinary conversation in a worktree of the card, with the whole card as its first message', async () => {
    const parent = card({ title: 'Checkout', description: 'Prices are in cents.' })
    const sibling = card({ title: 'Receipts', parentTaskId: parent.id })
    const task = card({ parentTaskId: parent.id })
    await dispatchTaskConversation(task.id, codex)

    const started = read(task)
    const workspace = storage.getWorkspace(started.workspaceId!)!
    const chat = storage.getChatMeta(started.executionChatId!)!
    expect(started).toMatchObject({
      status: 'in_progress',
      assignedAgentId: null,
      workspaceMode: 'new',
      branchName: workspace.branchName,
    })
    expect(existsSync(join(workspace.worktreePath, 'README.md'))).toBe(true)
    expect(chat).toMatchObject({
      providerId: 'codex',
      model: 'gpt-6',
      thinkingLevel: 'high',
      workspaceId: workspace.id,
      title: `#${task.number} Fix prices`,
    })
    // Nothing makes it a thread of a Project or a Bot's session.
    expect(chat.metadata?.externalAgent).toBeUndefined()
    expect(storage.getChatScope(started.executionChatId!)).toBeNull()
    const [turn] = host.turns
    expect(turn.chatId).toBe(started.executionChatId)
    for (const text of [
      'Round them once.',
      'Prices are in cents.',
      `#${sibling.number} Receipts`,
      workspace.branchName,
    ])
      expect(turn.text).toContain(text)
    expect(withTaskExecution(storage, started)).toMatchObject({
      conversation: { providerId: 'codex', model: 'gpt-6', logicalProjectId: null },
      executionStatus: 'active',
    })
  })

  it.each([false, true])(
    "runs in the agent's auto-approval tier, or in the mode that was picked (project: %s)",
    async (onProject) => {
      const task = card()
      if (onProject) link(task)
      const mode = () => [
        storage.getChatMeta(read(task).executionChatId!)?.metadata?.modeId,
        withTaskExecution(storage, read(task)).conversation?.modeId,
      ]
      await dispatchTaskConversation(task.id, codex)
      expect(mode()).toEqual(['approveForMe', 'approveForMe'])
      end(task, { status: 'completed', message: reply('Done.') })
      await dispatchTaskConversation(task.id, { ...codex, modeId: 'plan' })
      expect(mode()).toEqual(['plan', 'plan'])
    },
  )

  it('works in the shared workspace when that is chosen, and leaves its branch out of Done', async () => {
    const task = card()
    await dispatchTaskConversation(task.id, { ...codex, workspaceMode: 'shared', workspaceId: mainWorkspace })
    expect(read(task)).toMatchObject({ workspaceMode: 'shared', workspaceId: mainWorkspace, branchName: null })
    expect(host.turns[0].text).toContain('shared workspace "main"')
  })

  it('refuses a card that is still being worked on, and gives it a new conversation in the same worktree afterwards', async () => {
    const task = card()
    await dispatchTaskConversation(task.id, codex)
    const first = read(task)
    await expect(dispatchTaskConversation(task.id, codex)).rejects.toMatchObject({ code: 'task_running', status: 409 })
    end(task, { status: 'completed', message: reply('Done.') })
    await dispatchTaskConversation(task.id, codex)
    const second = read(task)
    expect(second.executionChatId).not.toBe(first.executionChatId)
    expect(second.workspaceId).toBe(first.workspaceId)
    expect(storage.getChatMeta(first.executionChatId!)).toBeTruthy()
    // What was said on the card so far comes along.
    expect(host.turns[1].text).toContain('- Codex: Done.')
  })

  it('refuses an agent this machine does not have, before touching the card', async () => {
    const task = card()
    await expect(dispatchTaskConversation(task.id, { providerId: 'grok', model: 'x' })).rejects.toMatchObject({
      code: 'provider_unavailable',
    })
    expect(read(task)).toMatchObject({ status: 'todo', executionChatId: null })
    expect(storage.listWorkspaces(projectId)).toHaveLength(1)
  })

  it('says so on the card when the conversation could not be started', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    host.failStart = true
    const task = card()
    await dispatchTaskConversation(task.id, codex)
    expect(read(task).status).toBe('needs_input')
    expect(comments(task)).toEqual([
      expect.objectContaining({ actorType: 'system', body: 'The conversation could not be started.' }),
    ])
  })
})

describe('dispatching a card that is on a Project', () => {
  it('starts a thread of that Project, for its sub-tasks too', async () => {
    const parent = card({ title: 'Checkout', description: 'Prices are in cents.' })
    link(parent)
    const rules = '- Never touch the billing tables.'
    writeFileSync(join(coordinatorDirectory({ kind: 'project', logicalProjectId }), 'rules.md'), rules)
    const task = card({ parentTaskId: parent.id })
    await dispatchTaskConversation(task.id, codex)
    const chatId = read(task).executionChatId!
    expect(
      prepareCoordinatorTurn(storage.coordinators, { chatId, messages: [] }, storage.getChatMeta(chatId)!)?.sections[
        'rules.md'
      ],
    ).toContain(rules)
    expect(storage.getChatMeta(chatId)?.metadata?.externalAgent).toMatchObject({
      parentChatId: main,
      description: `#${task.number} Fix prices`,
    })
    expect(storage.coordinators.get('studio', logicalProjectId).links).toContainEqual(
      expect.objectContaining({ target: { nodeId: 'studio', kind: 'chat', id: chatId }, origin: 'dispatched' }),
    )
    expect(host.turns[0]).toMatchObject({ chatId, text: expect.stringContaining('Prices are in cents.') })
    expect(withTaskExecution(storage, read(task))).toMatchObject({
      project: { logicalProjectId, name: 'Shop' },
      conversation: { chatId, logicalProjectId },
      executionStatus: 'active',
    })

    end(task, { status: 'completed', message: reply('Rounded once.') })
    expect(read(task).status).toBe('in_review')
    expect(comments(task).at(-1)).toMatchObject({ actorName: 'Codex', body: 'Rounded once.' })
  })

  it('is put on the Project the form names, and taken off again when nothing could start', async () => {
    const onProject = (task: Task) => storage.coordinators.projectOfTask('studio', read(task))?.logicalProjectId
    const task = card()
    await expect(
      dispatchTaskConversation(task.id, { ...codex, providerId: 'grok', logicalProjectId }),
    ).rejects.toThrow()
    expect(onProject(task)).toBeUndefined()
    await expect(dispatchTaskConversation(task.id, { ...codex, logicalProjectId: randomUUID() })).rejects.toThrow()
    expect(read(task)).toMatchObject({ status: 'todo', executionChatId: null })

    await dispatchTaskConversation(task.id, { ...codex, logicalProjectId })
    expect(onProject(task)).toBe(logicalProjectId)
    expect(storage.getChatMeta(read(task).executionChatId!)?.metadata?.externalAgent).toMatchObject({
      parentChatId: main,
    })
    // One Project per card.
    end(task, { status: 'completed', message: reply('Done.') })
    const other = randomUUID()
    storage.coordinators.create('studio', {
      logicalProjectId: other,
      name: 'Other',
      providerId: 'codex',
      model: 'gpt-6',
    })
    await expect(dispatchTaskConversation(task.id, { ...codex, logicalProjectId: other })).rejects.toThrow(
      'already on Shop',
    )
  })

  it('does not go to a Bot, by assigning or by dispatching', async () => {
    const bot = storage.createAgent({ name: 'Alex', provider: 'codex', model: 'gpt-6' })
    const parent = card()
    link(parent)
    const task = card({ parentTaskId: parent.id })
    await expect(dispatchProjectTask(task.id, bot.id)).rejects.toThrow('Shop')
    expect(await updateTaskAsHuman(storage, task, { assignedAgentId: bot.id }, 'You')).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(read(task)).toMatchObject({ assignedAgentId: null, executionChatId: null })
  })
})

describe('the card follows its conversation', () => {
  const dispatched = async () => {
    const task = card()
    await dispatchTaskConversation(task.id, codex)
    return task
  }

  it('is in review with the reply posted once a turn ends', async () => {
    const task = await dispatched()
    end(task, {
      status: 'completed',
      message: {
        id: 'a',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'Let me look.' },
          { type: 'dynamic-tool', toolName: 'Read', toolCallId: '1', state: 'output-available', input: {}, output: '' },
          { type: 'text', text: 'Rounded once. Tests pass.' },
        ],
      },
    })
    expect(read(task).status).toBe('in_review')
    expect(comments(task).map((a) => [a.actorType, a.actorName, a.body])).toEqual([
      ['agent', 'Codex', 'Rounded once. Tests pass.'],
    ])
    expect(notifyTaskStatusChange).toHaveBeenCalledWith(storage, expect.anything(), 'in_review', 'in_progress')
  })

  it('notifies nobody who is looking at the conversation', async () => {
    const task = await dispatched()
    host.viewed = true
    end(task, { status: 'completed', message: reply('Done.') })
    expect(read(task).status).toBe('in_review')
    expect(notifyTaskStatusChange).not.toHaveBeenCalled()
  })

  it('asks for the person when a turn fails, with the reason, or is stopped', async () => {
    const failed = await dispatched()
    end(failed, { status: 'failed', error: 'Out of credits' })
    expect(read(failed).status).toBe('needs_input')
    expect(comments(failed).at(-1)).toMatchObject({ actorType: 'system', body: 'Out of credits' })
    const stopped = await dispatched()
    end(stopped, { status: 'cancelled' })
    expect(read(stopped).status).toBe('needs_input')
    expect(comments(stopped)).toEqual([])
  })

  it('waits for the newest turn when an older one winds down after it', async () => {
    const task = await dispatched()
    const chatId = read(task).executionChatId!
    const older = getChatTurnStatus(chatId).turnId!
    beginChatTurn(chatId, 'newer', { admission: 'force' })
    emitChatTurnFinished({ chatId, turnId: older, status: 'cancelled' })
    expect(read(task).status).toBe('in_progress')
    emitChatTurnFinished({ chatId, turnId: 'newer', status: 'completed', message: reply('Done.') })
    expect(read(task).status).toBe('in_review')
  })

  it('takes a comment into the same conversation and goes back to work', async () => {
    const task = await dispatched()
    end(task, { status: 'completed', message: reply('Done.') })
    expect(commentOnTaskAsHuman(storage, read(task), 'Also the refunds').woke).toBe(true)
    await vi.waitFor(() => expect(host.turns).toHaveLength(2))
    expect(host.turns[1]).toEqual({
      chatId: read(task).executionChatId,
      text: expect.stringContaining('Also the refunds'),
    })
    expect(read(task).status).toBe('in_progress')
  })

  it.each(['done', 'cancelled'] as const)('stays %s when the conversation goes on', async (status) => {
    const task = await dispatched()
    end(task, { status: 'completed', message: reply('Done.') })
    storage.taskUpdate(task.id, { status })
    commentOnTaskAsHuman(storage, read(task), 'What did you change?')
    await vi.waitFor(() => expect(host.turns).toHaveLength(2))
    expect(read(task).status).toBe(status)
    end(task, { status: 'completed', message: reply('Only the rounding.') })
    expect(read(task).status).toBe(status)
  })

  it('leaves the card alone once another conversation has it', async () => {
    const task = await dispatched()
    const first = read(task).executionChatId!
    end(task, { status: 'completed', message: reply('Done.') })
    await dispatchTaskConversation(task.id, codex)
    beginChatTurn(first, 'again')
    emitChatTurnFinished({ chatId: first, turnId: 'again', status: 'failed', error: 'x' })
    expect(read(task).status).toBe('in_progress')
  })
})

describe('after a restart', () => {
  it('asks about the cards whose turn died, not the ones a person or a queued message keeps going', async () => {
    const interrupted = card()
    const byHand = card()
    for (const task of [interrupted, byHand]) {
      await dispatchTaskConversation(task.id, codex)
      const chatId = read(task).executionChatId!
      stop()
      emitChatTurnFinished({ chatId, turnId: getChatTurnStatus(chatId).turnId!, status: 'cancelled' })
      expect(read(task).status).toBe('in_progress')
    }
    storage.taskUpdate(byHand.id, { status: 'todo' }, { type: 'human', name: 'You' })
    storage.taskUpdate(byHand.id, { status: 'in_progress' }, { type: 'human', name: 'You' })
    stop = initTaskConversations(storage.coordinators)
    expect(read(interrupted).status).toBe('needs_input')
    expect(comments(interrupted).at(-1)?.body).toContain('Operon restarted')
    expect(read(byHand).status).toBe('in_progress')
  })
})

describe('lastReply', () => {
  it('is what was said after the last tool call, and cut when very long', () => {
    expect(lastReply(undefined)).toBe('')
    expect(lastReply(reply('x'.repeat(30_000)))).toHaveLength(20_001)
  })
})

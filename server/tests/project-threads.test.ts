import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogicalProject } from '@shared/coordinators'
import { threadMessageOf } from '@shared/thread-message'
import { buildProjectThreadsMcpServer } from '../src/routes/project-threads-mcp.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import { waitForChatTurnIdle } from '../src/services/ai/chat-turn-lifecycle.js'
import { observePendingInputPart, clearPendingApprovals } from '../src/services/ai/chat-pending-input.js'
import { CoordinatorService } from '../src/services/coordinator/service.js'
import { coordinatorInbox } from '../src/services/coordinator/lifecycle.js'
import { sendThreadMessage } from '../src/services/coordinator/thread-messages.js'
import { projectThread } from '../src/services/coordinator/thread-peers.js'
import { enqueueDirect, recoverDirect, type PeerSend } from '../src/services/direct-messages.js'
import { allocateExternalChat } from '../src/services/external-agent.js'
import { makeTestApp, registerFakeScript, type TestApp } from './helpers/make-app.js'

vi.mock('../src/services/ai/rewind.js', async (original) => ({
  ...(await original<typeof import('../src/services/ai/rewind.js')>()),
  captureCheckpointIfNeeded: async () => undefined,
  captureTurnEndSnapshot: async () => {},
}))
vi.mock('../src/services/local-identity.js', async (original) => ({
  ...(await original<typeof import('../src/services/local-identity.js')>()),
  selfNodeId: () => 'studio',
}))
// Never the real one: it reaches the user's phone.
vi.mock('../src/services/push-relay.js', () => ({ relayPush: vi.fn() }))

const provider = { providerId: 'fake', model: 'fake-1' }
let app: TestApp
let home: string
let project: LogicalProject
let main: number
/** What each turn was given, and what it answers: nothing unless a test says otherwise. */
let heard: string[]
let answer: (input: string) => string | Promise<string>
let hold: Promise<void> | undefined

const store = () => app.storage.coordinators
const post = (path: string, input: object) =>
  app.request('/api/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
const say = async (chatId: number, text: string) =>
  (
    await post('ai/chat', {
      chatId,
      ...provider,
      workspaceId: app.workspaceId,
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
    })
  ).text()
const messages = (chatId: number) => (app.storage.getChatEntry(chatId)?.messages ?? []) as UIMessage[]
const reports = () =>
  app.storage.coordinators.db
    .prepare("SELECT count(*) FROM agent_inbox WHERE policy='background' AND recipient_chat_id=?")
    .pluck()
    .get(main) as number
const linkOf = (chatId: number) => projectThread(store(), chatId)!.linkId

const started = () => vi.waitFor(() => expect(heard).toHaveLength(1), { timeout: 10_000, interval: 20 })

function manual(title: string) {
  const id = app.storage.createChat({
    tp: 'chat',
    title,
    ...provider,
    workspaceId: app.workspaceId,
    updatedAt: Date.now(),
  })
  store().link('studio', project.logicalProjectId, { nodeId: 'studio', kind: 'chat', id }, randomUUID())
  return id
}
function dispatched(description: string) {
  const { chatId } = allocateExternalChat(app.storage, {
    providerId: 'fake',
    workspaceId: app.workspaceId,
    binding: { parentChatId: main, operationId: randomUUID(), description, model: 'fake-1' },
  })
  store().link(
    'studio',
    project.logicalProjectId,
    { nodeId: 'studio', kind: 'chat', id: chatId },
    randomUUID(),
    'dispatched',
  )
  return chatId
}
async function client(chatId: number) {
  const [host, peer] = InMemoryTransport.createLinkedPair()
  const mcp = new Client({ name: 'thread', version: '1' })
  await buildProjectThreadsMcpServer(store(), chatId).connect(host)
  await mcp.connect(peer)
  return {
    tools: async () => (await mcp.listTools()).tools.map((tool) => tool.name),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await mcp.callTool({ name, arguments: args })
      const text = (result.content as { text: string }[])[0].text
      return result.isError ? { error: text } : (JSON.parse(text) as Record<string, unknown>)
    },
  }
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'project-threads-'))
  vi.stubEnv('OPERON_HOME', home)
  app = await makeTestApp()
  heard = []
  answer = () => ''
  hold = undefined
  registerFakeScript('thread', async function* ({ session }) {
    heard.push(session.userMessage)
    yield { type: 'start' }
    yield { type: 'reasoning-start', id: 'why' }
    yield { type: 'reasoning-delta', id: 'why', text: 'thinking' }
    yield { type: 'reasoning-end', id: 'why' }
    if (hold) await hold
    const text = await answer(session.userMessage)
    if (text) {
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text }
      yield { type: 'text-end', id: 'text' }
    }
    yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  })
  const created = await post('logical-projects', {
    logicalProjectId: randomUUID(),
    name: 'Shop',
    ...provider,
    repositories: [{ kind: 'repository', nodeId: 'studio', id: app.storage.getWorkspace(app.workspaceId)!.projectId }],
  })
  project = await created.json()
  main = project.coordinatorRef.chatId
  // Reports are counted, not delivered.
  vi.spyOn(coordinatorInbox(store())!, 'drain').mockResolvedValue()
})
afterEach(async () => {
  await shutdown()
  app?.cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('who a thread can reach', () => {
  it('sees the other threads of its project, however they joined, and nobody else', async () => {
    const a = manual('Settings page')
    const b = dispatched('User API')
    app.storage.createChat({
      tp: 'chat',
      title: 'Elsewhere',
      ...provider,
      workspaceId: app.workspaceId,
      updatedAt: Date.now(),
    })
    const { call, tools } = await client(a)
    expect(await tools()).toEqual([
      'project_task_list',
      'project_task_get',
      'project_thread_list',
      'project_thread_send',
    ])
    expect(await call('project_thread_list')).toEqual({
      threads: [
        {
          thread_id: linkOf(b),
          title: 'User API',
          agent: expect.any(String),
          state: 'idle',
          branch: 'main',
          directory: app.workspaceCwd,
        },
      ],
    })
    expect(await (await client(b)).call('project_thread_list')).toMatchObject({ threads: [{ title: 'Settings page' }] })
  })

  it('gives nothing to chats that are not threads of a project', async () => {
    const plain = app.storage.createChat({ tp: 'chat', title: 'Plain', ...provider, updatedAt: Date.now() })
    const webhook = allocateExternalChat(app.storage, {
      providerId: 'fake',
      binding: {
        parentChatId: main,
        operationId: randomUUID(),
        description: 'Hook',
        model: 'fake-1',
        trigger: true,
      },
    }).chatId
    store().link(
      'studio',
      project.logicalProjectId,
      { nodeId: 'studio', kind: 'chat', id: webhook },
      randomUUID(),
      'dispatched',
    )
    for (const id of [plain, webhook, main]) {
      const { tools, call } = await client(id)
      expect(await tools()).toEqual([])
      expect(await call('project_thread_list')).toEqual({ error: expect.stringContaining('not a thread') })
    }
    // OpenCode lists without saying who asks.
    expect(await (await client(0)).tools()).toHaveLength(4)
    expect(await (await client(manual('A'))).call('project_thread_list')).toEqual({ threads: [] })
  })

  it('lets a helper a thread started read the board, and nothing else', async () => {
    const repositoryId = app.storage.getWorkspace(app.workspaceId)!.projectId
    const card = store().createTask(
      'studio',
      project.logicalProjectId,
      { operationId: randomUUID(), repositoryId, title: 'API', description: 'API details' },
      'agent',
    ).taskId
    const helper = (parentChatId: number) =>
      allocateExternalChat(app.storage, {
        providerId: 'fake',
        workspaceId: app.workspaceId,
        binding: { parentChatId, description: 'Review', model: 'fake-1' },
      }).chatId
    const a = manual('API')
    const reviewer = helper(a)
    const { tools, call } = await client(reviewer)
    expect(await tools()).toEqual(['project_task_list', 'project_task_get'])
    expect(await call('project_task_get', { task_id: card })).toMatchObject({ description: 'API details' })
    expect(await call('project_thread_list')).toEqual({ error: expect.stringContaining('not a thread') })
    expect(await call('project_thread_send', { thread_id: linkOf(manual('B')), message: 'hi' })).toEqual({
      error: expect.stringContaining('not a thread'),
    })
    // Not a helper's helper, nor one of a chat outside the project.
    const plain = app.storage.createChat({ tp: 'chat', title: 'Plain', ...provider, updatedAt: Date.now() })
    for (const id of [helper(reviewer), helper(plain)]) expect(await (await client(id)).tools()).toEqual([])
    // It loses the board with the thread that started it.
    store().unlink('studio', project.logicalProjectId, linkOf(a))
    expect(await tools()).toEqual([])
  })

  it('stops reaching a thread that left the project', async () => {
    const a = manual('A')
    const b = manual('B')
    const link = linkOf(b)
    store().unlink('studio', project.logicalProjectId, link)
    await expect(sendThreadMessage(store(), a, link, 'hi')).rejects.toThrow('No such thread')
    expect(heard).toEqual([])
  })

  it('shows which thread works on each card', async () => {
    const repositoryId = app.storage.getWorkspace(app.workspaceId)!.projectId
    const make = (title: string, parentTaskId?: number) =>
      store().createTask(
        'studio',
        project.logicalProjectId,
        { operationId: randomUUID(), repositoryId, title, description: title + ' details', parentTaskId },
        'agent',
      ).taskId
    const parent = make('Checkout')
    const [api, page, later] = ['API', 'Page', 'Later'].map((title) => make(title, parent))
    const a = dispatched('Page')
    const b = dispatched('API')
    app.storage.taskUpdate(page, { executionChatId: a }, { type: 'system', name: 'test' })
    app.storage.taskUpdate(api, { executionChatId: b }, { type: 'system', name: 'test' })
    const { call } = await client(a)
    const { tasks } = (await call('project_task_list')) as { tasks: Record<string, unknown>[] }
    const card = (id: number) => tasks.find((task) => task.task_id === id)
    expect(card(api)).toMatchObject({ title: 'API', parent_task_id: parent, thread_id: linkOf(b) })
    expect(card(page)).toMatchObject({ yours: true })
    expect(card(page)).not.toHaveProperty('thread_id')
    expect(card(later)).not.toHaveProperty('thread_id')
    expect(await call('project_task_get', { task_id: api })).toMatchObject({
      description: 'API details',
      parent: { title: 'Checkout', description: 'Checkout details' },
    })
    const outside = app.storage.taskCreate({ projectId: repositoryId, title: 'Not on it' }).id
    expect(await call('project_task_get', { task_id: outside })).toEqual({
      error: expect.stringContaining('No such card'),
    })
  })
})

describe('sending', () => {
  it('wakes an idle thread with a message that says who it is from', async () => {
    const a = manual('Settings page')
    const b = dispatched('User API')
    expect(await sendThreadMessage(store(), a, linkOf(b), 'Why two calls?')).toEqual({
      sent: true,
      to: 'User API',
      delivery: 'started',
    })
    await waitForChatTurnIdle(b)
    expect(heard).toHaveLength(1)
    expect(heard[0]).toContain(
      `<project-thread-message from="Settings page" thread-id="${linkOf(a)}" branch="main">\nWhy two calls?\n</project-thread-message>`,
    )
    expect(threadMessageOf(messages(b)[0])).toEqual({ fromChatId: a, linkId: linkOf(a), title: 'Settings page' })
    expect(messages(a)).toEqual([])
  })

  it('reaches a running thread in its current turn, once', async () => {
    const a = manual('A')
    const b = dispatched('B')
    let release = () => {}
    hold = new Promise((resolve) => {
      release = resolve
    })
    const turn = say(b, 'Build it')
    await started()
    expect(await sendThreadMessage(store(), a, linkOf(b), 'Quick question')).toMatchObject({
      sent: true,
      delivery: 'injected',
    })
    release()
    await turn
    expect(messages(b).filter(threadMessageOf)).toHaveLength(1)
    expect(heard).toHaveLength(1)
  })

  it('leaves a thread alone while the user has something to answer in it', async () => {
    const a = manual('A')
    const b = manual('B')
    observePendingInputPart(
      b,
      {
        type: 'tool-approval-request',
        approvalId: 'ok',
        toolCall: {
          type: 'tool-call',
          toolCallId: 'call',
          toolName: 'Bash',
          input: {},
        },
      } as Parameters<typeof observePendingInputPart>[1],
      { userFacing: true },
    )
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).rejects.toThrow('waiting for the user')
    clearPendingApprovals(b)
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).resolves.toMatchObject({ sent: true })
  })

  it('never wakes a thread the user stopped, until they speak to it', async () => {
    const a = manual('A')
    const b = manual('B')
    let release = () => {}
    hold = new Promise((resolve) => {
      release = resolve
    })
    const turn = say(b, 'Build it')
    await started()
    const stop = post('ai/abort', { chatId: b })
    release()
    await Promise.all([stop, turn])
    hold = undefined
    expect(await (await client(a)).call('project_thread_list')).toMatchObject({ threads: [{ state: 'stopped' }] })
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).rejects.toThrow('The user stopped')
    await say(b, 'Go on')
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).resolves.toMatchObject({ sent: true })
  })

  it('does not take Stop on an idle thread for stopping it', async () => {
    const a = manual('A')
    const b = manual('B')
    await say(b, 'Build it')
    await post('ai/abort', { chatId: b })
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).resolves.toMatchObject({ sent: true })
  })

  it('takes five messages in a row, also from two threads at once, and more after the user speaks', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map(manual)
    const send = (from: number) => sendThreadMessage(store(), from, linkOf(c), 'hi')
    for (let i = 0; i < 4; i++) {
      await send(a)
      await waitForChatTurnIdle(c)
    }
    const results = await Promise.allSettled([send(a), send(b)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    await waitForChatTurnIdle(c)
    expect(messages(c).filter(threadMessageOf)).toHaveLength(5)
    await say(c, 'Carry on')
    await expect(send(b)).resolves.toMatchObject({ sent: true })
  })

  it('sends what was queued before a restart, unless the thread left meanwhile', async () => {
    const a = manual('A')
    const [b, c] = [manual('B'), manual('C')]
    const queue = (to: number) => {
      const data: PeerSend = {
        kind: 'peer',
        mode: 'auto',
        from: a,
        linkId: linkOf(to),
        node: 'studio',
        message: {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: 'late ' + to }],
          metadata: { threadMessage: { fromChatId: a, linkId: linkOf(a), title: 'A' } },
        },
      }
      return enqueueDirect(store(), to, data)
    }
    queue(b)
    queue(c)
    store().unlink('studio', project.logicalProjectId, linkOf(c))
    await recoverDirect(store(), 'studio')
    await waitForChatTurnIdle(b)
    expect(heard).toHaveLength(1)
    expect(heard[0]).toContain('late ' + b)
    await recoverDirect(store(), 'studio')
    expect(heard).toHaveLength(1)
  })
})

describe('what the project chat and the user hear', () => {
  it('reports work a peer asked for, not an answer', async () => {
    const a = manual('A')
    const b = dispatched('B')
    await sendThreadMessage(store(), a, linkOf(b), 'Why?')
    await waitForChatTurnIdle(b)
    expect(reports()).toBe(0)
    answer = () => 'Added displayName.'
    await sendThreadMessage(store(), a, linkOf(b), 'Add displayName')
    await waitForChatTurnIdle(b)
    expect(reports()).toBe(1)
    // A turn the user started reports even when it says nothing.
    answer = () => ''
    await say(b, 'Tidy up')
    expect(reports()).toBe(2)
  })

  it('stopping from the project chat holds peers off too', async () => {
    const a = manual('A')
    const b = dispatched('B')
    let release = () => {}
    hold = new Promise((resolve) => {
      release = resolve
    })
    const turn = say(b, 'Build it')
    await started()
    const service = new CoordinatorService(store(), 'studio')
    const target = { nodeId: 'studio', chatId: b }
    const item = service.work(main).items.find((i) => i.chat.chatId === b)!
    await service.act(main, {
      operationId: randomUUID(),
      target,
      linkId: item.linkId,
      action: 'stop',
      expectedTurnId: item.turnId!,
    })
    release()
    await turn
    hold = undefined
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).rejects.toThrow('The user stopped')
    await service.act(main, { operationId: randomUUID(), target, linkId: item.linkId, action: 'send', text: 'Go on' })
    await waitForChatTurnIdle(b)
    await expect(sendThreadMessage(store(), a, linkOf(b), 'hi')).resolves.toMatchObject({ sent: true })
  })
})

describe('the list of other threads', () => {
  it('is told to a chat added by hand once, and again when it changes', async () => {
    const a = manual('A')
    manual('B')
    await say(a, 'one')
    expect(heard[0]).toContain('- "B" (')
    // A real provider reports its native id after a turn; the fake one has none.
    app.storage.updateChatSessionId(a, 'native-1')
    await say(a, 'two')
    expect(heard[1]).toBe('two')
    manual('C')
    await say(a, 'three')
    expect(heard[2]).toContain('- "C" (')
    expect(heard[2]).toContain('three')
  })

  it('is part of a dispatched thread instructions and does not restart it when a thread joins', async () => {
    const a = dispatched('A')
    await say(a, 'one')
    const { session, params } = { session: getSessionManager().get(a), params: getSessionManager().get(a)!.params }
    expect(params.instructions).toContain('none right now')
    // A real provider reports its native id after a turn; the fake one has none.
    app.storage.updateChatSessionId(a, 'native-1')
    manual('B')
    await say(a, 'two')
    expect(heard[1]).toContain('<operon-context-update>')
    expect(heard[1]).toContain('- "B" (')
    expect(getSessionManager().get(a)).toBe(session)
    await say(a, 'three')
    expect(heard[2]).toBe('three')
  })

  it('mounts the tools for threads only', async () => {
    const a = manual('A')
    const plain = app.storage.createChat({
      tp: 'chat',
      title: 'Plain',
      ...provider,
      workspaceId: app.workspaceId,
      updatedAt: Date.now(),
    })
    const { resolveSessionMcp } = await import('../src/services/mcp-config.js')
    expect(projectThread(store(), a)).toBeTruthy()
    expect(projectThread(store(), plain)).toBeUndefined()
    expect(resolveSessionMcp('codex', { chatId: a, projectThread: true })?.servers.project_threads).toMatchObject({
      type: 'http',
      url: expect.stringContaining('chatId=' + a),
    })
    expect(resolveSessionMcp('codex', { chatId: plain })?.servers).not.toHaveProperty('project_threads')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { makeTestApp, registerFakeScript, type TestApp } from './helpers/make-app.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import { handleChat, runChatTurn } from '../src/services/ai/chat-flow.js'
import { beginChatTurn, emitChatTurnFinished, isChatTurnBusy } from '../src/services/ai/chat-turn-lifecycle.js'
import {
  clearExternalAgentNotifications,
  recoverExternalResults,
} from '../src/services/external-agent-notifications.js'
import { handleSessionCleanup, injectIntoChat } from '../src/services/ai/session-ops.js'
import {
  createExternalAgent,
  sendExternalAgent,
  stopExternalAgent,
  getExternalAgentStatus,
} from '../src/services/external-agent.js'

vi.mock('@operon/agent-runtime/codex', async () => {
  const { fakeAgent } = await import('@operon/agent-runtime/testing')
  return {
    codex: () => ({
      ...fakeAgent(),
      id: 'codex',
      info: { id: 'codex', label: 'Codex', logo: 'codex' },
    }),
  }
})

vi.mock('../src/services/ai/rewind.js', async (original) => ({
  ...(await original<typeof import('../src/services/ai/rewind.js')>()),
  captureCheckpointIfNeeded: async () => undefined,
  captureTurnEndSnapshot: async () => {},
}))

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for external agent')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const text = (message: UIMessage) =>
  message.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')

describe('server-owned external agent conversations', () => {
  let ctx: TestApp
  let parentChatId: number
  let unblockParent: (() => void) | undefined
  beforeEach(async () => {
    ctx = await makeTestApp()
    parentChatId = ctx.storage.createChat({
      tp: 'chat',
      title: 'Chat',
      providerId: 'fake',
      model: 'fake-1',
      workspaceId: ctx.workspaceId,
      updatedAt: Date.now(),
    })
    registerFakeScript('external', async function* ({ session, delay }) {
      yield { type: 'start' } as RuntimeStreamPart
      yield { type: 'text-start', id: 'text' } as RuntimeStreamPart
      yield { type: 'text-delta', id: 'text', text: `turn ${session.turnIndex}: ` } as RuntimeStreamPart
      if (session.userMessage === 'slow') await delay(30_000)
      if (session.userMessage === 'fail') throw new Error('Intentional provider failure')
      yield {
        type: 'text-delta',
        id: 'text',
        text: session.userMessage.includes('<external-agent-result>') ? 'parent received' : session.userMessage,
      } as RuntimeStreamPart
      yield { type: 'text-end', id: 'text' } as RuntimeStreamPart
      yield {
        type: 'finish',
        finishReason: 'stop',
        totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      } as RuntimeStreamPart
    })
  })
  afterEach(async () => {
    unblockParent?.()
    unblockParent = undefined
    clearExternalAgentNotifications()
    await shutdown()
    await until(() => !isChatTurnBusy(parentChatId))
    vi.restoreAllMocks()
    ctx?.cleanup()
  })
  const parentResults = () =>
    (ctx.storage.getChatEntry(parentChatId)?.messages as UIMessage[]).filter(
      (message) => message.role === 'user' && text(message).includes('<external-agent-result>'),
    )

  it('deduplicates replayed child messages by operation across recovery', async () => {
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Followup',
      prompt: 'initial',
    })
    await until(() => !isChatTurnBusy(child.chat_id))
    const send = () => sendExternalAgent(parentChatId, child.agent_id, 'followup', 'auto', 'stable-operation')
    await send()
    await until(() => !isChatTurnBusy(child.chat_id))
    const { recoverDirect } = await import('../src/services/direct-messages.js')
    await recoverDirect(ctx.storage.coordinators, 'local')
    await expect(send()).rejects.toThrow('Duplicate delivery')
    const rows = ctx.storage
      .getDatabase()
      .prepare("SELECT state,payload FROM agent_inbox WHERE policy='direct' AND event_key='external/stable-operation'")
      .all()
    expect(rows).toEqual([{ state: 'done', payload: null }])
  })

  it('recovers an immutable result if the process dies after commit but before the timer runs', async () => {
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Snapshot',
      prompt: 'original-snapshot',
    })
    await until(() => !isChatTurnBusy(child.chat_id))
    clearExternalAgentNotifications()
    const db = ctx.storage.getDatabase()
    const state = () =>
      db
        .prepare("SELECT state FROM agent_inbox WHERE policy='interactive' AND recipient_chat_id=?")
        .pluck()
        .all(parentChatId)
    expect(state()).toEqual(['pending'])
    expect(parentResults()).toHaveLength(0)
    db.prepare('DELETE FROM chat_messages WHERE chat_id=?').run(child.chat_id)
    recoverExternalResults(ctx.storage.coordinators)
    await until(() => state()[0] === 'done' && !isChatTurnBusy(parentChatId))
    expect(parentResults()).toHaveLength(1)
    expect(text(parentResults()[0])).toContain('original-snapshot')
    recoverExternalResults(ctx.storage.coordinators)
    expect(state()).toEqual(['done'])
  })

  it('separates unsent claims from ambiguous sends and never retries ambiguous injections', async () => {
    const db = ctx.storage.getDatabase()
    const put = db.prepare(`INSERT INTO agent_inbox(recipient_chat_id,event_key,policy,state,claim_id,send_started_at,
      payload,created_at,updated_at) VALUES(?,?,'interactive','claimed',?,?,?,1,1)`)
    for (const id of ['received', 'unsent']) {
      put.run(
        parentChatId,
        id,
        id,
        id === 'received' ? 1 : null,
        JSON.stringify({ id, role: 'user', parts: [{ type: 'text', text: id }] }),
      )
    }
    const states = () =>
      db.prepare("SELECT state FROM agent_inbox WHERE policy='interactive' ORDER BY id").pluck().all()
    recoverExternalResults(ctx.storage.coordinators)
    expect(states()).toEqual(['uncertain', 'pending'])
    await until(() => states()[1] === 'done' && !isChatTurnBusy(parentChatId))
    expect(states()).toEqual(['uncertain', 'done'])
    expect(ctx.storage.getChatEntry(parentChatId)?.messages.map((m) => m.id)).not.toContain('received')
  })

  it('closes a parent with a live child and never wakes its successor with the late result', async () => {
    const agent = ctx.storage.createAgent({ name: 'Reset', provider: 'fake', model: 'fake-1' })
    const scope = ctx.storage.ensureScopedChat({
      agentId: agent.id,
      scopeKind: 'app',
      scopeKey: '1',
      workspaceId: ctx.workspaceId,
      projectId: ctx.storage.getWorkspace(ctx.workspaceId)!.projectId,
    })
    const child = await createExternalAgent({
      parent: { chatId: scope.id },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Slow',
      prompt: 'slow',
    })
    const response = await ctx.request('/api/scoped-chats/' + scope.id + '/reset', { method: 'POST' })
    expect(response.status).toBe(200)
    const next = ctx.storage.findScopedChat('app', '1', agent.id)!
    expect(next.id).not.toBe(scope.id)
    await until(() => !isChatTurnBusy(child.chat_id))
    expect(
      ctx.storage
        .getDatabase()
        .prepare("SELECT state FROM agent_inbox WHERE policy='interactive' AND recipient_chat_id=?")
        .pluck()
        .all(scope.id),
    ).toEqual(['cancelled'])
    expect(ctx.storage.getChatEntry(scope.id)?.messages).toHaveLength(0)
    expect(ctx.storage.getChatEntry(next.id)?.messages).toHaveLength(0)
  })

  it('retains old Assistant coding chats without resuming them or reassigning their owner', async () => {
    const chatId = ctx.storage.createChat({
      tp: 'subagent',
      title: 'Legacy worker',
      model: 'fake-1',
      providerId: 'fake',
      workspaceId: ctx.workspaceId,
      updatedAt: Date.now(),
      metadata: {
        externalAgent: {
          parentChatId: 0,
          assistantActivityId: 'old-activity',
          agentId: 'legacy',
          description: 'Legacy worker',
          model: 'fake-1',
        },
      },
    })
    await expect(
      runChatTurn({
        chatId,
        providerId: 'fake',
        modelId: 'fake-1',
        messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'continue' }] }],
      }),
    ).rejects.toThrow('read-only')
    await expect(injectIntoChat(chatId, 'continue')).resolves.toMatchObject({ delivery: 'not-sent' })
    expect(() => getExternalAgentStatus(parentChatId, 'legacy')).toThrow()
    expect(ctx.storage.getChatMeta(chatId)?.metadata?.externalAgent?.assistantActivityId).toBe('old-activity')
    expect(isChatTurnBusy(chatId)).toBe(false)
  })

  it('steers a running child in the same request and persists the follow-up exactly once', async () => {
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Review',
      prompt: 'slow',
    })
    await until(() => !!getSessionManager().get(child.chat_id)?.activeRequest)
    const session = getSessionManager().get(child.chat_id)!
    const requestId = session.activeRequest!.requestId
    const inject = vi.spyOn(session.runtime, 'steer')
    const follow = await sendExternalAgent(parentChatId, child.agent_id, 'also check tests')
    expect(follow.delivery).toBe('injected')
    expect(follow.turn_id).toBe(requestId)
    expect(session.activeRequest?.requestId).toBe(requestId)
    expect(inject).toHaveBeenCalledTimes(1)
    const history = ctx.storage.getChatEntry(child.chat_id)?.messages as UIMessage[]
    expect(history.filter((m) => m.role === 'user').map(text)).toEqual(['slow', 'also check tests'])
    expect(history.at(-1)?.metadata).toMatchObject({ steer: true, externalAgentDispatch: true })
    stopExternalAgent(parentChatId, child.agent_id)
  })

  it('runs without a tab, exposes replayable output, queues delivery and follows up in the same session', async () => {
    beginChatTurn(parentChatId, 'busy-parent')
    unblockParent = () => emitChatTurnFinished({ chatId: parentChatId, turnId: 'busy-parent', status: 'completed' })
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Review',
      prompt: 'first',
    })
    await until(() => getExternalAgentStatus(parentChatId, child.agent_id).status === 'completed')
    expect(parentResults()).toHaveLength(0)
    const reply = await ctx.request(`/api/ai/chat/stream/${child.chat_id}`)
    expect(reply.status).toBe(200)
    expect(await reply.text()).toContain('first')
    const session = getSessionManager().get(child.chat_id)
    expect(session?.params.model).toBe('fake-1')
    handleSessionCleanup(child.chat_id)
    expect(getSessionManager().get(child.chat_id)).toBe(session)
    const next = await sendExternalAgent(parentChatId, child.agent_id, 'second')
    await until(
      () =>
        getExternalAgentStatus(parentChatId, child.agent_id).status === 'completed' &&
        getExternalAgentStatus(parentChatId, child.agent_id).turnId === next.turn_id,
    )
    expect(getSessionManager().get(child.chat_id)).toBe(session)
    expect(getExternalAgentStatus(parentChatId, child.agent_id).result).toContain('second')
    unblockParent()
    unblockParent = undefined
    await until(() => parentResults().length === 1 && !isChatTurnBusy(parentChatId))
    expect(text(parentResults()[0])).toContain('first')
    expect(text(parentResults()[0])).toContain('second')
    expect(
      (ctx.storage.getChatEntry(parentChatId)?.messages as UIMessage[]).filter((m) => m.role === 'assistant'),
    ).toHaveLength(1)
    const history = ctx.storage.getChatEntry(child.chat_id)?.messages as UIMessage[]
    expect(history.filter((message) => message.role === 'user').map(text)).toEqual(['first', 'second'])
  })

  it('cancels the old turn and queued messages; a prompt from the child tab still reports to the parent', async () => {
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Review',
      prompt: 'slow',
    })
    await until(() => !!getSessionManager().get(child.chat_id)?.activeRequest)
    const runtime = getSessionManager().get(child.chat_id)!.runtime
    Object.defineProperty(runtime, 'steer', { value: undefined, configurable: true })
    await expect(sendExternalAgent(parentChatId, child.agent_id, 'must not execute')).rejects.toThrow(
      'does not support followup',
    )
    expect(stopExternalAgent(parentChatId, child.agent_id).stopped).toBe(true)
    // Submit immediately: a stopped old turn must not overwrite the new turn status.
    const response = await handleChat({
      chatId: child.chat_id,
      providerId: 'wrong-provider',
      modelId: 'wrong-model',
      messages: [{ id: 'user-follow-up', role: 'user', parts: [{ type: 'text', text: 'revised' }] }],
    })
    await response.text()
    await until(() => {
      // The cancelled stream may finish draining after the revised turn has
      // already been delivered, in which case they use separate batches.
      const results = parentResults().map(text).join('\n')
      return (
        results.includes('<status>cancelled</status>') &&
        results.includes('<status>completed</status>') &&
        !isChatTurnBusy(parentChatId)
      )
    })
    const completed = parentResults().find((message) => text(message).includes('<status>completed</status>'))!
    expect(text(completed)).toContain('<prompt-source>user in child chat</prompt-source>')
    expect(text(completed)).toContain('Do not act on it unless the user asks. No reply is needed')
    expect(text(completed)).not.toContain('Use this result to continue')
    expect(text(completed)).toContain('revised')
    expect(getSessionManager().get(child.chat_id)?.params.model).toBe('fake-1')
    const history = ctx.storage.getChatEntry(child.chat_id)?.messages as UIMessage[]
    expect(history.filter((message) => message.role === 'user').map(text)).toEqual(['slow', 'revised'])
  })

  it('rejects a racing notification during user setup without persisting it or starting another turn', async () => {
    const manager = getSessionManager()
    const getOrCreate = manager.getOrCreate.bind(manager)
    const gate = new Promise<void>((resolve) => {
      unblockParent = resolve
    })
    vi.spyOn(manager, 'getOrCreate').mockImplementationOnce(async (...args) => {
      await gate
      return getOrCreate(...args)
    })
    const request = {
      chatId: parentChatId,
      providerId: 'fake',
      modelId: 'fake-1',
      workspaceId: ctx.workspaceId,
      messages: [{ id: 'user-setup', role: 'user' as const, parts: [{ type: 'text' as const, text: 'user task' }] }],
    }
    const userTurn = handleChat(request)
    const notification = await handleChat(
      {
        ...request,
        messages: [{ id: 'racing-notification', role: 'user', parts: [{ type: 'text', text: 'result' }] }],
      },
      undefined,
      { onlyIfIdle: true },
    )
    expect(notification.status).toBe(409)
    expect((ctx.storage.getChatEntry(parentChatId)?.messages as UIMessage[]).map((m) => m.id)).toEqual(['user-setup'])
    unblockParent!()
    unblockParent = undefined
    await (await userTurn).text()
    await until(() => !isChatTurnBusy(parentChatId))
  })

  it('merges three child results into one steer while the parent is still running', async () => {
    const response = await handleChat({
      chatId: parentChatId,
      providerId: 'fake',
      modelId: 'fake-1',
      workspaceId: ctx.workspaceId,
      messages: [{ id: 'parent-prompt', role: 'user', parts: [{ type: 'text', text: 'slow' }] }],
    })
    void response.body?.cancel()
    await until(() => !!getSessionManager().get(parentChatId)?.activeRequest)
    const session = getSessionManager().get(parentChatId)!
    const requestId = session.activeRequest!.requestId
    const inject = vi.spyOn(session.runtime, 'steer')
    const children = await Promise.all(
      ['A', 'B', 'C'].map((prompt) =>
        createExternalAgent({
          parent: { chatId: parentChatId },
          providerId: 'codex',
          model: 'fake-1',
          description: prompt,
          prompt,
        }),
      ),
    )
    await until(() => parentResults().length === 1)
    expect(inject).toHaveBeenCalledTimes(1)
    for (const child of children) expect(inject.mock.calls[0][0]).toContain(`<agent-id>${child.agent_id}</agent-id>`)
    expect(session.activeRequest?.requestId).toBe(requestId)
    expect(isChatTurnBusy(parentChatId)).toBe(true)
    expect(parentResults()[0].metadata).toMatchObject({ steer: true, turnMessageId: 'parent-prompt' })
  })

  it('reports a provider stream failure as failed, not a successful partial reply', async () => {
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Review',
      prompt: 'fail',
    })
    await until(() => parentResults().length === 1 && !isChatTurnBusy(parentChatId))
    expect(getExternalAgentStatus(parentChatId, child.agent_id).status).toBe('failed')
    expect(text(parentResults()[0])).toContain('<status>failed</status>')
    expect(() => getExternalAgentStatus(parentChatId + 999, child.agent_id)).toThrow('not found')
  })

  it('publishes a child chat link independently of the parent panel and restores relationships without rerunning', async () => {
    const response = await ctx.request('/api/external-agents/feed')
    const reader = response.body!.getReader()
    const decode = new TextDecoder()
    expect(decode.decode((await reader.read()).value)).toContain('"type":"sync"')
    const child = await createExternalAgent({
      parent: { chatId: parentChatId },
      providerId: 'codex',
      model: 'fake-1',
      description: 'Review',
      prompt: 'first',
    })
    let frames = ''
    while (!frames.includes('"type":"created"')) frames += decode.decode((await reader.read()).value)
    expect(frames).toContain(`"childChatId":${child.chat_id}`)
    await reader.cancel()
    await until(() => parentResults().length === 1 && !isChatTurnBusy(parentChatId))
    const metadata = ctx.storage.getChatMeta(child.chat_id)!.metadata!
    ctx.storage.updateChatMetadata(child.chat_id, {
      ...metadata,
      externalAgent: {
        ...metadata.externalAgent!,
        lastTurn: { turnId: 'before-restart', status: 'running' },
      },
    })
    expect(getExternalAgentStatus(parentChatId, child.agent_id).status).toBe('interrupted')
    expect(parentResults()).toHaveLength(1)
    const next = await sendExternalAgent(parentChatId, child.agent_id, 'continue after restart')
    await until(
      () =>
        getExternalAgentStatus(parentChatId, child.agent_id).turnId === next.turn_id &&
        getExternalAgentStatus(parentChatId, child.agent_id).status === 'completed',
    )
    await until(() => parentResults().length === 2 && !isChatTurnBusy(parentChatId))
  })
})

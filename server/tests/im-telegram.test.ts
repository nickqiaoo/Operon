import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { makeTestApp, registerFakeScript } from './helpers/make-app.js'
import { pairing } from '../src/gateway/im/pairing.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'

const telegram = vi.hoisted(() => ({
  me: { id: 101, username: 'operon_test_bot', is_bot: true, first_name: 'Example' },
  send: vi.fn(async (_payload: unknown) => ({ message_id: 200 })),
}))
vi.mock('gramio', () => ({
  Bot: class {
    api = {
      getMe: async () => telegram.me,
      getWebhookInfo: async () => ({ url: '' }),
      sendMessage: telegram.send,
      deleteMessage: async () => true,
      sendMessageDraft: async () => true,
    }
  },
}))

it('routes a paired Telegram DM through the SDK and replies exactly once to the originating account', async () => {
  const home = mkdtempSync(join(tmpdir(), 'operon-telegram-'))
  vi.stubEnv('OPERON_HOME', home)
  const updates: unknown[] = []
  const push = (sender: number, id: number, text: string) =>
    updates.push({
      update_id: id,
      message: {
        chat: { id: sender, type: 'private' },
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        from: { id: sender, first_name: 'Tester', is_bot: false },
        text,
      },
    })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const method = new URL(String(input)).pathname.split('/').at(-1)
    if (method === 'getUpdates') await new Promise((resolve) => setTimeout(resolve, 20))
    const result = method === 'getUpdates' ? updates.splice(0) : method === 'getMe' ? telegram.me : true
    return Response.json({ ok: true, result })
  })
  const app = await makeTestApp()
  const base = '/api/admin/im/providers'
  const post = (path: string, data: object) =>
    app.request(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
  let id: number | undefined
  try {
    registerFakeScript('telegram', async function* () {
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'Acknowledged' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const agent = app.storage.createAgent({ name: 'Telegram', provider: 'fake', model: 'fake-1' })
    const created = await post('', {
      source: 'telegram',
      displayName: 'Test',
      agentId: agent.id,
      credentialsJson: JSON.stringify({ botToken: '101:example' }),
    })
    expect(created.status).toBe(201)
    const provider = (await created.json()).provider
    id = provider.id
    const response = await post('/' + id + '/pair', {})
    expect(response.status).toBe(200)
    push(77, 1, '/pair ' + (await response.json()).code)
    await vi.waitFor(() => expect(pairing(app.storage, provider.id)?.senderId).toBe('77'), { timeout: 3000 })
    const revision = pairing(app.storage, provider.id)!.revision
    expect((await post('/' + id + '/confirm', { revision, access: { rooms: ['-1001'] } })).status).toBe(200)
    push(78, 2, 'unauthorized')
    push(77, 3, 'hello')
    const db = app.storage.getDatabase()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM im_outbox').pluck().all()).toEqual(['done']), {
      timeout: 5000,
    })
    expect(db.prepare("SELECT state FROM agent_inbox WHERE policy='im'").pluck().all()).toEqual(['done'])
    const replies = telegram.send.mock.calls.filter(
      ([payload]) => (payload as { text?: string }).text === 'Acknowledged',
    )
    expect(replies).toHaveLength(1)
    expect(telegram.send).toHaveBeenLastCalledWith(expect.objectContaining({ chat_id: 77, text: 'Acknowledged' }))
    expect(app.storage.coordinators.botChat(agent.id)).toBeUndefined()
    const chats = app.storage.listScopedChats({ scopeKind: 'telegram', agentId: agent.id })
    expect(chats).toHaveLength(1)
    expect(getSessionManager().get(chats[0].id)?.params).toMatchObject({ coordinationOnly: true, mcpServers: {} })
    const mention = (sender: number, room: number, n: number, topic: number, named = true) => {
      const tag = '@' + telegram.me.username
      updates.push({
        update_id: n,
        message: {
          chat: { id: room, type: 'supergroup', is_forum: true },
          message_id: n,
          date: Math.floor(Date.now() / 1000),
          message_thread_id: topic,
          is_topic_message: true,
          from: { id: sender, first_name: 'Tester', is_bot: false },
          text: named ? tag + ' hello' : 'ignored',
          entities: named ? [{ type: 'mention', offset: 0, length: tag.length }] : [],
        },
      })
    }
    mention(78, -1001, 4, 1)
    mention(77, -1002, 5, 1)
    mention(77, -1001, 6, 1, false)
    mention(77, -1001, 7, 10)
    mention(77, -1001, 8, 20)
    await vi.waitFor(
      () => expect(db.prepare('SELECT state FROM im_outbox').pluck().all()).toEqual(['done', 'done', 'done']),
      { timeout: 5000 },
    )
    expect(app.storage.listScopedChats({ scopeKind: 'telegram', agentId: agent.id })).toHaveLength(3)
    for (const topic of [10, 20]) {
      expect(telegram.send).toHaveBeenCalledWith(
        expect.objectContaining({
          chat_id: -1001,
          message_thread_id: topic,
          text: 'Acknowledged',
        }),
      )
    }
    expect(app.storage.coordinators.botChat(agent.id)).toBeUndefined()
    const beforeRevoke = app.storage.listScopedChats({ scopeKind: 'telegram', agentId: agent.id })
    const disabled = await app.request(base + '/' + id, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(disabled.status).toBe(200)
    expect(pairing(app.storage, id!)).toBeUndefined()
    for (const chat of beforeRevoke) {
      expect(app.storage.getChatScope(chat.id)?.closedAt).toBeTypeOf('number')
      expect(app.storage.getChatEntry(chat.id)?.messages.length).toBeGreaterThan(0)
    }
  } finally {
    if (id) await app.request(base + '/' + id, { method: 'DELETE' })
    await shutdown()
    app.storage.close()
    app.cleanup()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
}, 15000)

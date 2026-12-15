import { expect, it, vi } from 'vitest'
import { makeTestApp, registerFakeScript } from './helpers/make-app.js'
import { pairing } from '../src/gateway/im/pairing.js'
import { shutdown } from '../src/services/ai/state.js'

const slack = vi.hoisted(() => ({
  post: vi.fn(async (_message: unknown) => ({ ts: '10' })),
  receive: async (_raw: unknown, _mentioned?: boolean) => {},
}))
vi.mock('@slack/web-api', () => ({
  WebClient: class {
    auth = { test: async () => ({ user_id: 'U101', bot_id: 'B101' }) }
    chat = { postMessage: slack.post }
  },
}))
vi.mock('../src/gateway/im/chat-sdk.js', () => ({
  connectSDK: async (_storage: unknown, _id: number, _user: string, _auth: unknown, receive: typeof slack.receive) => {
    slack.receive = receive
    return async () => {}
  },
}))

it('routes only authorized Slack mentions, keeps threads separate and deduplicates replay', async () => {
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
    registerFakeScript('slack', async function* () {
      yield { type: 'start' }
      yield { type: 'text-start', id: 'text' }
      yield { type: 'text-delta', id: 'text', text: 'Confirmed' }
      yield { type: 'text-end', id: 'text' }
      yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
    })
    const agent = app.storage.createAgent({ name: 'Slack', provider: 'fake', model: 'fake-1' })
    const created = await post('', {
      source: 'slack',
      displayName: 'Example',
      agentId: agent.id,
      credentialsJson: JSON.stringify({ botToken: 'test', appToken: 'test' }),
    })
    expect(created.status).toBe(201)
    id = (await created.json()).provider.id as number
    const code = (await (await post('/' + id + '/pair', {})).json()).code
    await slack.receive({ user: 'U1', channel: 'D1', channel_type: 'im', ts: '1', text: '/pair ' + code })
    const revision = pairing(app.storage, id)!.revision
    expect((await post('/' + id + '/confirm', { revision, access: { rooms: ['C1'], shareMain: true } })).status).toBe(
      200,
    )
    const event = { user: 'U1', channel: 'C1', thread_ts: '2', ts: '3', text: '<@U101> hello' }
    await slack.receive(event, false)
    await slack.receive({ ...event, channel: 'C2' }, true)
    await slack.receive({ ...event, user: 'U2' }, true)
    expect(app.storage.listScopedChats({ scopeKind: 'slack' })).toHaveLength(0)
    await slack.receive(event, true)
    await slack.receive(event, true)
    await slack.receive({ ...event, thread_ts: '4', ts: '5' }, true)
    const db = app.storage.getDatabase()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM im_outbox').pluck().all()).toEqual(['done', 'done']), {
      timeout: 5000,
    })
    expect(app.storage.listScopedChats({ scopeKind: 'slack' })).toHaveLength(2)
    expect(app.storage.coordinators.botChat(agent.id)).toBeUndefined()
    for (const thread of ['2', '4']) {
      expect(slack.post).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'C1', thread_ts: thread, text: 'Confirmed' }),
      )
    }
  } finally {
    if (id) await app.request(base + '/' + id, { method: 'DELETE' })
    await shutdown()
    app.storage.close()
    app.cleanup()
  }
}, 15000)

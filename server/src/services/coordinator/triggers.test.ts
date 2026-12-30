import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SqliteStorage } from '../../storage/sqlite.js'
import { AgentInbox } from '../../storage/agent-inbox.js'
import { changeTrigger, consumeTriggers, ingestTrigger, listRuns, listTriggers, startTriggers } from './triggers.js'
import { surfaceEventsRoutes } from '../../gateway/surfaces/route.js'
import { REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'

vi.mock('../integrations/broker-client.js', () => ({
  isBrokerConnected: () => true,
  brokerFetch: async (_path: string, request: { body: string }) =>
    JSON.parse(request.body).rotate ? { secret: 'whsec_test' } : {},
}))
let storage: SqliteStorage
let parent: number
const config = { name: 'Alert', instructions: 'Summarize', mode: 'notify' }
const setup = async () => {
  const store = storage.coordinators
  const {
    items: [rule],
    secret,
  } = await changeTrigger(store, parent, { action: 'create', config })
  expect(secret).toBe('whsec_test')
  expect(JSON.stringify(rule)).not.toContain(secret)
  const ref = { id: rule.id, revision: rule.revision }
  const event = {
    publicId: rule.url.split('/').pop(),
    revision: 1,
    eventId: 'evt1',
    input: { type: 'warning', target: 257 },
  }
  return { store, ref, event }
}
beforeEach(() => {
  storage = new SqliteStorage(':memory:')
  parent = storage.coordinators.openBot(storage.createAgent({ name: 'Test', provider: 'fake', model: 'fake-1' }).id)
})
afterEach(() => storage.close())

it('ignores old field lists and preserves nested values in preview and delivery', async () => {
  const { store, ref, event } = await setup()
  store.db.prepare("UPDATE triggers SET config=json_set(config,'$.fields',json_array('type'))").run()
  const input = { release: { branch: 'main', items: [null, 1, false, 'deployed'] }, mode: 'run' }
  const result = await changeTrigger(store, parent, { action: 'test', ...ref, input })
  expect(result.items[0]).not.toHaveProperty('fields')
  expect(result.preview).toContain(JSON.stringify(input))
  ingestTrigger(store, { ...event, input })
  expect(store.db.prepare('SELECT input, state FROM trigger_runs').get()).toEqual({
    input: JSON.stringify(input),
    state: 'waiting_inbox',
  })
  await expect(
    changeTrigger(store, parent, { action: 'test', ...ref, input: { large: 'x'.repeat(65536) } }),
  ).rejects.toThrow('event too large')
})

it('queues bursts without legacy quotas and preserves the queue across pause and restart', async () => {
  const { store, event, ref } = await setup()
  store.db.prepare("UPDATE triggers SET config=json_set(config,'$.dailyLimit',1,'$.concurrency',4)").run()
  const run = ingestTrigger(store, event)
  expect(ingestTrigger(store, event)).toEqual(run)
  expect(() => ingestTrigger(store, { ...event, input: { type: 'danger' } })).toThrow('event conflict')
  for (let i = 2; i <= 250; i++) ingestTrigger(store, { ...event, eventId: 'evt' + i })
  const [rule] = listTriggers(store, parent).items
  expect(rule.pendingCount).toBe(250)
  expect(rule).not.toHaveProperty('dailyLimit')
  expect(rule).not.toHaveProperty('concurrency')
  expect(new AgentInbox(store.db).claim('background', parent, 'wrong')).toHaveLength(0)
  const paused = await changeTrigger(store, parent, { action: 'update', ...ref, enabled: false })
  expect(paused.items[0]).toMatchObject({ enabled: false, pendingCount: 250 })
  startTriggers(store)
  consumeTriggers(store)
  expect(listTriggers(store, parent).items[0].pendingCount).toBe(250)
  expect(() => ingestTrigger(store, { ...event, revision: 2, eventId: 'extra' })).toThrow('trigger inactive')
  await expect(changeTrigger(store, parent, { action: 'clear', ...ref })).rejects.toThrow('trigger changed')
  const resumed = await changeTrigger(store, parent, { action: 'update', id: ref.id, revision: 2, enabled: true })
  expect(resumed.secret).toBeUndefined()
  expect(resumed.items[0]).toMatchObject({ enabled: true, pendingCount: 250 })
  expect(ingestTrigger(store, { ...event, revision: 3 })).toEqual(run)
})

it.each(['notify', 'run'])(
  'clears only the selected %s queue, preserving running work, history and deduplication',
  async (mode) => {
    const { store, event } = await setup()
    const first = ingestTrigger(store, event)
    const created = await changeTrigger(store, parent, { action: 'create', config: { ...config, mode, name: 'Other' } })
    const rule = created.items.find((r) => r.name === 'Other')!
    const next = { ...event, publicId: rule.url.split('/').pop() }
    const running = ingestTrigger(store, next)
    const pending = ingestTrigger(store, { ...next, eventId: 'evt2' })
    const inbox = new AgentInbox(store.db)
    if (mode === 'notify') {
      expect(inbox.claim('trigger', parent, 'running', 1, { key: 'trigger/' + running.runId })).toHaveLength(1)
      inbox.mark('trigger', parent, 'running', 'notify')
    }
    store.db.prepare("UPDATE trigger_runs SET state='running' WHERE id=?").run(running.runId)
    const paused = await changeTrigger(store, parent, { action: 'update', id: rule.id, revision: 1, enabled: false })
    expect(paused.items.find((r) => r.id === rule.id)?.pendingCount).toBe(1)
    const clear = { action: 'clear', id: rule.id, revision: 2 }
    const cleared = await changeTrigger(store, parent, clear)
    expect(cleared.clearedCount).toBe(1)
    expect(cleared.items.find((r) => r.id === rule.id)).toMatchObject({ enabled: false, pendingCount: 0 })
    expect((await changeTrigger(store, parent, clear)).clearedCount).toBe(0)
    expect(listRuns(store, parent, rule.id, 0).items).toMatchObject([
      { id: pending.runId, state: 'cancelled', reason: 'queue_cleared' },
      { id: running.runId, state: 'running' },
    ])
    expect(store.db.prepare('SELECT input FROM trigger_runs WHERE id=?').get(pending.runId)).toEqual({ input: null })
    expect(inbox.claim('trigger', parent, 'other', 10).map((row) => row.key)).toEqual(['trigger/' + first.runId])
    if (mode === 'notify') {
      expect(
        store.db.prepare('SELECT state,payload FROM agent_inbox WHERE event_key=?').get('trigger/' + pending.runId),
      ).toEqual({ state: 'cancelled', payload: null })
      expect(inbox.settle('trigger', parent, 'running', 'done')).toBe(1)
    }
    await changeTrigger(store, parent, { action: 'update', id: rule.id, revision: 2, enabled: true })
    expect(ingestTrigger(store, { ...next, eventId: 'evt2', revision: 3 })).toEqual(pending)
    expect(listTriggers(store, parent).items.find((r) => r.id === rule.id)?.pendingCount).toBe(0)
  },
)

it('requires both tunnel markers and acknowledges only after durable inbox insertion', async () => {
  const { store, event } = await setup()
  const app = surfaceEventsRoutes(storage)
  const send = (headers: Record<string, string>) =>
    app.request('/trigger', { method: 'POST', headers, body: JSON.stringify(event) })
  expect((await send({ 'x-operon-origin': 'webhook' })).status).toBe(403)
  expect((await send({ [REMOTE_TUNNEL_HEADER]: '1' })).status).toBe(403)
  const res = await send({ 'x-operon-origin': 'webhook', [REMOTE_TUNNEL_HEADER]: '1' })
  expect(res.status).toBe(200)
  expect(new AgentInbox(store.db).claim('trigger', parent, 'test')[0].payload).toEqual(JSON.stringify(await res.json()))
})
it('does not replay a sent notification after interruption', async () => {
  const { store, event, ref } = await setup()
  ingestTrigger(store, event)
  const inbox = new AgentInbox(store.db)
  inbox.claim('trigger', parent, 'claim')
  inbox.mark('trigger', parent, 'claim', 'notify')
  store.db.prepare("UPDATE trigger_runs SET state='running'").run()
  startTriggers(store)
  expect(listRuns(store, parent, ref.id, 0).items[0].state).toBe('uncertain')
  expect(inbox.claim('trigger', parent, 'again')).toHaveLength(0)
})

it('keeps a paused rule fenced across key rotation and reactivation', async () => {
  const { store, event, ref } = await setup()
  const paused = await changeTrigger(store, parent, { action: 'update', ...ref, enabled: false })
  expect(paused.items[0].enabled).toBe(false)
  expect(() => ingestTrigger(store, event)).toThrow('trigger inactive')
  const resumed = await changeTrigger(store, parent, { action: 'update', id: ref.id, revision: 2, enabled: true })
  expect(resumed.items[0].revision).toBe(3)
  const rotated = await changeTrigger(store, parent, { action: 'rotate', id: ref.id, revision: 3 })
  expect(rotated.secret).toBe('whsec_test')
  expect(() => ingestTrigger(store, event)).toThrow('trigger inactive')
  expect(ingestTrigger(store, { ...event, revision: 4 }).runId).toBeTruthy()
})

it('resumes a direct run only before any dispatch or worker allocation', async () => {
  const store = storage.coordinators
  const {
    items: [rule],
  } = await changeTrigger(store, parent, { action: 'create', config: { ...config, mode: 'run' } })
  await changeTrigger(store, parent, { action: 'run', id: rule.id, revision: 1, input: { type: 'test' } })
  store.db.prepare("UPDATE trigger_runs SET state='starting'").run()
  startTriggers(store)
  expect(listRuns(store, parent, rule.id, 0).items[0].state).toBe('queued')
})

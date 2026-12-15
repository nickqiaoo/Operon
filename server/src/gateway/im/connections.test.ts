import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteStorage } from '../../storage/sqlite.js'
import { AgentInbox } from '../../storage/agent-inbox.js'
import { adminIMRoutes } from '../../routes/admin-im.js'
import { claimCode, confirmPair, pairCode, pairing } from './pairing.js'
import { IMProviderRegistry } from './registry.js'
import { ChoicePaginator } from './choice-paginator.js'
import type { IMEvent } from './types.js'

const dbs: SqliteStorage[] = []
afterEach(() => {
  for (const storage of dbs.splice(0)) storage.getDatabase().close()
  vi.restoreAllMocks()
})

function fixture() {
  const storage = new SqliteStorage(':memory:')
  dbs.push(storage)
  const provider = storage.createIMProvider({
    source: 'telegram',
    agentId: 1,
    instanceId: 'example',
    selfUserId: '101',
    displayName: 'Test',
    credentialsJson: '{"botToken":"private-token"}',
  })
  const event: IMEvent = {
    kind: 'message',
    isDM: true,
    senderId: '77',
    sourceChannel: '77',
    sourceTs: '1',
    senderName: 'Example',
    raw: null,
    text: 'test',
  }
  return { storage, event, id: provider.id }
}

describe('Bot connections', () => {
  it('requires a single-use DM code and a matching confirmation on desktop', () => {
    const { storage, id, event } = fixture()
    const { code } = pairCode(storage, id)
    expect(claimCode(storage, id, { ...event, isDM: false }, code)).toBe(false)
    expect(claimCode(storage, id, { ...event, senderIsBot: true }, code)).toBe(false)
    expect(claimCode(storage, id, event, code)).toBe(true)
    expect(claimCode(storage, id, { ...event, senderId: '999' }, code)).toBe(false)
    const request = pairing(storage, id)!
    expect(request.confirmed).toBe(0)
    expect(confirmPair(storage, id, 'wrong revision')).toBe(false)
    expect(confirmPair(storage, id, request.revision)).toBe(true)
    expect(pairing(storage, id)).toMatchObject({ confirmed: 1, senderId: '77' })
    pairCode(storage, id)
    expect(confirmPair(storage, id, request.revision)).toBe(false)
    expect(pairing(storage, id)?.confirmed).toBe(0)
  })

  it('expires codes, enforces the attempt limit, and hides credentials and hashes', async () => {
    const { storage, id, event } = fixture()
    const { code } = pairCode(storage, id)
    for (let n = 0; n < 6; n++) expect(claimCode(storage, id, event, 'wrong')).toBe(false)
    expect(claimCode(storage, id, event, code)).toBe(false)
    const second = pairCode(storage, id)
    vi.spyOn(Date, 'now').mockReturnValue(second.expiresAt + 1)
    expect(claimCode(storage, id, event, second.code)).toBe(false)
    const app = adminIMRoutes(storage, new IMProviderRegistry(storage))
    const response = await app.request('/providers')
    expect(response.status).toBe(200)
    expect(await response.text()).not.toMatch(/private-token|digest|credentialsJson/)
  })

  it('deduplicates across changes of selected chat and does not replay unknown sends', () => {
    const { storage } = fixture()
    const inbox = new AgentInbox(storage.getDatabase())
    expect(inbox.enqueue('im', 1, 'connection/channel/ts', { text: 'A' })).toBe(true)
    expect(inbox.enqueue('im', 2, 'connection/channel/ts', { text: 'A' })).toBe(false)
    inbox.claim('im', 1, 'first')
    expect(inbox.recover('im')).toEqual([1])
    inbox.claim('im', 1, 'second')
    inbox.mark('im', 1, 'second', 'start')
    expect(inbox.recover('im')).toEqual([])
    expect(storage.getDatabase().prepare("SELECT state FROM agent_inbox WHERE policy='im'").pluck().get()).toBe(
      'uncertain',
    )
  })

  it('accepts a button only once and only from its originating channel', async () => {
    const paginator = new ChoicePaginator()
    let action = ''
    const selected = paginator.start('1:77:0', 'Select', [{ id: 'yes', label: 'Yes' }], {
      async send(view) {
        action = view.choices[0].actionId
        return '1'
      },
      async edit() {},
      async finalize() {},
    })
    expect(await paginator.dispatch(action, '1:78:0')).toBe('unknown')
    expect(await paginator.dispatch(action, '1:77:0')).toBe('choice')
    expect(await selected).toBe('yes')
    expect(await paginator.dispatch(action, '1:77:0')).toBe('unknown')
  })
})

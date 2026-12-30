import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { UNREAD_CAP } from '../types/channel.js'

const { SqliteStorage } = await import('./sqlite.js')
const { channelRoutes } = await import('../routes/channel.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'operon-channel-unread-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

// better-sqlite3 is built for Electron's Node; under a plain Node it does not load. Run with
// `ELECTRON_RUN_AS_NODE=1 electron node_modules/vitest/vitest.mjs run <this file>` to cover it.
let opened: InstanceType<typeof SqliteStorage> | undefined
try {
  opened = new SqliteStorage(path.join(dir, 'test.db'))
} catch {
  opened = undefined
}
const storage = opened as InstanceType<typeof SqliteStorage>

let seq = 0
function setup() {
  seq += 1
  const project = storage.createProject({ name: `p${seq}`, rootPath: `/p${seq}` })
  const channel = storage.createChannel({ projectId: project.id, name: `general${seq}` })
  const agent = storage.createAgent({ name: `luna${seq}`, provider: 'codex', model: 'gpt' })
  const post = (senderType: 'human' | 'agent' | 'system', threadRootId: number | null = null) =>
    storage.createMessage({
      channelId: channel.id,
      threadRootId,
      senderType,
      senderId: senderType === 'agent' ? agent.id : null,
      senderName: senderType,
      content: 'x',
    })
  return { channel, post, agent }
}

describe.skipIf(!opened)('channel unread for the person', () => {
  it('counts only agent messages in the main timeline, past the cursor', () => {
    const { channel, post } = setup()
    post('human')
    post('system')
    post('agent')
    post('agent')
    expect(storage.getChannelUnread(channel.id)).toEqual({ channelId: channel.id, unread: 2, threads: {} })

    storage.markChannelRead(channel.id)
    expect(storage.getChannelUnread(channel.id)?.unread).toBe(0)
    expect(storage.listChannelUnread().some((u) => u.channelId === channel.id)).toBe(false)
  })

  it('keeps thread replies out of the channel count and per thread instead', () => {
    const { channel, post } = setup()
    const root = post('human')
    post('agent', root.id)
    post('agent', root.id)
    post('human', root.id)
    const unread = storage.getChannelUnread(channel.id)
    expect(unread?.unread).toBe(0)
    expect(unread?.threads).toEqual({ [root.id]: 2 })
    expect(storage.listChannelUnread().find((u) => u.channelId === channel.id)?.threads).toEqual({ [root.id]: 2 })

    storage.markThreadRead(root.id)
    expect(storage.getChannelUnread(channel.id)?.threads).toEqual({})
  })

  it('never moves a cursor backwards', () => {
    const { channel, post } = setup()
    const first = post('agent')
    post('agent')
    storage.markChannelRead(channel.id)
    storage.markChannelRead(channel.id, first.id)
    expect(storage.getChannelUnread(channel.id)?.unread).toBe(0)
  })

  it('reads up to a given message', () => {
    const { channel, post } = setup()
    const first = post('agent')
    post('agent')
    storage.markChannelRead(channel.id, first.id)
    expect(storage.getChannelUnread(channel.id)?.unread).toBe(1)
  })

  it('stops counting at the cap', () => {
    const { channel, post } = setup()
    for (let i = 0; i < UNREAD_CAP + 5; i++) post('agent')
    expect(storage.getChannelUnread(channel.id)?.unread).toBe(UNREAD_CAP)
  })

  it('archives without losing members, messages, replies or unread cursors', async () => {
    const { channel, post, agent } = setup()
    storage.addMember(channel.id, agent.id)
    const root = post('agent')
    storage.markChannelRead(channel.id)
    const reply = post('agent', root.id)
    post('agent')
    const router = channelRoutes(storage)
    const url = '/' + channel.id
    const send = (path: string) => router.request(url + path, { method: 'POST' })
    expect((await send('/archive')).status).toBe(200)
    expect(storage.listChannels(channel.projectId)).toEqual([])
    expect(storage.listChannels(channel.projectId, true)).toEqual([channel])
    expect(storage.getChannelUnread(channel.id)).toBeNull()
    expect(storage.listChannelUnread().some((u) => u.channelId === channel.id)).toBe(false)
    expect((await send('/messages')).status).toBe(409)
    const duplicate = await router.request('/', {
      method: 'POST',
      body: JSON.stringify({ projectId: channel.projectId, name: channel.name }),
    })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.text()).toContain('archived')
    expect((await send('/restore')).status).toBe(200)
    expect(storage.getChannel(channel.id)).toEqual(channel)
    expect(storage.listMembers(channel.id)[0].agentId).toBe(agent.id)
    expect(storage.listThreadReplies(root.id)[0].id).toBe(reply.id)
    expect(storage.getChannelUnread(channel.id)).toEqual({
      channelId: channel.id,
      unread: 1,
      threads: { [root.id]: 1 },
    })
    expect((await router.request(url, { method: 'DELETE' })).status).toBe(200)
    expect(storage.listChannels(channel.projectId, true)).toEqual([channel])
  })
})

import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScopedChat } from '../../src/types/channel'
import { test, expect, fakeOnly, resetServerState } from '../ci-fixtures'

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`

test('one bot receives channel and thread messages in separate chats and resets only the channel', async ({
  request,
}) => {
  fakeOnly()
  await resetServerState()
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'operon-channel-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd: root })
  git('init', '-b', 'main')
  git('commit', '--allow-empty', '-m', 'init')
  const post = async (path: string, data: object) => {
    const response = await request.post(api + path, { data })
    expect(response.ok(), await response.text()).toBe(true)
    return response.json()
  }
  const { project } = await post('/projects', { name: 'Channels', rootPath: root })
  const { agent } = await post('/agents', { name: 'Bee', provider: 'fake', model: 'fake-1', instructions: '' })
  const { channel } = await post('/channels', { projectId: project.id, name: 'discuss' })
  const route = '/channels/' + channel.id
  await post(route + '/members', { agentId: agent.id })
  const chats = async (): Promise<ScopedChat[]> =>
    (await (await request.get(api + '/agents/' + agent.id + '/sessions')).json()).sessions
  const history = async (id: number) => (await request.get(api + '/chat-history/' + id)).text()
  const say = (content: string, suffix = '') =>
    post(route + '/messages' + suffix, { senderType: 'human', senderName: 'Human', content })
  expect(await chats()).toEqual([])
  const [first] = await Promise.all([say('channel-alpha'), say('channel-beta')])
  await expect.poll(async () => (await chats()).map((c) => c.status)).toEqual(['idle'])
  const [main] = await chats()
  expect(await history(main.id)).toContain('channel-alpha')
  expect(await history(main.id)).toContain('channel-beta')
  await say('@Bee thread-delta', '/' + first.message.id + '/replies')
  await expect.poll(async () => (await chats()).find((c) => c.scopeKind === 'thread')?.status).toBe('idle')
  const thread = (await chats()).find((c) => c.scopeKind === 'thread')!
  expect(thread.id).not.toBe(main.id)
  expect(await history(thread.id)).toContain('thread-delta')
  expect(await history(main.id)).not.toContain('thread-delta')
  await post('/scoped-chats/' + main.id + '/reset', {})
  const next = (await chats()).find((c) => c.scopeKind === 'app')!
  expect(next.id).not.toBe(main.id)
  expect((await chats()).find((c) => c.scopeKind === 'thread')?.id).toBe(thread.id)
  expect((await request.delete(api + '/chat-history/' + main.id)).status()).toBe(409)
  expect((await request.post(api + '/scoped-chats/' + main.id + '/reset')).status()).toBe(404)
  await say('channel-gamma')
  await expect.poll(async () => (await chats()).find((c) => c.id === next.id)?.status).toBe('idle')
  expect(await history(next.id)).toContain('channel-gamma')
  expect(await history(main.id)).not.toContain('channel-gamma')
})

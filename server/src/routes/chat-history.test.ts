import { describe, expect, it, vi } from 'vitest'
import { chatHistoryRoutes } from './chat-history.js'

const { getSessionSummary } = vi.hoisted(() => ({ getSessionSummary: vi.fn() }))

vi.mock('../services/operon-runtime/index.js', () => ({
  getOperonHarness: async () => ({ sessions: { summary: getSessionSummary } }),
  loadedOperonSession: () => undefined,
}))

vi.mock('../services/ssh-environments.js', () => ({
  getSshEnvironment: () => ({ cwd: '/home/admin/new-default' }),
}))

type Storage = Parameters<typeof chatHistoryRoutes>[0]

const storage = {
  getChatMessages: () => ({ messages: [], total: 0, hasMore: false, nextCursor: undefined }),
  getChatMeta: () => ({
    id: 7,
    model: 'opus',
    providerId: 'claude-code',
    thinkingLevel: 'high',
    updatedAt: 1,
    metadata: { modeId: 'auto' },
  }),
} as unknown as Storage

it('creates a voice-first chat with the selected workspace and agent settings', async () => {
  const createChat = vi.fn(() => 23)
  const response = await chatHistoryRoutes({ ...storage, createChat }).request('/', {
    method: 'POST',
    body: JSON.stringify({ workspaceId: 1, providerId: 'codex', model: 'test', modeId: 'auto', thinkingLevel: 'high' }),
  })
  expect(await response.json()).toEqual({ success: true, chatId: 23 })
  expect(createChat).toHaveBeenCalledWith(
    expect.objectContaining({
      tp: 'chat',
      workspaceId: 1,
      providerId: 'codex',
      model: 'test',
      metadata: { modeId: 'auto' },
      thinkingLevel: 'high',
      messages: [],
    }),
  )
})

describe('GET /chat-history/:chatId', () => {
  it.each(['home', 'activity'])('returns only the notification sender of a Bot %s chat', async (kind) => {
    const bot = { id: 17, name: 'Mira', avatarId: 'fox:hearts' }
    const getAgent = vi.fn(() => ({ ...bot, instructions: 'Private instructions' }))
    const routes = chatHistoryRoutes({
      ...storage,
      getChatMeta: () => ({ ...storage.getChatMeta(7)!, botId: kind === 'activity' ? bot.id : undefined }),
      coordinators: {
        owner: () => (kind === 'home' ? { kind: 'bot', botId: bot.id } : undefined),
        storage: { getAgent },
      } as unknown as Storage['coordinators'],
    })
    const latest = await (await routes.request('/7?limit=50')).json()
    expect(latest).toHaveProperty('bot', bot)
    expect(getAgent).toHaveBeenCalledWith(bot.id)
    const older = await (await routes.request('/7?limit=50&before=100')).json()
    expect(older).not.toHaveProperty('bot')
    expect(getAgent).toHaveBeenCalledTimes(1)
  })

  it('returns the mode the chat last ran in, so it reopens in it', async () => {
    const response = await chatHistoryRoutes(storage).request('/7?limit=50')
    expect(await response.json()).toMatchObject({ providerId: 'claude-code', thinkingLevel: 'high', modeId: 'auto' })
  })

  it('returns the original work directory of a closed SSH session', async () => {
    getSessionSummary.mockResolvedValueOnce({ workDir: '/home/admin/operon-broker' })
    const sshEnvironment = { id: 'ssh-id', name: 'Tokyo Broker' }
    const sshStorage = {
      ...storage,
      getChatMeta: () => ({
        ...storage.getChatMeta(7)!,
        sessionId: 'persisted-session',
        metadata: { sshEnvironment },
      }),
    }
    const response = await chatHistoryRoutes(sshStorage).request('/7?limit=50')
    expect(await response.json()).toMatchObject({
      sshEnvironment: { ...sshEnvironment, cwd: '/home/admin/operon-broker' },
    })
    expect(getSessionSummary).toHaveBeenCalledWith('persisted-session')
  })

  it('flags when the workspace a chat belonged to has been removed', async () => {
    const removedStorage = {
      ...storage,
      getChatMeta: () => ({ ...storage.getChatMeta(7)!, workspaceId: 42 }),
      getWorkspace: () => null,
    } as unknown as Storage
    const removedRes = await chatHistoryRoutes(removedStorage).request('/7?limit=50')
    expect(await removedRes.json()).toMatchObject({ workspaceId: 42, workspaceRemoved: true })

    const activeStorage = {
      ...storage,
      getChatMeta: () => ({ ...storage.getChatMeta(7)!, workspaceId: 42 }),
      getWorkspace: () => ({ id: 42 }),
    } as unknown as Storage
    const activeRes = await chatHistoryRoutes(activeStorage).request('/7?limit=50')
    const activeBody = (await activeRes.json()) as Record<string, unknown>
    expect(activeBody.workspaceId).toBe(42)
    expect(activeBody.workspaceRemoved).toBeUndefined()
  })

  it('returns parentChat info for external-agent child sessions', async () => {
    const parentStorage = {
      ...storage,
      getChatMeta: (id: number) =>
        id === 7
          ? {
              ...storage.getChatMeta(7)!,
              metadata: { externalAgent: { agentId: 'a1', parentChatId: 3, description: 'child' } },
            }
          : id === 3
            ? {
                tp: 'chat',
                title: 'Lead conversation',
                workspaceId: 10,
                providerId: 'claude-code',
                updatedAt: 1,
              }
            : undefined,
    } as unknown as Storage
    const res = await chatHistoryRoutes(parentStorage).request('/7?limit=50')
    expect(await res.json()).toMatchObject({
      parentChat: {
        chatId: 3,
        title: 'Lead conversation',
        workspaceId: 10,
        providerId: 'claude-code',
      },
    })
  })
})

describe('GET /chat-history/:chatId with known messages', () => {
  const message = (id: string, text: string) => ({ id, role: 'assistant', parts: [{ type: 'text', text }] })
  const read = async (messages: unknown[], known = '') => {
    const routes = chatHistoryRoutes({
      ...storage,
      getChatMessages: () => ({ messages, total: messages.length, hasMore: false }),
    } as unknown as Storage)
    return (await (await routes.request(`/7?limit=20&known=${known}`)).json()) as {
      messages: unknown[]
      digests: string[]
    }
  }

  it('leaves out the ones the client holds, and sends one that changed', async () => {
    const first = await read([message('a', 'one'), message('b', 'two')])
    expect(first.messages).toEqual([message('a', 'one'), message('b', 'two')])
    const again = await read(
      [message('a', 'one'), message('b', 'two, longer'), message('c', 'three')],
      first.digests.join(','),
    )
    expect(again.messages).toEqual([null, message('b', 'two, longer'), message('c', 'three')])
    expect(again.digests[0]).toBe(first.digests[0])
    expect(new Set(again.digests).size).toBe(3)
  })
})

describe('POST /chat-history/:chatId/messages/:messageId/parts', () => {
  const getChatMessageParts = vi.fn(() => [{ position: 4, part: { type: 'text', text: 'four' } }])
  const read = (body: unknown) =>
    chatHistoryRoutes({ ...storage, getChatMessageParts } as unknown as Storage).request('/7/messages/a%2F1/parts', {
      method: 'POST',
      body: JSON.stringify(body),
    })

  it('answers with the parts found, each with its position', async () => {
    const response = await read({ positions: [4, 5] })
    expect(await response.json()).toEqual({ parts: [{ position: 4, part: { type: 'text', text: 'four' } }] })
    expect(getChatMessageParts).toHaveBeenCalledWith(7, 'a/1', [4, 5])
  })

  it.each([{}, { positions: '4' }, { positions: [-1] }, { positions: [1.5] }])('refuses %j', async (body) => {
    expect((await read(body)).status).toBe(400)
  })
})

describe('GET /chat-history/search', () => {
  it('searches instead of reading "search" as a chat id', async () => {
    const searchChats = vi.fn(async () => [{ chatId: 3, title: 'Found' }])
    const response = await chatHistoryRoutes({ ...storage, searchChats } as unknown as Storage).request(
      '/search?q=%E5%AD%97%E4%BD%93&limit=10',
    )
    expect(await response.json()).toEqual([{ chatId: 3, title: 'Found' }])
    expect(searchChats).toHaveBeenCalledWith('字体', 10, expect.any(AbortSignal))
  })

  it('leaves the limit to storage when none is given', async () => {
    const searchChats = vi.fn(async () => [])
    await chatHistoryRoutes({ ...storage, searchChats } as unknown as Storage).request('/search?q=abc')
    expect(searchChats).toHaveBeenCalledWith('abc', undefined, expect.any(AbortSignal))
  })
})

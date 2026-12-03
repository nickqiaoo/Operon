import { describe, expect, it, vi } from 'vitest'
import { chatHistoryRoutes } from './chat-history.js'

const { getSessionSummary } = vi.hoisted(() => ({ getSessionSummary: vi.fn() }))

vi.mock('../services/operon-runtime/index.js', () => ({
  getOperonHarness: async () => ({ getSessionSummary }),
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

describe('GET /chat-history/:chatId', () => {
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
})

describe('GET /chat-history/:chatId with known messages', () => {
  const message = (id: string, text: string) => ({ id, role: 'assistant', parts: [{ type: 'text', text }] })
  const read = async (messages: unknown[], known = '') => {
    const routes = chatHistoryRoutes({ ...storage, getChatMessages: () => ({ messages, total: messages.length, hasMore: false }) } as unknown as Storage)
    return await (await routes.request(`/7?limit=20&known=${known}`)).json() as { messages: unknown[]; digests: string[] }
  }

  it('leaves out the ones the client holds, and sends one that changed', async () => {
    const first = await read([message('a', 'one'), message('b', 'two')])
    expect(first.messages).toEqual([message('a', 'one'), message('b', 'two')])
    const again = await read([message('a', 'one'), message('b', 'two, longer'), message('c', 'three')], first.digests.join(','))
    expect(again.messages).toEqual([null, message('b', 'two, longer'), message('c', 'three')])
    expect(again.digests[0]).toBe(first.digests[0])
    expect(new Set(again.digests).size).toBe(3)
  })
})

describe('GET /chat-history/search', () => {
  it('searches instead of reading "search" as a chat id', async () => {
    const searchChats = vi.fn(() => [{ chatId: 3, title: 'Found' }])
    const response = await chatHistoryRoutes({ ...storage, searchChats } as unknown as Storage)
      .request('/search?q=%E5%AD%97%E4%BD%93&limit=10')
    expect(await response.json()).toEqual([{ chatId: 3, title: 'Found' }])
    expect(searchChats).toHaveBeenCalledWith('字体', 10)
  })

  it('leaves the limit to storage when none is given', async () => {
    const searchChats = vi.fn(() => [])
    await chatHistoryRoutes({ ...storage, searchChats } as unknown as Storage).request('/search?q=abc')
    expect(searchChats).toHaveBeenCalledWith('abc', undefined)
  })
})

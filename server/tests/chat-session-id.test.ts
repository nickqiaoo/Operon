import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { FakeRuntimeProvider } from '@operon/agent-runtime/testing'
import type { AgentSession } from '@operon/agent-runtime'
import { runChatTurn } from '../src/services/ai/chat-flow.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import { makeTestApp, type TestApp } from './helpers/make-app.js'

let app: TestApp
beforeAll(async () => {
  app = await makeTestApp()
}, 30_000)
afterAll(() => app?.cleanup())
afterEach(async () => {
  vi.restoreAllMocks()
  await shutdown()
})

function send(id: string, chatId?: number) {
  return runChatTurn({
    chatId,
    providerId: 'fake',
    modelId: 'fake-1',
    workspaceId: app.workspaceId,
    skipSnapshot: true,
    messages: [{ id, role: 'user', parts: [{ type: 'text', text: id }] }],
  })
}

it.each(['creation', 'event'] as const)(
  'saves the ID at %s before the first token and resumes after eviction',
  async (when) => {
    let notify: ((id: string) => void) | undefined
    const unsubscribe = vi.fn()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const session: AgentSession = {
      id: when === 'creation' ? 'native' : undefined,
      onSessionId(listener) {
        notify = listener
        return unsubscribe
      },
      async *send() {
        if (when === 'event') notify?.('native')
        await gate
      },
      abort: release,
      close: async () => {},
      respond: () => false,
    }
    const create = vi.spyOn(FakeRuntimeProvider.prototype, 'createSession').mockResolvedValue(session)
    const update = vi.spyOn(app.storage, 'updateChatSessionId')
    const first = await send('first')
    try {
      await vi.waitFor(() => expect(app.storage.getChatMeta(first.chatId)?.sessionId).toBe('native'))
      expect(app.storage.getChatEntry(first.chatId)?.messages).toHaveLength(1)
      notify?.('native')
      expect(update).toHaveBeenCalledTimes(1)
      await getSessionManager().destroy(first.chatId, 'rebuild')
      notify?.('stale')
    } finally {
      release()
      await first.ended
    }
    expect(unsubscribe).toHaveBeenCalledOnce()
    const next = await send('continue', first.chatId)
    await next.ended
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ resume: 'native' }))
  },
)

it('retries a failed ID write at the first reply checkpoint while the turn is still running', async () => {
  const update = vi.spyOn(app.storage, 'updateChatSessionId').mockImplementationOnce(() => {
    throw new Error('temporary write failure')
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(FakeRuntimeProvider.prototype, 'createSession').mockResolvedValue({
    id: 'retry-me',
    async *send() {
      yield { type: 'start' }
      yield { type: 'text-start', id: 't' }
      yield { type: 'text-delta', id: 't', text: 'Working' }
      yield { type: 'text-end', id: 't' }
      await gate
    },
    abort: release,
    close: async () => {},
    respond: () => false,
  })
  const turn = await send('retry')
  try {
    await vi.waitFor(() => expect(app.storage.getChatEntry(turn.chatId)?.messages).toHaveLength(2), { timeout: 3000 })
    expect(app.storage.getChatMeta(turn.chatId)?.sessionId).toBe('retry-me')
    expect(update).toHaveBeenCalledTimes(2)
  } finally {
    release()
    await turn.ended
  }
  expect(update).toHaveBeenCalledTimes(2)
})

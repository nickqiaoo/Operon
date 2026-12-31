import * as state from '../services/ai/state.js'
import { describe, expect, it, vi } from 'vitest'
import { aiRoutes } from './ai.js'
import { beginChatTurn, emitChatTurnFinished, markChatTurnReady } from '../services/ai/chat-turn-lifecycle.js'
import { TurnStream } from '../services/ai/turn-stream.js'

// These endpoints only touch the in-memory turn registry, so the storage the
// router takes for the /chat POST path is never reached here.
const storage = {} as unknown as Parameters<typeof aiRoutes>[0]

const finish = (chatId: number, turnId: string) => emitChatTurnFinished({ chatId, turnId, status: 'completed' })

describe('GET /chat/stream/:chatId', () => {
  it('returns 204 when the chat has no turn, so the SDK treats it as nothing to resume', async () => {
    const response = await aiRoutes(storage).request('/chat/stream/1234')
    expect(response.status).toBe(204)
  })

  it("answers with the turn's reply so far as a UI message stream the SDK decodes", async () => {
    const stream = new TurnStream('r1', 'm1')
    beginChatTurn(4242, 'r1', { stream })
    stream.publish({ type: 'start', messageId: 'm1' })
    stream.publish({ type: 'text-start', id: 't' })
    stream.publish({ type: 'text-delta', id: 't', delta: 'Hel' })
    stream.publish({ type: 'text-delta', id: 't', delta: 'lo' })
    stream.end()
    finish(4242, 'r1')

    const response = await aiRoutes(storage).request('/chat/stream/4242')

    expect(response.status).toBe(200)
    expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    // Only the POST that opened the turn names its chat.
    expect(response.headers.get('X-Chat-Id')).toBeNull()
    const body = await response.text()
    expect(body).toContain('"delta":"Hello"')
    expect(body).toContain('data: [DONE]')
  })

  it('names the turn and its reply, the same turn the status stream announces', async () => {
    const stream = new TurnStream('r2', 'm2')
    beginChatTurn(4545, 'r2', { stream })

    const response = await aiRoutes(storage).request('/chat/stream/4545')

    expect(response.headers.get('X-Turn-Id')).toBe('r2')
    expect(response.headers.get('X-Message-Id')).toBe('m2')
    await response.body?.cancel()
    stream.end()
    finish(4545, 'r2')
  })

  it('leaves out saved steps only when asked to', async () => {
    const stream = new TurnStream('r3', 'm3')
    stream.settled = new Set([0])
    beginChatTurn(4747, 'r3', { stream })
    stream.publish({ type: 'start', messageId: 'm3' })
    stream.publish({ type: 'text-start', id: 'a' })
    stream.publish({ type: 'text-delta', id: 'a', delta: 'saved' })
    stream.publish({ type: 'text-end', id: 'a' })
    stream.publish({ type: 'text-start', id: 'b' })
    stream.end()
    finish(4747, 'r3')

    const read = async (query: string) => (await aiRoutes(storage).request(`/chat/stream/4747${query}`)).text()
    expect(await read('')).toContain('saved')
    expect(await read('')).not.toContain('data-reply-parts')
    const unsaved = await read('?unsaved=1')
    expect(unsaved).not.toContain('"delta":"saved"')
    expect(unsaved).toContain('"data":{"messageId":"m3","count":2,"sent":[1]}')
  })

  it('returns 204 for a turn kept off screen', async () => {
    beginChatTurn(4646, 'compact')
    const response = await aiRoutes(storage).request('/chat/stream/4646')
    expect(response.status).toBe(204)
    finish(4646, 'compact')
  })
})

describe('GET /chat/status (every chat on one stream)', () => {
  const readFrame = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => {
    const { value } = await reader.read()
    return new TextDecoder().decode(value)
  }

  it('opens with a snapshot of every chat that has a turn — still starting included', async () => {
    beginChatTurn(5151, 'r1')

    const response = await aiRoutes(storage).request('/chat/status')
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()

    const frame = await readFrame(reader)
    expect(frame).toContain('"type":"sync"')
    expect(frame).toContain('"chatId":5151')
    expect(frame).toContain('"turnId":"r1"')

    await reader.cancel()
    finish(5151, 'r1')
  })

  it('identifies bot homes, project assignments and channel work without surfacing heartbeat checks', async () => {
    const chats = [5161, 5162, 5163, 5164]
    const mock = vi.spyOn(state, 'getChatStorage').mockReturnValue({
      coordinators: {
        owner: (id: number) => (id === 5161 ? { kind: 'bot', botId: 7 } : id === 50 ? { kind: 'project' } : undefined),
        storage: { getChatScope: (id: number) => (id === 5163 ? { agentId: 8 } : null) },
      },
      getChatMeta: (id: number) => {
        if (id === 5162)
          return { metadata: { externalAgent: { parentChatId: 50, botId: 9, description: 'Review PR' } } }
        if (id === 5164) return { metadata: { externalAgent: { parentChatId: 5161, worker: 'heartbeat' } } }
        return { title: id === 5161 ? 'Astra' : '#Updates' }
      },
    } as unknown as ReturnType<typeof state.getChatStorage>)
    try {
      for (const id of chats) beginChatTurn(id, 'work')
      const reader = (await aiRoutes(storage).request('/chat/status')).body!.getReader()
      const frame = await readFrame(reader)
      await reader.cancel()
      const { turns } = JSON.parse(frame.slice(frame.indexOf('{')))
      expect(turns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ chatId: 5161, botId: 7, workTitle: 'Astra' }),
          expect.objectContaining({ chatId: 5162, botId: 9, workTitle: 'Review PR' }),
          expect.objectContaining({ chatId: 5163, botId: 8, workTitle: '#Updates' }),
          expect.objectContaining({ chatId: 5164, workTitle: null }),
        ]),
      )
    } finally {
      mock.mockRestore()
      for (const id of chats) finish(id, 'work')
    }
  })

  it('omits idle chats from the snapshot — absence is how a client reads "no turn"', async () => {
    beginChatTurn(5252, 'r1')
    finish(5252, 'r1')

    const response = await aiRoutes(storage).request('/chat/status')
    const reader = response.body!.getReader()

    expect(await readFrame(reader)).not.toContain('"chatId":5252')
    await reader.cancel()
  })

  it('pushes turn start and end for a chat the connection never named', async () => {
    const response = await aiRoutes(storage).request('/chat/status')
    const reader = response.body!.getReader()
    await readFrame(reader) // sync

    // The handler registers its listener as it runs, which `request()` does not
    // wait for. Yield once so this models a client that connected earlier, not a
    // race the real world doesn't have.
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Started AFTER connecting: the whole point of one stream for every chat.
    beginChatTurn(5353, 'r1')
    const started = await readFrame(reader)
    expect(started).toContain('"type":"turn"')
    expect(started).toContain('"chatId":5353')
    expect(started).toContain('"active":true')

    markChatTurnReady(5353, 'r1')
    finish(5353, 'r1')
    const ended = await readFrame(reader)
    expect(ended).toContain('"chatId":5353')
    expect(ended).toContain('"active":false')

    await reader.cancel()
  })
})

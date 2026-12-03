import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpClient, type ApiTransport } from './api-client'

const transport: ApiTransport = {
  baseUrl: async () => 'http://server/api',
  baseUrlSync: () => 'http://server/api',
  authHeaders: () => ({}),
  withTokenQuery: (url) => url,
}

const message = (id: string, text = id) => ({ id, role: 'assistant', parts: [{ type: 'text', text }] })

/** A node holding one chat, whose messages' digests are their own text. */
function node(messages: () => Array<ReturnType<typeof message>>) {
  const sent: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const known = new Set((url.searchParams.get('known') ?? '').split(','))
    const page = messages().slice(-Number(url.searchParams.get('limit')))
    const body = page.map((m) => (known.has(m.parts[0]!.text) ? null : m))
    sent.push(body.map((m) => m?.parts[0]?.text ?? '-').join(' '))
    return Response.json({ messages: body, digests: page.map((m) => m.parts[0]!.text), hasMore: false })
  })
  return sent
}

afterEach(() => vi.restoreAllMocks())

describe('chatHistoryGet', () => {
  it('reads the tail again for only what changed, and still returns all of it', async () => {
    let messages = [message('a'), message('b'), message('c')]
    const sent = node(() => messages)
    const { chatHistoryGet } = createHttpClient(transport)
    expect((await chatHistoryGet(1, { limit: 2 })).messages).toEqual(messages.slice(1))
    expect((await chatHistoryGet(1, { limit: 3 })).messages).toEqual(messages)
    messages = [message('a'), message('b'), message('c', 'c2'), message('d')]
    expect((await chatHistoryGet(1, { limit: 4 })).messages).toEqual(messages)
    expect(sent).toEqual(['b c', 'a - -', '- - c2 d'])
  })

  it('keeps chats apart, and older pages out of it', async () => {
    const sent = node(() => [message('a')])
    const { chatHistoryGet } = createHttpClient(transport)
    await chatHistoryGet(1, { limit: 5 })
    await chatHistoryGet(2, { limit: 5 })
    await chatHistoryGet(1, { limit: 5, before: 3 })
    expect(sent).toEqual(['a', 'a', 'a'])
  })

  it('reads a full answer from a node that sends no digests', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ messages: [message('a')] }))
    const { chatHistoryGet } = createHttpClient(transport)
    await chatHistoryGet(1, { limit: 5 })
    expect((await chatHistoryGet(1, { limit: 5 })).messages).toEqual([message('a')])
  })
})

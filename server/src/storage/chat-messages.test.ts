import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { chatHistoryRoutes } from '../routes/chat-history.js'
import { SqliteStorage } from './sqlite.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'operon-chat-messages-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

// better-sqlite3 is built for Electron's Node; under a plain Node it does not load. Run with
// `ELECTRON_RUN_AS_NODE=1 electron node_modules/vitest/vitest.mjs run <this file>` to cover it.
let opened: SqliteStorage | undefined
try {
  opened = new SqliteStorage(path.join(dir, 'test.db'))
} catch {
  opened = undefined
}
const storage = opened as SqliteStorage

interface Msg {
  id: string
  role: string
  parts: Array<Record<string, unknown>>
  metadata?: unknown
}

const msg = (id: string, role: 'user' | 'assistant', ...texts: string[]): Msg => ({
  id,
  role,
  parts: texts.map((text) => ({ type: 'text', text })),
})

const newChat = (...messages: Msg[]): number =>
  storage.createChat({ tp: 'chat', title: 'Chat', updatedAt: 1, messages })

const messagesOf = (chatId: number): Msg[] => storage.getChatEntry(chatId)?.messages as Msg[]
const ids = (chatId: number): string[] => messagesOf(chatId).map((m) => m.id)
const texts = (chatId: number, id: string): unknown[] =>
  messagesOf(chatId)
    .find((m) => m.id === id)!
    .parts.map((p) => p.text)
const partRows = (): number =>
  (storage.getDatabase().prepare('SELECT COUNT(*) AS n FROM chat_message_parts').get() as { n: number }).n

describe.skipIf(!opened)('workspace chat history paging', () => {
  it('opts in to one short, finished text preview per chat on either kind of page', async () => {
    const workspaceId = 403
    const create = (updatedAt: number, ...messages: Msg[]) =>
      storage.createChat({ tp: 'chat', workspaceId, title: 'Chat', updatedAt, messages })
    const empty = create(1)
    const long = create(2, msg('q', 'user', '文'.repeat(300)))
    const quoted = create(3, msg('q', 'user', '[File: a.txt]\nquoted\n[/File]\nReview this'))
    const truncated = create(4, msg('q', 'user', '[File: a.txt]\n' + 'private'.repeat(100) + '\n[/File]\nRead'))
    const latest = create(
      5,
      msg('q', 'user', 'Question'),
      {
        id: 'a',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'First step' },
          { type: 'text', state: 'done', text: 'All\n  done' },
          { type: 'dynamic-tool', state: 'output-available', input: { text: 'command' }, output: 'log' },
          { type: 'reasoning', text: 'reasoning' },
          { type: 'text', state: 'streaming', text: 'unfinished' },
        ],
      },
      { id: 's', role: 'system', parts: [{ type: 'text', text: 'system' }] },
      msg('event', 'user', '<background-task-done />'),
    )

    const history = chatHistoryRoutes(storage)
    const path = `/?workspaceId=${workspaceId}&limit=3`
    const legacy = (await (await history.request(path)).json()) as unknown[]
    expect(legacy[0]).not.toHaveProperty('preview')
    const page = (await (await history.request(path + '&preview=1&cursor=')).json()) as { items: unknown[] }
    expect(page.items).toMatchObject([
      { id: latest, preview: 'All done' },
      { id: truncated },
      { id: quoted, preview: 'Review this' },
    ])
    expect(page.items[1]).not.toHaveProperty('preview')
    const more = (await (await history.request(path + '&preview=1&offset=3')).json()) as unknown[]
    expect(more).toMatchObject([{ id: long, preview: '文'.repeat(160) }, { id: empty }])
    expect(more[1]).not.toHaveProperty('preview')
    expect((await history.request('/?preview=1&limit=101')).status).toBe(400)
  })

  it('uses an exclusive boundary for tied timestamps and keeps the legacy array response', async () => {
    const workspaceId = 401
    const insertChat = (updatedAt: number, ws = workspaceId) =>
      storage.createChat({ tp: 'chat', title: 'Chat', workspaceId: ws, updatedAt })
    const oldest = insertChat(10)
    const firstTie = insertChat(20)
    const secondTie = insertChat(20)
    storage.updateChatSessionId(secondTie, 'internal')
    const newest = insertChat(30)
    insertChat(40, 402)
    storage.createChat({ tp: 'side', title: 'Side chat', workspaceId, updatedAt: 40 })

    const history = chatHistoryRoutes(storage)
    const path = `/?workspaceId=${workspaceId}&tp=chat&limit=2`
    const first = await history.request(`${path}&cursor=`)
    expect(first.status).toBe(200)
    const boundary = `20:${secondTie}`
    const firstPage = (await first.json()) as { items: unknown[] }
    expect(firstPage).toMatchObject({ items: [{ id: newest }, { id: secondTie }], nextCursor: boundary })
    expect(firstPage.items[1]).not.toHaveProperty('sessionId')

    insertChat(50)
    const second = await history.request(`${path}&cursor=${encodeURIComponent(boundary)}`)
    expect(await second.json()).toMatchObject({ items: [{ id: firstTie }, { id: oldest }], nextCursor: null })

    const legacy = await history.request(`${path}&offset=2`)
    expect(await legacy.json()).toMatchObject([{ id: secondTie }, { id: firstTie }])
    const invalid = await history.request(`${path}&cursor=invalid`)
    expect(invalid.status).toBe(400)
  })
})

describe.skipIf(!opened)('chat message storage', () => {
  it('stores a message as head + parts and reads it back unchanged', () => {
    const message = {
      id: 'a1',
      role: 'assistant',
      metadata: { model: 'x' },
      content: 'legacy',
      parts: [
        { type: 'step-start' },
        { type: 'text', text: 'hi', state: 'done' },
        { type: 'dynamic-tool', toolCallId: 't', state: 'output-available', input: { q: 1 }, output: [1, 2] },
      ],
    }
    const chatId = newChat(msg('u1', 'user', 'hello'), message as Msg)
    expect(messagesOf(chatId)).toEqual([msg('u1', 'user', 'hello'), message])
  })

  it('appends a new id, then replaces it in place, writing only the parts it is given', () => {
    const chatId = newChat(msg('u1', 'user', 'q'))
    storage.putChatMessage(chatId, { message: msg('a1', 'assistant', 'one', 'two'), updatedAt: 2 })
    const result = storage.putChatMessage(chatId, {
      message: msg('a1', 'assistant', 'ONE', 'TWO', 'three'),
      partIndices: [1, 2],
      updatedAt: 3,
    })
    expect(result).toEqual({ written: true, bytes: expect.any(Number) })
    expect(ids(chatId)).toEqual(['u1', 'a1'])
    // Part 0 was not listed, so the stored one stays.
    expect(texts(chatId, 'a1')).toEqual(['one', 'TWO', 'three'])
  })

  it('drops stored parts past the end of a shorter message', () => {
    const chatId = newChat(msg('a1', 'assistant', 'a', 'b', 'c'))
    storage.putChatMessage(chatId, { message: msg('a1', 'assistant', 'a'), partIndices: [] })
    expect(texts(chatId, 'a1')).toEqual(['a'])
  })

  it('puts a steer ahead of the reply being written, which is the last message', () => {
    const chatId = newChat(msg('u1', 'user', 'q'), msg('a1', 'assistant', 'partial'))
    storage.putChatMessage(chatId, { message: msg('s1', 'user', 'steer 1'), before: 'a1' })
    storage.putChatMessage(chatId, { message: msg('s2', 'user', 'steer 2'), before: 'a1' })
    expect(ids(chatId)).toEqual(['u1', 's1', 's2', 'a1'])
    expect(texts(chatId, 'a1')).toEqual(['partial'])
  })

  it('appends when the message to go before is missing or not last', () => {
    const chatId = newChat(msg('u1', 'user', 'q'), msg('a1', 'assistant', 'r'))
    storage.putChatMessage(chatId, { message: msg('s1', 'user', 'early'), before: 'not-saved-yet' })
    storage.putChatMessage(chatId, { message: msg('s2', 'user', 'stale'), before: 'u1' })
    expect(ids(chatId)).toEqual(['u1', 'a1', 's1', 's2'])
  })

  it('keeps the stored message with ifAbsent, and leaves the chat row alone', () => {
    const chatId = storage.createChat({
      tp: 'chat',
      title: 'Chat',
      model: 'm1',
      updatedAt: 1,
      messages: [msg('u1', 'user', 'q')],
    })
    const result = storage.putChatMessage(chatId, {
      message: msg('u1', 'user', 'changed'),
      ifAbsent: true,
      chat: { model: 'm2' },
      updatedAt: 9,
    })
    expect(result).toEqual({ written: false, bytes: 0 })
    expect(texts(chatId, 'u1')).toEqual(['q'])
    expect(storage.getChatMeta(chatId)).toMatchObject({ model: 'm1', updatedAt: 1 })
  })

  it('sets chat fields that are given and keeps the rest, stamping updated_at only when asked', () => {
    const chatId = storage.createChat({ tp: 'side', title: 'Side', model: 'm1', providerId: 'p1', updatedAt: 1 })
    storage.putChatMessage(chatId, { message: msg('a1', 'assistant', 'r'), chat: { sessionId: 's' } })
    expect(storage.getChatMeta(chatId)).toMatchObject({
      tp: 'side',
      model: 'm1',
      providerId: 'p1',
      sessionId: 's',
      updatedAt: 1,
    })
    storage.putChatMessage(chatId, { message: msg('a1', 'assistant', 'r2'), chat: { model: 'm2' }, updatedAt: 5 })
    expect(storage.getChatMeta(chatId)).toMatchObject({ tp: 'side', model: 'm2', updatedAt: 5 })
    storage.updateChatConfig(chatId, { providerId: 'p2', thinkingLevel: 'high' })
    expect(storage.getChatMeta(chatId)).toMatchObject({ providerId: 'p2', thinkingLevel: 'high', updatedAt: 5 })
    storage.updateChatConfig(chatId, { title: '#test · luna-dev' })
    expect(storage.getChatMeta(chatId)).toMatchObject({ title: '#test · luna-dev', model: 'm2', updatedAt: 5 })
  })

  it('returns undefined for a chat that does not exist', () => {
    expect(storage.putChatMessage(987654, { message: msg('x', 'user', 'q') })).toBeUndefined()
  })

  it('pages backwards over an order with gaps', () => {
    const chatId = newChat(msg('u1', 'user', '1'), msg('a1', 'assistant', '2'))
    storage.putChatMessage(chatId, { message: msg('s1', 'user', '3'), before: 'a1' })
    storage.putChatMessage(chatId, { message: msg('u2', 'user', '4') })
    storage.putChatMessage(chatId, { message: msg('a2', 'assistant', '5') })

    const page1 = storage.getChatMessages(chatId, { limit: 2 })!
    expect((page1.messages as Msg[]).map((m) => m.id)).toEqual(['u2', 'a2'])
    expect(page1).toMatchObject({ total: 5, hasMore: true })
    const page2 = storage.getChatMessages(chatId, { limit: 2, before: page1.nextCursor })!
    expect((page2.messages as Msg[]).map((m) => m.id)).toEqual(['s1', 'a1'])
    const page3 = storage.getChatMessages(chatId, { limit: 2, before: page2.nextCursor })!
    expect((page3.messages as Msg[]).map((m) => m.id)).toEqual(['u1'])
    expect(page3.hasMore).toBe(false)
  })

  it('reads messages after the extraction watermark with their parts', () => {
    const chatId = newChat(msg('u1', 'user', 'a'), msg('a1', 'assistant', 'b', 'c'))
    const rows = storage.getChatMessagesWithIndex(chatId, { afterIndex: 0 })
    expect(rows).toEqual([{ messageIndex: 1, payload: msg('a1', 'assistant', 'b', 'c') }])
  })

  it('reads some parts of one message by position', () => {
    const chatId = newChat(msg('u1', 'user', 'a'), msg('a1', 'assistant', 'p0', 'p1', 'p2', 'p3'))
    expect(storage.getChatMessageParts(chatId, 'a1', [3, 1, 9])).toEqual([
      { position: 1, part: { type: 'text', text: 'p1' } },
      { position: 3, part: { type: 'text', text: 'p3' } },
    ])
    expect(storage.getChatMessageParts(chatId, 'nope', [0])).toEqual([])
    expect(storage.getChatMessageParts(newChat(), 'a1', [0])).toEqual([])
  })

  it('finds the newest message by its head alone', () => {
    const steer = { ...msg('s1', 'user', 'faster'), metadata: { steer: true } }
    const chatId = newChat(msg('u1', 'user', 'q'), msg('a1', 'assistant', 'p0', 'p1'), steer)
    expect(storage.findLastChatMessage(chatId, ({ role }) => role === 'assistant')).toEqual(
      msg('a1', 'assistant', 'p0', 'p1'),
    )
    const seen: string[] = []
    const found = storage.findLastChatMessage(chatId, ({ id, role, metadata }) => {
      seen.push(id)
      return role === 'user' && !(metadata as { steer?: boolean } | undefined)?.steer
    })
    expect(found).toEqual(msg('u1', 'user', 'q'))
    expect(seen).toEqual(['s1', 'a1', 'u1'])
    expect(storage.findLastChatMessage(chatId, ({ id }) => id === 'nope')).toBeUndefined()
    expect(storage.findLastChatMessage(newChat(), () => true)).toBeUndefined()
    expect([storage.countChatMessages(chatId), storage.countChatMessages(newChat())]).toEqual([3, 0])
  })

  it('deletes a chat with its messages and parts', () => {
    const before = partRows()
    const chatId = newChat(msg('u1', 'user', 'a'), msg('a1', 'assistant', 'b', 'c'))
    expect(partRows()).toBe(before + 3)
    storage.deleteChatEntry(chatId)
    expect(partRows()).toBe(before)
    expect(storage.getChatEntry(chatId)).toBeUndefined()
  })

  it('deletes one message with its parts and search entries, and leaves the rest in order', async () => {
    const chatId = newChat(msg('u1', 'user', 'q'), msg('a1', 'assistant', 'partial'))
    const before = partRows()
    const found = async () => (await storage.searchChats('zanzibar')).some((hit) => hit.chatId === chatId)
    storage.putChatMessage(chatId, { message: msg('s1', 'user', 'zanzibar', 'more'), before: 'a1' })
    expect(await found()).toBe(true)
    expect(storage.deleteChatMessage(chatId, 's1')).toBe(true)
    expect(await found()).toBe(false)
    expect(partRows()).toBe(before)
    expect(storage.deleteChatMessage(chatId, 's1')).toBe(false)
    storage.putChatMessage(chatId, { message: msg('s2', 'user', 'again'), before: 'a1' })
    expect(ids(chatId)).toEqual(['u1', 's2', 'a1'])
  })

  it('refuses a message without an id', () => {
    expect(() => newChat({ id: '', role: 'user', parts: [] })).toThrow()
  })
})

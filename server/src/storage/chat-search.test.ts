import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteStorage } from './sqlite.js'
import { CHAT_SEARCH_VERSION, searchChats, toSearchText } from './chat-search.js'

it('extracts finished text and tool inputs only', () => {
  const extract = (part: unknown) => toSearchText(part)?.text
  expect(extract({ type: 'text', text: '<filepath>abc</filepath>' })).toBe('abc')
  for (const type of ['reasoning', 'file', 'unknown']) expect(extract({ type, text: 'abc' })).toBeUndefined()
  expect(extract({ type: 'text', text: '<background-task-done id="1">' })).toBeUndefined()
  for (const state of ['output-error', 'output-available']) {
    expect(extract({ type: 'dynamic-tool', state, input: 'a'.repeat(1200), output: 'secret' })).toBe(
      '"' + 'a'.repeat(999),
    )
  }
  expect(extract({ type: 'dynamic-tool', state: 'input-available', input: 'abc' })).toBeUndefined()
})

const dir = mkdtempSync(join(tmpdir(), 'operon-search-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
it('updates, aggregates, ranks and rebuilds the index', () => {
  const file = join(dir, 'test.db')
  let storage = new SqliteStorage(file)
  try {
    const find = (q: string) => searchChats(storage.getDatabase(), q, 50)
    const create = (tp: 'chat' | 'subagent', title: string) => storage.createChat({ tp, title, updatedAt: 1 })
    const chat = create('chat', 'First')
    const title = create('chat', 'needle')
    create('subagent', 'needle')
    const part = (state: string) => ({ type: 'text', state, text: 'needle 字体 %_ "foo"' })
    const write = (...parts: ReturnType<typeof part>[]) =>
      storage.putChatMessage(chat, { message: { id: 'msg', parts, role: 'assistant' } })
    write(part('streaming'))
    expect(find('字体')).toEqual([])
    write(part('done'), part('done'))
    expect(find('needle')).toMatchObject([{ chatId: title }, { chatId: chat, matchCount: 2 }])
    for (const q of ['字体', '%_', '"foo"'])
      expect(find(q)).toMatchObject([{ snippet: expect.stringContaining('\u0001' + q + '\u0002') }])
    write(part('done'))
    expect(find('字体')).toMatchObject([{ matchCount: 1 }])
    storage.getDatabase().exec('DELETE FROM chat_search')
    storage.set('chat_search_version', 0)
    storage.close()
    storage = new SqliteStorage(file)
    expect(find('字体')).toHaveLength(1)
    storage.deleteChatEntry(chat)
    expect(find('字体')).toEqual([])
    expect(find(' ')).toEqual([])
  } finally {
    storage.close()
  }
})

it('preserves edits and deletes made between rebuild batches', async () => {
  const file = join(dir, 'backfill.db')
  let storage = new SqliteStorage(file)
  try {
    const chat = storage.createChat({ tp: 'chat', title: 'First', updatedAt: 1 })
    const write = (id: number, text: string) =>
      storage.putChatMessage(chat, {
        message: { id: String(id), role: 'user', parts: [{ type: 'text', text }] },
      })
    for (let i = 0; i < 256; i++) write(i, 'old content')
    const deleted = storage.createChat({ tp: 'chat', title: 'Second', updatedAt: 1 })
    storage.putChatMessage(deleted, { message: { id: 'msg', parts: [{ type: 'text', text: 'deleted content' }] } })
    storage.set('chat_search_version', 0)
    storage.close()
    storage = new SqliteStorage(file)
    write(250, 'changed content')
    write(300, 'new content')
    storage.deleteChatEntry(deleted)
    await expect.poll(() => storage.get('chat_search_version')).toBe(CHAT_SEARCH_VERSION)
    const find = (q: string) => searchChats(storage.getDatabase(), q, 50)
    expect(find('changed content')).toMatchObject([{ chatId: chat, matchCount: 1 }])
    expect(find('new content')).toMatchObject([{ chatId: chat, matchCount: 1 }])
    expect(find('old content')).toMatchObject([{ chatId: chat, matchCount: 255 }])
    expect(find('deleted content')).toEqual([])
  } finally {
    storage.close()
  }
})

it('backfills exactly what live writes index', async () => {
  const file = join(dir, 'parity.db')
  let storage = new SqliteStorage(file)
  const rows = () =>
    storage
      .getDatabase()
      .prepare('SELECT rowid, text, chat_id, message_id, role, kind FROM chat_search ORDER BY rowid')
      .all()
  try {
    const chat = storage.createChat({ tp: 'chat', title: 'Parity', updatedAt: 1 })
    storage.putChatMessage(chat, {
      message: {
        id: 'u',
        role: 'user',
        parts: [
          { type: 'text', text: 'open <filepath>src/app.ts</filepath> please' },
          { type: 'file', url: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
        ],
      },
    })
    storage.putChatMessage(chat, {
      message: {
        id: 'a',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'thinking', state: 'done' },
          { type: 'text', text: 'reply text', state: 'done' },
          {
            type: 'dynamic-tool',
            toolName: 'Bash',
            toolCallId: '1',
            state: 'output-available',
            input: { command: 'ls -la', nested: [1, 'two', { three: null }] },
            output: 'x'.repeat(5000),
          },
          {
            type: 'dynamic-tool',
            toolName: 'Read',
            toolCallId: '2',
            state: 'output-error',
            input: 'plain string input',
            errorText: 'boom',
          },
          {
            type: 'dynamic-tool',
            toolName: 'Grep',
            toolCallId: '3',
            state: 'input-available',
            input: { pattern: 'x' },
          },
          { type: 'text', text: 'half written', state: 'streaming' },
        ],
      },
    })
    const live = rows()
    expect(live.map((row) => (row as { kind: string }).kind)).toEqual(['text', 'text', 'dynamic-tool', 'dynamic-tool'])
    storage.set('chat_search_version', 0)
    storage.close()
    storage = new SqliteStorage(file)
    await expect.poll(() => storage.get('chat_search_version')).toBe(CHAT_SEARCH_VERSION)
    expect(rows()).toEqual(live)
  } finally {
    storage.close()
  }
})

it('returns short-query snippets around the match', () => {
  const file = join(dir, 'like.db')
  const storage = new SqliteStorage(file)
  try {
    const chat = storage.createChat({ tp: 'chat', title: 'Other', updatedAt: 1 })
    storage.putChatMessage(chat, {
      message: { id: 'u', role: 'user', parts: [{ type: 'text', text: 'a'.repeat(60) + '字体' + 'b'.repeat(60) }] },
    })
    const [hit] = storage.searchChats('字体')
    expect(hit).toMatchObject({ chatId: chat, matchCount: 1, matchRole: 'user' })
    expect(hit.snippet).toBe('…' + 'a'.repeat(40) + '\u0001字体\u0002' + 'b'.repeat(40))
  } finally {
    storage.close()
  }
})

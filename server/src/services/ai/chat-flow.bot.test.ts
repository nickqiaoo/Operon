import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UIMessage } from 'ai'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Delivery } from '../coordinator/inbox.js'

const host = vi.hoisted(() => ({
  storage: undefined as unknown,
  history: undefined as unknown,
  /** What the agent does this turn. */
  script: async function* (): AsyncGenerator<unknown> {},
  options: undefined as undefined | { mcpServers?: Record<string, unknown>; instructions?: string },
  notify: vi.fn(),
}))
vi.mock('./state.js', () => ({
  getChatStorage: () => host.storage,
  getProjectStorage: () => host.storage,
  getNotificationStorage: () => host.storage,
  getChatHistoryService: () => host.history,
  getAgentFinishCallback: () => undefined,
  getSessionManager: () => ({
    get: () => undefined,
    getOrCreate: async (_chat: number, _provider: string, options: typeof host.options) => {
      host.options = options
      return {
        providerId: 'codex',
        runtime: {
          id: 's1',
          send: () => host.script(),
          respond: () => true,
          abort: () => undefined,
          close: async () => undefined,
        },
      }
    },
    startRequest: () => ({ abortController: new AbortController() }),
    finishRequest: () => undefined,
  }),
}))
// Never the real one: a development machine would push to the user's phone.
vi.mock('../notification-service.js', () => ({ notify: host.notify }))
vi.mock('../operon-runtime/plugins.js', () => ({ ensurePluginsLoaded: async () => undefined }))
vi.mock('../operon-runtime/plugin-mcp.js', async (original) => ({
  ...(await original<typeof import('../operon-runtime/plugin-mcp.js')>()),
  preparePluginAppMounts: async () => undefined,
  listPluginMcpMounts: () => [],
}))

const { SqliteStorage } = await import('../../storage/sqlite.js')
const { ChatHistoryService } = await import('../chat-history.js')
const { initDesktopIdentity } = await import('../mobile/identity.js')
const { sendToUser } = await import('../coordinator/bot-speech.js')
const { runChatTurn } = await import('./chat-flow.js')

const part = (value: Record<string, unknown>) => value as unknown as RuntimeStreamPart
const wrote = (text: string) => [
  part({ type: 'text-start', id: text }),
  part({ type: 'text-delta', id: text, text }),
  part({ type: 'text-end', id: text }),
]
const finish = part({ type: 'finish', finishReason: { unified: 'stop' }, totalUsage: {} })

let storage: InstanceType<typeof SqliteStorage>
let chatId: number
const transcript = () => (storage.getChatEntry(chatId)?.messages ?? []) as UIMessage[]
const texts = (message?: UIMessage) => message?.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))
const report = (): Delivery =>
  ({
    parent: chatId,
    request: 'coordinator-report-1',
    background: true,
    batch: [
      {
        operationId: 'op',
        createdAt: Date.now(),
        report: {
          chatId: 99,
          parent: chatId,
          turnId: 't',
          title: 'Weather',
          worker: 'private',
          status: 'completed',
          result: 'Rain',
        },
      },
    ],
  }) as unknown as Delivery

beforeEach(() => {
  vi.stubEnv('OPERON_HOME', mkdtempSync(join(tmpdir(), 'bot-turn-')))
  host.notify.mockClear()
  storage = new SqliteStorage(':memory:')
  initDesktopIdentity(storage)
  host.storage = storage
  host.history = new ChatHistoryService(storage)
  chatId = storage.coordinators.openBot(storage.createAgent({ name: 'Mira', provider: 'codex', model: 'default' }).id)
})
afterEach(() => {
  storage.close()
  vi.unstubAllEnvs()
})

const ask = async () =>
  (
    await runChatTurn(
      {
        chatId,
        skipSnapshot: true,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Weather?' }] }],
      },
      { userFacing: true },
    )
  ).ended
const deliver = async () =>
  (
    await runChatTurn(
      { chatId, requestId: 'coordinator-report-1', messages: [], skipSnapshot: true },
      {
        userFacing: false,
        skipUserMessagePersistence: true,
        coordinatorDelivery: report(),
      },
    )
  ).ended

describe('A turn on a Bot home', () => {
  it('saves each sent message as text and the rest as reasoning', async () => {
    host.script = async function* () {
      yield part({ type: 'start' })
      sendToUser(chatId, { text: 'On it' })
      yield* wrote('Looking it up')
      sendToUser(chatId, { text: 'Rain' })
      yield* wrote('Told them')
      yield finish
    }
    expect((await ask()).status).toBe('completed')
    expect(host.options?.mcpServers).toHaveProperty('bot_message')
    expect(host.options?.instructions).toContain('send_to_user')
    const saved = transcript().at(-1)
    expect(saved?.role).toBe('assistant')
    expect(texts(saved)).toEqual(['On it', 'Rain'])
    expect(saved?.parts.filter((p) => p.type === 'reasoning')).toHaveLength(2)
    expect(() => sendToUser(chatId, { text: 'Late' })).toThrow('Not sent')
  })

  it('shows why a turn failed even after the Bot wrote something private', async () => {
    host.script = async function* () {
      yield part({ type: 'start' })
      yield* wrote('Thinking')
      yield part({ type: 'error', error: new Error('rate limited') })
    }
    expect((await ask()).status).toBe('failed')
    expect(texts(transcript().at(-1))?.join()).toContain('Error: ')
  })

  it('leaves no trace of a background turn that sent nothing', async () => {
    host.script = async function* () {
      yield part({ type: 'start' })
      yield* wrote('Routine, skip')
      yield finish
    }
    await deliver()
    expect(transcript()).toEqual([])
    expect(host.notify).not.toHaveBeenCalled()
  })

  it('saves and announces what a background turn sent', async () => {
    host.script = async function* () {
      yield part({ type: 'start' })
      sendToUser(chatId, { text: 'It will rain' })
      yield* wrote('Delivered')
      yield finish
    }
    await deliver()
    expect(texts(transcript().at(-1))).toEqual(['It will rain'])
    expect(host.notify).toHaveBeenCalledTimes(1)
    expect(host.notify.mock.calls[0][1]).toMatchObject({ kind: 'bot_message', body: 'It will rain' })
  })

  it('leaves what compact asks for as plain text', async () => {
    host.script = async function* () {
      yield part({ type: 'start' })
      yield* wrote('Summary')
      yield finish
    }
    const turn = await runChatTurn(
      { chatId, skipSnapshot: true, messages: [{ id: 'c', role: 'user', parts: [{ type: 'text', text: 'Compact' }] }] },
      { skipUserMessagePersistence: true, visible: false, assistantMetadata: { compact: true } },
    )
    await turn.ended
    expect(texts(transcript().at(-1))).toEqual(['Summary'])
  })
})

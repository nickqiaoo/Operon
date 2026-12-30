import type { AgentSession, RuntimeStreamPart } from '@operon/agent-runtime'
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  readUIMessageStream,
  type UIMessage,
  type UIMessageChunk,
} from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { UI_GUIDE_EXAMPLES } from '@shared/ui-guide'
import { readUiPrograms } from '@shared/ui-program'
import { SqliteStorage } from '../../storage/sqlite.js'
import { ChatHistoryService } from '../chat-history.js'
import { linkChunkImages } from '../chat-images.js'
import { runAgentTurn } from './agent-turn.js'
import { TurnStream } from './turn-stream.js'
import { withoutUiPrograms } from './message-utils.js'

const example = UI_GUIDE_EXAMPLES.interaction[0]
const source = 'Before\n```ui\n' + example + '\n```\nAfter'
const visible = 'Before\n```ui\n' + example.split('\n---\n')[0] + '\n```\nAfter'
const provider = (send: AgentSession['send']): AgentSession => ({
  id: undefined,
  send,
  abort() {},
  async close() {},
  respond: () => false,
})

async function receive(stream: ReadableStream<UIMessageChunk>) {
  const response = createUIMessageStreamResponse({ stream: stream.pipeThrough(linkChunkImages()) })
  const sse = await response.text()
  const decoded = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const line of sse.split('\n')) {
        if (line.startsWith('data: ') && !line.includes('[DONE]')) controller.enqueue(JSON.parse(line.slice(6)))
      }
      controller.close()
    },
  })
  let last: UIMessage | undefined
  for await (const message of readUIMessageStream({ stream: decoded, terminateOnError: true })) last = message
  return last
}

const input = () => ({
  requestId: 'r',
  input: 'example',
  signal: new AbortController().signal,
  assistantMessageId: 'a',
  originalMessages: [],
})

describe('interactive reply through the chat pipeline', () => {
  it('streams before the provider finishes, survives checkpoint and SSE replay, and excludes UI code from relays and model input', async () => {
    const wire = new TurnStream('r', 'a')
    const live = receive(wire.subscribe())
    let reconnect: ReturnType<typeof receive> | undefined
    const relay: RuntimeStreamPart[] = []
    const checkpoints: UIMessage[] = []
    const updates: string[] = []
    const session = provider(async function* () {
      yield { type: 'text-start', id: 'body', providerMetadata: { runtime: { phase: 'final_answer' } } }
      const cut = source.indexOf('<checkbox')
      yield { type: 'text-delta', id: 'body', text: source.slice(0, cut) }
      await vi.waitFor(() => expect(updates.at(-1)).toContain('slider'))
      yield { type: 'text-delta', id: 'body', text: source.slice(cut) }
      await vi.waitFor(() => expect(updates.at(-1)).toContain('Reset inputs'))
      yield { type: 'text-end', id: 'body', providerMetadata: { runtime: { completedText: source } } }
      await vi.waitFor(() => expect(checkpoints).toHaveLength(1))
    })
    const { message, error } = await runAgentTurn(session, {
      ...input(),
      onCheckpoint: (snapshot) => {
        checkpoints.push(snapshot)
      },
      onPart: (part) => {
        relay.push(part)
      },
      onChunk: (chunk) => {
        wire.publish(chunk)
        if (chunk.type !== 'text-delta') return
        const program = readUiPrograms(chunk.providerMetadata?.operonUI)?.[0]
        if (!program) return
        updates.push(program.program)
        reconnect ??= receive(wire.subscribe())
      },
    }).done
    wire.end()
    expect(error).toBeUndefined()
    expect(updates).toHaveLength(2)
    expect(await live).toEqual(message)
    expect(await reconnect).toEqual(message)
    expect(await receive(wire.subscribe())).toEqual(message)
    expect(message.parts).toEqual(checkpoints[0].parts)
    expect(message.parts[0]).toMatchObject({
      type: 'text',
      text: visible,
      providerMetadata: {
        runtime: { phase: 'final_answer', completedText: visible },
        operonUI: { blocks: [{ ordinal: 0, revision: 2, program: updates[1] }] },
      },
    })
    expect(relay.map((p) => (p.type === 'text-delta' ? p.text : '')).join('')).toBe(visible)
    expect(JSON.stringify(relay)).not.toMatch(/operonUI|setRunners|useState|onChange/)
    const model = await convertToModelMessages(withoutUiPrograms([message]))
    expect(JSON.stringify(model)).not.toMatch(/operonUI|setRunners|useState|onChange/)
    expect(JSON.stringify(model)).toContain('final_answer')
    expect(JSON.stringify(message)).toContain('operonUI')
    const storage = new SqliteStorage(':memory:')
    try {
      const history = new ChatHistoryService(storage)
      const chatId = history.createChat({ tp: 'chat', messages: [] })
      for (const entry of [...checkpoints, message]) history.putMessage(chatId, { message: entry })
      expect(history.getChat(chatId).messages).toEqual([message])
    } finally {
      storage.close()
    }
  })

  it('withdraws superseded controls from the final message and reconnect snapshot', async () => {
    const wire = new TurnStream('r', 'a')
    const session = provider(async function* () {
      yield { type: 'text-start', id: 'draft' }
      yield { type: 'text-delta', id: 'draft', text: source }
      await vi.waitFor(() => expect(JSON.stringify(wire.snapshotChunks())).toContain('onChange'))
      yield { type: 'text-end', id: 'draft', providerMetadata: { runtime: { superseded: true } } }
      yield { type: 'text-start', id: 'clean' }
      yield { type: 'text-delta', id: 'clean', text: 'Second attempt' }
      yield { type: 'text-end', id: 'clean' }
    })
    const { message, error } = await runAgentTurn(session, { ...input(), onChunk: (chunk) => wire.publish(chunk) }).done
    wire.end()
    expect(error).toBeUndefined()
    expect(message.parts).toHaveLength(1)
    expect(message.parts[0]).toMatchObject({ type: 'text', text: 'Second attempt' })
    expect(await receive(wire.subscribe())).toEqual(message)
    expect(JSON.stringify(wire.snapshotChunks())).not.toContain('operonUI')
  })
})

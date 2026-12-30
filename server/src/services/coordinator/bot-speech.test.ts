import type { UIMessage } from 'ai'
import type { AgentSession, RuntimeStreamPart } from '@operon/agent-runtime'
import { describe, expect, it, vi } from 'vitest'
import { isSentText } from '../../../../shared/sent-text.js'
import { runAgentTurn } from '../ai/agent-turn.js'
import { sendToUser, withBotSpeech } from './bot-speech.js'

const CHAT = 42
const text = (id: string, value: string, end: Record<string, unknown> = {}): RuntimeStreamPart[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, text: value },
  { type: 'text-end', id, ...end } as RuntimeStreamPart,
]
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
const finish = (unified: 'stop' | 'error' = 'stop') =>
  ({ type: 'finish', finishReason: { unified, raw: unified }, totalUsage: usage }) as unknown as RuntimeStreamPart

type Step = RuntimeStreamPart | RuntimeStreamPart[] | (() => void | Promise<void>)

function session(steps: Step[], respond = vi.fn(() => true)): AgentSession {
  return {
    id: 's',
    abort: () => undefined,
    close: async () => undefined,
    respond,
    send: async function* () {
      yield { type: 'start' } as RuntimeStreamPart
      for (const step of steps) {
        if (typeof step === 'function') await step()
        else yield* Array.isArray(step) ? step : [step]
      }
    },
  }
}

async function run(
  steps: Step[],
  { showErrors = true, respond }: { showErrors?: boolean; respond?: ReturnType<typeof vi.fn<() => boolean>> } = {},
) {
  const { done } = runAgentTurn(withBotSpeech(session(steps, respond), CHAT, { showErrors }), {
    requestId: 'r',
    input: 'hi',
    signal: new AbortController().signal,
    assistantMessageId: 'm',
    originalMessages: [],
  })
  return (await done).message
}
const said = (message: UIMessage) => message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []))
const kept = (message: UIMessage) => message.parts.flatMap((part) => (part.type === 'reasoning' ? [part.text] : []))
const say = (value: string) => () => sendToUser(CHAT, { text: value })

describe('Bot speech', () => {
  it('shows what was sent, as often as it was sent, and keeps the rest private', async () => {
    const message = await run([
      text('a', 'Let me look'),
      say('On it'),
      text('b', 'Found it'),
      say('It rains'),
      text('c', 'Told them'),
      finish(),
    ])
    expect(said(message)).toEqual(['On it', 'It rains'])
    expect(message.parts.filter(isSentText)).toHaveLength(2)
    expect(kept(message)).toEqual(['Let me look', 'Found it', 'Told them'])
  })

  it('says nothing when the Bot sends nothing', async () => {
    const message = await run([text('a', 'Nothing worth telling'), finish()])
    expect(said(message)).toEqual([])
  })

  it('keeps a message sent right before the stream ends', async () => {
    expect(said(await run([say('Bye')]))).toEqual(['Bye'])
    expect(said(await run([say('Bye'), finish()]))).toEqual(['Bye'])
  })

  it('does not hold a message back while another tool is still running', async () => {
    let release = () => {}
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const seen: string[] = []
    const { done } = runAgentTurn(
      withBotSpeech(session([say('Working on it'), () => slow, finish()]), CHAT, { showErrors: true }),
      {
        requestId: 'r',
        input: 'hi',
        signal: new AbortController().signal,
        assistantMessageId: 'm',
        originalMessages: [],
        onChunk: (chunk) => {
          if (chunk.type === 'text-delta') seen.push(chunk.delta)
        },
      },
    )
    await vi.waitFor(() => expect(seen).toEqual(['Working on it']))
    release()
    await done
  })

  it('drops retried text and leaves a question the agent asks as text alone', async () => {
    const message = await run([
      text('a', 'Half', { providerMetadata: { runtime: { superseded: true } } }),
      text('b', 'Which one?', { providerMetadata: { runtime: { questions: [{ title: 'Which one?', options: [] }] } } }),
      finish(),
    ])
    expect(said(message)).toEqual(['Which one?'])
    expect(kept(message)).toEqual([])
  })

  it('shows why a turn failed, except on a background turn', async () => {
    const steps = [say('On it'), text('a', 'Usage limit reached'), finish('error')]
    expect(said(await run(steps))).toEqual(['On it', 'Usage limit reached'])
    expect(said(await run(steps, { showErrors: false }))).toEqual(['On it'])
    // Already said: nothing written since.
    expect(said(await run([text('a', 'Thinking'), say('Done'), finish('error')]))).toEqual(['Done'])
  })

  it('needs no approval to speak, however the agent names the tool', async () => {
    const approval = (toolName: string) =>
      ({
        type: 'tool-approval-request',
        approvalId: toolName,
        toolCall: { type: 'tool-call', toolCallId: 'c', toolName, input: {} },
      }) as unknown as RuntimeStreamPart
    const seen: string[] = []
    const respond = vi.fn(() => true)
    const names = [
      'mcp__bot_message__send_to_user',
      'bot_message_send_to_user',
      'send_to_user (bot_message MCP Server)',
      'Bash',
      'resend_to_users',
    ]
    for await (const part of withBotSpeech(session(names.map(approval), respond), CHAT, { showErrors: true }).send(
      'hi',
    )) {
      if (part.type === 'tool-approval-request') seen.push(part.approvalId)
    }
    expect(seen).toEqual(['Bash', 'resend_to_users'])
    expect(respond).toHaveBeenCalledTimes(3)
  })

  it('tells the model when a message could not be sent', async () => {
    expect(() => sendToUser(CHAT, { text: 'Too late' })).toThrow('Not sent')
    await run([
      () => expect(() => sendToUser(CHAT, { text: ' ' })).toThrow(),
      () => expect(() => sendToUser(7, { text: 'x' })).toThrow('Not sent'),
      finish(),
    ])
    expect(() => sendToUser(CHAT, { text: 'Too late' })).toThrow('Not sent')
  })

  it('compiles nothing private and passes ui blocks of a sent message on', async () => {
    const message = await run([say('```ui\n<text>Hi</text>\n```'), finish()])
    expect(said(message)[0]).toContain('<text>Hi</text>')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { VoiceSettings, VoiceEvent } from '@shared/voice'
import { deliverChatMessage } from '../ai/chat-delivery.js'
import { persistInjectedUserMessage } from '../ai/persistence.js'
import { beginChatTurn, emitChatTurnFinished } from '../ai/chat-turn-lifecycle.js'
import { TurnStream } from '../ai/turn-stream.js'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import { clearPendingApprovals, observePendingInputPart } from '../ai/chat-pending-input.js'
import { notifyTypedInput, pendingVoiceSave } from './background.js'
import { connectLive } from './provider.js'
import { VoiceSession } from './session.js'
import { clipped, messageText, recentContext, spokenText, voiceRecord } from './transcript.js'

vi.mock('../ai/chat-delivery.js', () => ({ deliverChatMessage: vi.fn() }))
vi.mock('../ai/state.js', () => ({ getChatStorage: () => ({ getChatMessages: () => ({ messages: [] }) }) }))
vi.mock('../ai/persistence.js', () => ({ persistInjectedUserMessage: vi.fn(() => ({ success: true })) }))
vi.mock('./provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./provider.js')>()),
  connectLive: vi.fn(),
}))

const settings: VoiceSettings = {
  enabled: true,
  provider: 'openai',
  workspace: '',
  voices: { gemini: 'Kore', openai: 'marin', qwen: 'zhixia' },
}
const events: VoiceEvent[] = []
const send = vi.fn()
const delivery = vi.mocked(deliverChatMessage)
const persisted = vi.mocked(persistInjectedUserMessage)
const user = (delta: string, start_ms: number) => ({
  type: 'session.input_transcript.delta',
  delta,
  start_ms,
  event_id: 'u' + start_ms,
})
const handoff = (id: string, offset_ms: number) => ({
  type: 'session.delegation.created',
  offset_ms,
  delegation: { id, target: 'client' },
})

describe('voice session', () => {
  let call: VoiceSession
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    events.length = 0
    vi.mocked(connectLive).mockImplementation(async (_, __, ___, ____, _____, receive) => ({
      start: { type: 'answer', sdp: 'answer' },
      update: send,
      close: () => receive({ type: 'session.closed', usage: { seconds: 5 } }),
    }))
    delivery.mockResolvedValue({ delivery: 'started', requestId: 'turn' })
    call = new VoiceSession(73, 'call', settings, (event) => events.push(event))
    await call.start('unused', 'offer')
  })
  afterEach(async () => {
    await call.stop('user')
    vi.useRealTimers()
  })

  it('keeps a reply intact across delayed input transcription and resets it after a pause', () => {
    const output = (delta: string, start_ms: number) =>
      call.receive({ type: 'session.output_transcript.delta', delta, start_ms })
    output('苹果', 6000)
    call.receive(user('苹果是什么颜色的？', 500))
    output('通常是红色的。', 6100)
    expect(events.at(-1)).toMatchObject({ type: 'caption', role: 'assistant', text: '苹果通常是红色的。' })
    output('好的。', 13000)
    expect(events.at(-1)).toMatchObject({ type: 'caption', role: 'assistant', text: '好的。' })
  })

  it('streams untruncated fragments and anchors speech around a typed turn without replaying it', async () => {
    const long = 'Hi '.repeat(100)
    call.receive(user(long, 1))
    expect(events.at(-1)).toMatchObject({ type: 'caption', callId: 'call', entry: { id: 'u1', text: long } })
    notifyTypedInput(73, { id: 'ok', role: 'user', parts: [{ type: 'text', text: 'ok' }] })
    expect(events.at(-1)).toEqual({ type: 'voice.boundary', callId: 'call', messageId: 'ok' })
    call.receive({ type: 'session.output_transcript.delta', delta: 'Sure', start_ms: 2 })
    await call.stop('user')
    const entries = voiceRecord(persisted.mock.calls[0][1])!.leftover
    expect(entries.map((e) => [e.text, e.beforeMessageId])).toEqual([
      [long, 'ok'],
      ['Sure', undefined],
    ])
    expect(delivery).not.toHaveBeenCalled()
  })

  it('deduplicates replay, freezes each handoff boundary, drains in-flight receipts and keeps later discussion', async () => {
    type Receipt = Awaited<ReturnType<typeof deliverChatMessage>>
    let resolve!: (receipt: Receipt) => void
    delivery.mockReturnValueOnce(
      new Promise<Receipt>((done) => {
        resolve = done
      }),
    )
    call.receive(user('choose', 1))
    call.receive(user('choose', 1))
    call.receive({ type: 'session.output_transcript.delta', delta: 'A or B?', start_ms: 2 })
    call.receive(user('B', 3))
    call.receive(user('desktop only', 5))
    call.receive(handoff('d1', 4))
    call.receive(handoff('d1', 4))
    call.receive(handoff('d2', 6))
    call.receive(user('Later', 7))
    const done = call.stop('user')
    call.receive({ type: 'session.output_transcript.delta', delta: 'Okay', start_ms: 8 })
    await Promise.resolve()
    expect(delivery).toHaveBeenCalledTimes(1)
    expect(persisted).not.toHaveBeenCalled()
    resolve({ delivery: 'injected', requestId: 'turn' })
    const saving = pendingVoiceSave(73)
    expect(saving).toBeDefined()
    await saving
    expect(pendingVoiceSave(73)).toBeUndefined()
    await done
    expect(delivery).toHaveBeenCalledTimes(2)
    const [chatId, first, id, mode] = delivery.mock.calls[0]
    expect([chatId, id, mode]).toEqual([73, first.id, 'auto'])
    expect(first.metadata).toMatchObject({
      source: 'voice',
      voiceCallId: 'call',
      delegationId: 'd1',
      voiceTranscript: [{ text: 'choose' }, { text: 'A or B?' }, { text: 'B' }],
    })
    expect(messageText(first)).toContain('User: choose\nVoice assistant: A or B?\nUser: B\n</voice_request>')
    expect(messageText(delivery.mock.calls[1][1])).toContain('User: desktop only')
    expect(messageText(delivery.mock.calls[1][1])).not.toContain('choose')
    const record = persisted.mock.calls[0][1]
    expect(record.role).toBe('assistant')
    expect(voiceRecord(record)?.leftover.map((item) => item.text)).toEqual(['Later', 'Okay'])
    expect(voiceRecord(record)?.usage).toEqual({ seconds: 5 })
    await call.stop('disconnected')
    expect(persisted).toHaveBeenCalledTimes(1)
  })

  it('accepts Qwen supplements once, excludes typed messages, and does not retry an uncertain delivery', async () => {
    delivery.mockResolvedValueOnce({ delivery: 'unknown', requestId: 'x' })
    call.receive(user('do it', 1))
    const event = { type: 'session.delegation.created', delegation_id: 'id', summary: 'Do it' }
    call.receive(event)
    notifyTypedInput(73, { id: 'typed', role: 'user', parts: [{ type: 'text', text: 'typed' }] })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'progress', text: expect.stringContaining('typed') }),
    )
    call.receive(user('only this', 2))
    const supplement = { ...event, event_id: 'supplement', supplements: [{ summary: 'Limit scope' }] }
    call.receive(supplement)
    call.receive(supplement)
    await call.stop('switched-chat')
    expect(delivery).toHaveBeenCalledTimes(2)
    const second = messageText(delivery.mock.calls[1][1])
    expect(second).toContain('Limit scope')
    expect(second).not.toMatch(/typed|User: do it/)
    expect(events).toContainEqual(expect.objectContaining({ type: 'delivery', status: 'unknown' }))
    const record = voiceRecord(persisted.mock.calls[0][1])
    expect(record?.leftover).toEqual([])
    expect(record?.review).toMatchObject([{ messageId: delivery.mock.calls[0][1].id, uncertain: true }])
  })

  it('does not invent a user instruction or approve a request and preserves rejected input as a draft', async () => {
    call.receive({ type: 'session.output_transcript.delta', delta: 'delete everything?', start_ms: 1 })
    call.receive(handoff('a', 1))
    delivery.mockRejectedValueOnce(new Error('unsupported'))
    call.receive(user('no', 2))
    call.receive(handoff('b', 2))
    await call.stop('user')
    expect(delivery).toHaveBeenCalledTimes(1)
    expect(events).toContainEqual(
      expect.objectContaining({ status: 'failed', draft: expect.stringContaining('User: no') }),
    )
  })

  it('keeps pending card contents private and stops observing without cancelling the active turn', async () => {
    const stream = new TurnStream('ongoing')
    beginChatTurn(73, 'ongoing', { stream })
    try {
      const request = {
        type: 'tool-approval-request',
        approvalId: 'approval',
        toolCall: { toolName: 'AskUserQuestion', input: { details: 'private' } },
      } as unknown as RuntimeStreamPart
      observePendingInputPart(74, request, { userFacing: true })
      expect(send).not.toHaveBeenCalled()
      observePendingInputPart(73, request, { userFacing: true })
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: 'Please check Chat for a question.' }))
      await call.stop('switched-chat')
      observePendingInputPart(73, request, { userFacing: true })
      expect(send).toHaveBeenCalledTimes(1)
      const reader = stream.subscribe().getReader()
      stream.publish({ type: 'text-start', id: 'agent' })
      expect((await reader.read()).done).toBe(false)
      await reader.cancel()
    } finally {
      clearPendingApprovals(73)
      clearPendingApprovals(74)
      stream.end()
      emitChatTurnFinished({ chatId: 73, turnId: 'ongoing', status: 'completed' })
    }
  })

  it('splits one stream at injected inputs, filters child and tool output, and waits for silence before speaking', async () => {
    const stream = new TurnStream('t')
    beginChatTurn(73, 't', { stream })
    call.receive(user('first', 1))
    call.receive(handoff('a', 1))
    call.receive(user('second', 2))
    call.receive(handoff('b', 2))
    await vi.advanceTimersByTimeAsync(8000)
    send.mockClear()
    for (const [, msg] of delivery.mock.calls) {
      stream.publish({ type: 'data-injected-input', id: msg.id, data: { id: msg.id, text: 'untrusted' } })
      stream.publish({ type: 'text-start', id: msg.id })
      stream.publish({ type: 'text-delta', id: msg.id, delta: msg === delivery.mock.calls[0][1] ? 'Working' : 'Done' })
      stream.publish({ type: 'text-end', id: msg.id })
    }
    stream.publish({ type: 'text-start', id: 'child', providerMetadata: { opencode: { parentToolCallId: 'parent' } } })
    stream.publish({ type: 'text-delta', id: 'child', delta: 'secret' })
    stream.publish({ type: 'tool-output-available', toolCallId: 'tool', output: 'secret' })
    call.speaking()
    stream.end()
    emitChatTurnFinished({ chatId: 73, turnId: 't', status: 'completed' })
    await vi.advanceTimersByTimeAsync(500)
    expect(send.mock.calls.map(([event]) => event)).toEqual([{ kind: 'progress', delegationId: 'a', text: 'Working' }])
    await vi.advanceTimersByTimeAsync(500)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({
      kind: 'result',
      delegationId: 'b',
      completedIds: ['a'],
      text: 'Agent final message: Done (covers 2 requests this turn)',
    })
  })
})

it('removes code and large output, keeping both ends and no system messages', () => {
  const text = spokenText('[guide](https://example.org) /Users/me/file.ts\n~~~\nsecret\n~~~')
  expect(text).toBe('guide file.ts\n[Code in Chat]')
  const result = clipped('first' + '语'.repeat(3000) + 'last')
  expect(Buffer.byteLength(result)).toBeLessThanOrEqual(1800)
  expect(result).toMatch(/^first.*truncated.*last$/)
  const history: UIMessage[] = [{ id: 's', role: 'system', parts: [{ type: 'text', text: 'hidden' }] }]
  expect(recentContext(history)).toBe('')
})

import { expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import type { VoiceTranscript } from '@shared/voice'
import { updateTranscript, voiceMessages, type LiveTranscripts } from './voice-messages'

function fragment(startMs: number, role: VoiceTranscript['role'], text: string): VoiceTranscript {
  return { id: String(startMs), source: 'voice', role, text, startMs, endMs: startMs + 1 }
}
function add(live: LiveTranscripts, entry: VoiceTranscript) {
  return updateTranscript(live, { type: 'caption', callId: 'c', entry, role: entry.role, text: entry.text.slice(-160) })
}
function saved(leftover: VoiceTranscript[], review: object[] = []): UIMessage {
  return {
    id: 'voice-call-c',
    role: 'assistant',
    parts: [{ type: 'data-voice-call', data: { callId: 'c', leftover, review } }],
  }
}
const typed: UIMessage = { id: 'keyboard', role: 'user', parts: [{ type: 'text', text: 'ok' }] }
const textOf = (m: UIMessage) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
const user = fragment(1, 'user', 'go?')
const reply = fragment(2, 'assistant', 'Yes')
const legacy = '<voice_request>\nInstructions\n\nUser: go?\nVoice assistant: Yes\nUser: show me\n</voice_request>'

it('keeps long streaming replies, delayed speech and interruptions in time order', () => {
  const tail = fragment(3, 'assistant', ' please'.repeat(40))
  const more = fragment(4, 'user', 'wait')
  const live = [reply, user, tail, more].reduce(add, new Map() as LiveTranscripts)
  const messages = voiceMessages([], live)
  expect(messages.map(textOf)).toEqual(['go?', 'Yes' + tail.text, 'wait'])
  expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
  expect(messages[1].voiceStreaming).toBeUndefined()
  expect(voiceMessages([saved([user, reply, tail, more])], live).map((m) => m.id)).toEqual(messages.map((m) => m.id))
  expect(voiceMessages([saved([])], live)).toEqual([])
})

it('places keyboard turns between voice fragments in the same order after reopening', () => {
  const live = updateTranscript(add(new Map(), user), { type: 'voice.boundary', callId: 'c', messageId: typed.id })
  const next = add(live, reply)
  const expected = ['go?', 'ok', 'Yes']
  expect(voiceMessages([typed], next).map(textOf)).toEqual(expected)
  expect(voiceMessages([typed, saved(next.get('c')!)], new Map()).map(textOf)).toEqual(expected)
  expect(voiceMessages([saved(next.get('c')!), { ...typed, id: 'later' }], new Map()).map(textOf)).toEqual([
    'go?',
    'Yes',
    'ok',
  ])
  expect(voiceMessages([typed], updateTranscript(next, { type: 'voice.discard', callId: 'c' }))).toEqual([typed])
})

it('replaces live fragments with the persisted handoff without touching the Agent request or duplicating a steer', () => {
  const batch = [user, reply, fragment(3, 'user', 'show me')]
  const request: UIMessage = {
    id: 'task',
    role: 'user',
    metadata: { voiceCallId: 'c', voiceTranscript: batch },
    parts: [{ type: 'text', text: legacy }],
  }
  const agent: UIMessage = {
    id: 'result',
    role: 'assistant',
    parts: [
      { type: 'data-injected-input', data: { id: request.id, text: legacy } },
      { type: 'text', text: 'Done' },
    ],
  }
  const live = batch.reduce(add, new Map() as LiveTranscripts)
  const messages = voiceMessages([request, agent], live)
  expect(messages.map(textOf)).toEqual(['go?', 'Yes', 'show me', 'Done'])
  expect(messages[2].id).toBe('task')
  expect(messages.map((m) => m.voiceLine)).toEqual(['transcript', 'transcript', 'handoff', undefined])
  expect(textOf(request)).toBe(legacy)
  expect(agent.parts).toHaveLength(2)
  const old = { ...request, metadata: { voiceCallId: 'c' } }
  expect(voiceMessages([old, saved([]), typed], new Map()).map(textOf)).toEqual(['go?', 'Yes', 'show me', 'ok'])
})

it('retains uncertain and failed delivery warnings without showing internal prompts', () => {
  const history = saved(
    [],
    [true, false].map((uncertain) => ({ messageId: String(uncertain), uncertain, text: legacy })),
  )
  const messages = voiceMessages([history], new Map())
  expect(messages.filter((m) => m.voiceReview).map((m) => m.voiceReview)).toEqual(['uncertain', 'unsent'])
  expect(messages.map(textOf).join('')).not.toContain('Instructions')
})

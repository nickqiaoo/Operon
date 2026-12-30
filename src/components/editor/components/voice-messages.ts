import { useLayoutEffect, useMemo, useState } from 'react'
import type { UIMessage } from 'ai'
import type { VoiceCallRecord, VoiceTranscript, VoiceTranscriptEvent } from '@shared/voice'
import { getInjectedInput } from './steer-message'

export type LiveTranscripts = ReadonlyMap<string, VoiceTranscript[]>

export function updateTranscript(state: LiveTranscripts, event: VoiceTranscriptEvent): LiveTranscripts {
  const { callId } = event
  const next = new Map(state)
  const entries = state.get(callId) ?? []
  if (event.type === 'voice.discard') next.delete(callId)
  else if (event.type === 'voice.boundary') {
    if (!entries.length || entries.some((item) => item.beforeMessageId === event.messageId)) return state
    next.set(
      callId,
      entries.map((item) => (item.beforeMessageId ? item : { ...item, beforeMessageId: event.messageId })),
    )
  } else {
    // Input recognition can lag behind the first audio of the reply.
    const index = entries.findIndex((item) => item.startMs > event.entry.startMs)
    const sorted = entries.slice()
    sorted.splice(index < 0 ? entries.length : index, 0, event.entry)
    next.set(callId, sorted)
  }
  return next
}

type Row = Pick<VoiceTranscript, 'role' | 'id' | 'text' | 'beforeMessageId'>

// Older handoffs stored the labelled dialogue inside the agent request.
export function requestRows(text: string): Row[] {
  if (!text.startsWith('<voice_request>\n') || !text.endsWith('</voice_request>')) return []
  const body = text.slice(0, -'</voice_request>'.length).split('\n\n').slice(1).join('\n\n')
  const rows: Row[] = []
  for (const line of (body || text).trim().split('\n')) {
    const match = /^(User|Voice assistant): (.*)$/.exec(line)
    if (match) rows.push({ id: String(rows.length), role: match[1] === 'User' ? 'user' : 'assistant', text: match[2] })
    else if (rows.length && line !== '</voice_request>') rows[rows.length - 1].text += '\n' + line
  }
  return rows
}

function groupRows(entries: VoiceTranscript[]) {
  const rows: Row[] = []
  for (const { id, role, text, beforeMessageId, source } of entries) {
    if (source === 'text') continue
    const last = rows.at(-1)
    if (last?.role === role && last.beforeMessageId === beforeMessageId) last.text += text
    else rows.push({ id, role, text, beforeMessageId })
  }
  return rows.filter((row) => row.text.trim())
}

export interface DisplayMessage extends UIMessage {
  browserUrls?: ReadonlySet<string>
  botBubble?: 'desktop' | 'phone'
  voiceLine?: 'transcript' | 'handoff'
  voiceStreaming?: boolean
  voiceReview?: 'uncertain' | 'unsent'
}

// Only these view models go to the list and navigation rail. The AI SDK keeps
// its original messages for resuming, approvals, persistence and future turns.
export function voiceMessages(messages: UIMessage[], live: LiveTranscripts): DisplayMessage[] {
  if (
    !live.size &&
    !messages.some(
      (m) =>
        m.parts[0]?.type === 'data-voice-call' || (m.metadata as { voiceCallId?: string } | undefined)?.voiceCallId,
    )
  ) {
    return messages
  }
  const messageIds = new Set(messages.map((m) => m.id))
  const output: DisplayMessage[] = []
  const before = new Map<string, DisplayMessage[]>()
  const saved = new Set<string>()
  const delegated = new Set<string>()
  const handoffs = new Set<string>()

  function append(callId: string, rows: Row[], requestId?: string, review?: DisplayMessage['voiceReview']) {
    const lastUser = requestId
      ? rows
          .slice()
          .reverse()
          .find((row) => row.role === 'user')
      : undefined
    for (const row of rows) {
      const owner = row === lastUser && requestId
      const message: DisplayMessage = {
        id: owner || `voice-line-${callId}-${row.id}`,
        role: row.role,
        parts: [{ type: 'text', text: row.text }],
        voiceLine: owner && !review ? 'handoff' : 'transcript',
        voiceReview: owner ? review : undefined,
      }
      // If the keyboard turn falls outside this page, keep the call in place.
      if (row.beforeMessageId && messageIds.has(row.beforeMessageId)) {
        const list = before.get(row.beforeMessageId) ?? []
        list.push(message)
        before.set(row.beforeMessageId, list)
      } else output.push(message)
    }
  }

  for (const message of messages) {
    const first = message.parts[0]
    if (first?.type === 'data-voice-call' && message.id.startsWith('voice-call-')) {
      const call = first.data as VoiceCallRecord
      saved.add(call.callId)
      for (const item of call.review ?? []) {
        if (messageIds.has(item.messageId)) continue
        const rows = requestRows(item.text)
        append(
          item.messageId,
          rows.length ? rows : [{ id: '0', role: 'user', text: item.text }],
          item.messageId,
          item.uncertain ? 'uncertain' : 'unsent',
        )
      }
      append(call.callId, groupRows(call.leftover))
      continue
    }
    const meta = message.metadata as { voiceCallId?: string; voiceTranscript?: VoiceTranscript[] } | undefined
    if (message.role === 'user' && meta?.voiceCallId && first?.type === 'text') {
      const rows = meta.voiceTranscript ? groupRows(meta.voiceTranscript) : requestRows(first.text)
      if (rows.length) {
        for (const entry of meta.voiceTranscript ?? []) delegated.add(meta.voiceCallId + ':' + entry.id)
        handoffs.add(message.id)
        append(meta.voiceCallId, rows, message.id)
        continue
      }
    }
    output.push(message)
  }
  for (const [callId, entries] of live) {
    if (saved.has(callId)) continue
    const start = output.length
    append(callId, groupRows(entries.filter((item) => !delegated.has(callId + ':' + item.id))))
    if (output.length > start) output[output.length - 1].voiceStreaming = true
  }
  if (!before.size && !handoffs.size) return output
  const result: DisplayMessage[] = []
  for (const message of output) {
    const earlier = before.get(message.id)
    if (earlier) {
      result.push(...earlier)
      before.delete(message.id)
    }
    // An injected handoff already has its own bubbles above the agent reply.
    if (handoffs.size && message.role === 'assistant') {
      const parts = message.parts.filter((part) => !handoffs.has(getInjectedInput(part)?.id ?? ''))
      if (parts.length !== message.parts.length) {
        if (parts.length) result.push({ ...message, parts })
        continue
      }
    }
    result.push(message)
  }
  return result
}

/** The id of the message the user typed and sent since `old`, if that is what came next. */
function addedByKeyboard(old: UIMessage[], messages: UIMessage[]): string | undefined {
  if (old.length && messages[old.length - 1]?.id !== old.at(-1)?.id) return undefined
  const added = messages[old.length]
  const meta = added?.metadata as { voiceCallId?: string; steer?: boolean } | undefined
  return added?.role === 'user' && !meta?.voiceCallId && !meta?.steer ? added.id : undefined
}

// A keyboard send can reach the SDK before the finished call reaches history.
// Anchor the live rows immediately and retire them only once history takes over.
export function useVoiceMessages(
  messages: UIMessage[],
  live: LiveTranscripts,
  dispatch: (event: VoiceTranscriptEvent) => void,
) {
  // Followed only during a call: messages change with every streamed token.
  const [seen, setSeen] = useState<{ messages: UIMessage[]; live: LiveTranscripts; keyboardId?: string }>()
  if (live.size === 0) {
    if (seen) setSeen(undefined)
  } else if (seen?.messages !== messages || seen.live !== live) {
    setSeen({ messages, live, keyboardId: seen && addedByKeyboard(seen.messages, messages) })
  }
  const keyboardId = seen?.keyboardId

  // Order the list on its first render. A temporary prepend would cause the
  // keyboard turn to mount as a deferred page of older history.
  const { display, events } = useMemo(() => {
    const events: VoiceTranscriptEvent[] = []
    for (const callId of live.keys()) {
      if (messages.some((message) => message.id === 'voice-call-' + callId)) {
        events.push({ type: 'voice.discard', callId })
      } else if (keyboardId) {
        events.push({ type: 'voice.boundary', callId, messageId: keyboardId })
      }
    }
    return { display: voiceMessages(messages, events.reduce(updateTranscript, live)), events }
  }, [messages, live, keyboardId])
  useLayoutEffect(() => {
    events.forEach(dispatch)
  }, [events, dispatch])
  return display
}

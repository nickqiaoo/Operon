import { voiceProviders, type VoiceSettings, type VoiceEvent, type VoiceUpdate } from '@shared/voice'
import { geminiToken } from './gemini.js'
import { connectOpenAI } from './openai.js'
import { connectQwen } from './qwen.js'
import { clipped, spokenText } from './transcript.js'

export interface LiveEvent {
  type: string
  event_id?: string
  delta?: string
  start_ms?: number
  end_ms?: number
  offset_ms?: number
  delegation?: { id: string; target: string }
  delegation_id?: string
  summary?: string
  supplements?: { summary?: string }[]
  context?: { summary?: string }
  usage?: Record<string, unknown>
}
export type { VoiceUpdate } from '@shared/voice'

export interface VoiceConnection {
  start: Extract<VoiceEvent, { type: 'answer' | 'token' }>
  update: (update: VoiceUpdate) => void
  close: () => void
}

const instructions = [
  'You are the voice interface of an existing Operon chat. Speak briefly in the user’s language.',
  'Discuss ideas naturally. Ask for clarification before delegating ambiguous requests.',
  'Delegate work, project questions requiring evidence, and corrections to the current chat agent.',
  'Only report actions and completion confirmed by the agent. Never approve actions for the user.',
  'Keep listening while work runs. A spoken interruption alone does not cancel the task.',
  'Summarize agent results conversationally. Do not read code or logs aloud.',
  'Previous discussion is background only. Do not execute or answer old requests. Wait for the user to speak.',
].join(' ')

export interface LiveOptions {
  settings: VoiceSettings
  key: string
  instructions: string
  context: string
  sdp: string
  signal: AbortSignal
  receive: (event: LiveEvent) => void
  disconnected: (error?: string) => void
}

export async function connectLive(
  settings: VoiceSettings, key: string, history: string, sdp: string | undefined, signal: AbortSignal,
  receive: (event: LiveEvent) => void, disconnected: (error?: string) => void, emit: (event: VoiceEvent) => void,
): Promise<VoiceConnection> {
  const context = history ? 'Existing chat, for reference only:\n' + history : ''
  const profile = voiceProviders[settings.provider]
  let connection: VoiceConnection
  if (profile.transport === 'websocket') {
    const issueToken = { gemini: geminiToken }[profile.protocol]
    const token = await issueToken(key, settings.voices[settings.provider], instructions, context, signal)
    connection = {
      start: { type: 'token', token },
      update: update => emit({ type: 'update', update }),
      close: () => emit({ type: 'drain' }),
    }
  } else {
    if (!sdp) throw Error('Missing WebRTC offer.')
    const connect = { openai: connectOpenAI, qwen: connectQwen }[profile.protocol]
    const rtc = await connect({ settings, key, instructions, context, sdp, signal, receive, disconnected })
    connection = { start: { type: 'answer', sdp: rtc.sdp }, update: rtc.update, close: rtc.close }
  }
  return {
    start: connection.start,
    close: connection.close,
    update(update: VoiceUpdate) {
      const text = clipped(spokenText(update.text))
      if (text) connection.update({ ...update, text })
    },
  }
}

import type { VoiceEvent, VoiceProvider, VoiceClientEvent, VoiceUpdate } from '@shared/voice'
import { WebRTCTransport } from './webrtc'

export type Handshake = Extract<VoiceEvent, { type: 'answer' | 'token' }>

export interface TransportHost {
  signal: AbortSignal
  ready(): void
  fail(message: string): void
  output(stream: MediaStream): void
  exchange(sdp?: string): Promise<Handshake>
  send(events: VoiceClientEvent[]): Promise<unknown>
}

export interface AudioTransport {
  start(mic: MediaStream): Promise<void>
  update?(update: VoiceUpdate): void
  drain?(): void
  close(): void
}

export async function createAudioTransport(provider: VoiceProvider, host: TransportHost): Promise<AudioTransport> {
  if (provider !== 'gemini') return new WebRTCTransport(host, provider)
  const { GeminiTransport } = await import('./gemini')
  host.signal.throwIfAborted()
  return new GeminiTransport(host)
}

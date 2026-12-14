import { voiceProviders, type VoiceProvider, type VoiceClientEvent, type VoiceUpdate } from '@shared/voice'
import { WebRTCTransport } from './webrtc'
import { WebSocketTransport } from './websocket'

export interface TransportHost {
  signal: AbortSignal
  ready(): void
  fail(message: string): void
  output(stream: MediaStream): void
  exchange(sdp?: string): Promise<string>
  send(events: VoiceClientEvent[]): Promise<unknown>
}

export interface AudioTransport {
  start(mic: MediaStream, context: AudioContext): Promise<void>
  mute?(muted: boolean): void
  stopAudio?(): void
  update?(update: VoiceUpdate): void
  drain?(): void
  close(): void
}

// Provider-specific wire format stays out of the audio capture and playback code.
export interface PcmSocket {
  connect(token: string, callbacks: {
    audio(pcm: string, sampleRate: number): void
    interrupt(): void
    event(event: VoiceClientEvent): void
    fail(message: string): void
  }): Promise<void>
  audio(pcm: string): void
  endAudio(): void
  update(update: VoiceUpdate): void
  close(): void
}

const socketAdapters = {
  gemini: async () => {
    const { GeminiSocket } = await import('./gemini')
    return new GeminiSocket()
  },
}

export async function createAudioTransport(provider: VoiceProvider, host: TransportHost): Promise<AudioTransport> {
  const profile = voiceProviders[provider]
  if (profile.transport === 'webrtc') return new WebRTCTransport(host, profile.protocol)
  const socket = await socketAdapters[profile.protocol]()
  host.signal.throwIfAborted()
  return new WebSocketTransport(host, socket)
}

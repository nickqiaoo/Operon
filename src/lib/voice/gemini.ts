import {
  FunctionResponseScheduling as Schedule, GoogleGenAI, Modality,
  type LiveServerMessage, type Session, type Transcription,
} from '@google/genai/web'
import { delegateTool, voiceProviders, type VoiceUpdate } from '@shared/voice'
import type { PcmSocket } from './transport'

type Callbacks = Parameters<PcmSocket['connect']>[1]

function offset(value: string | undefined, fallback: number) {
  return value && /^\d+(\.\d+)?s$/.test(value) ? Math.round(parseFloat(value) * 1000) : fallback
}

export class GeminiSocket implements PcmSocket {
  private session?: Session
  private callbacks!: Callbacks
  private startedAt = 0
  private closed = false
  private inputFinished = false
  private pending = new Map<string, { summary: string; timer: number }>()
  private active = new Set<string>()
  private seen = new Set<string>()

  async connect(token: string, callbacks: Callbacks) {
    if (!token.startsWith('auth_tokens/')) throw Error('Invalid Gemini Live session credential.')
    this.callbacks = callbacks
    this.startedAt = performance.now()
    const lost = () => { if (!this.closed) callbacks.fail('Gemini Live connection lost.') }
    // The 3.6.1 SDK still warns about v1alpha. Both the current token and Live APIs use v1beta.
    const ai = new GoogleGenAI({ apiKey: token, httpOptions: { apiVersion: 'v1beta' } })
    const session = await ai.live.connect({
      model: voiceProviders.gemini.model, config: { responseModalities: [Modality.AUDIO] },
      callbacks: {
        onmessage: message => {
          if (this.closed) return
          try { this.receive(message) } catch { callbacks.fail('Invalid Gemini Live response.') }
        },
        onerror: lost, onclose: lost,
      },
    }).catch(() => { throw Error('Could not connect to Gemini Live.') })
    if (this.closed) session.close()
    else this.session = session
  }

  private transcript(role: 'user' | 'assistant', part?: Transcription) {
    if (!part) return
    if (part.text) {
      const startMs = offset(part.startOffset, Math.round(performance.now() - this.startedAt))
      this.callbacks.event({ type: 'transcript', role, text: part.text, startMs, endMs: offset(part.endOffset, startMs) })
    }
    if (role === 'user') this.inputFinished = !!part.finished
  }

  private receive(message: LiveServerMessage) {
    const content = message.serverContent
    if (content?.interrupted) this.callbacks.interrupt()
    else for (const part of content?.modelTurn?.parts ?? []) {
      const inline = part.inlineData
      if (inline?.data && inline.mimeType?.startsWith('audio/pcm')) {
        this.callbacks.audio(inline.data, Number(inline.mimeType.match(/rate=(\d+)/)?.[1]) || 24000)
      }
    }
    this.transcript('user', content?.inputTranscription)
    this.transcript('assistant', content?.outputTranscription)
    const totalTokenCount = message.usageMetadata?.totalTokenCount
    if (totalTokenCount !== undefined) this.callbacks.event({ type: 'usage', totalTokenCount })

    for (const id of message.toolCallCancellation?.ids ?? []) {
      clearTimeout(this.pending.get(id)?.timer)
      this.pending.delete(id)
      this.seen.add(id)
      if (this.active.delete(id)) this.callbacks.event({ type: 'cancel', id })
    }
    for (const call of message.toolCall?.functionCalls ?? []) {
      const id = call.id
      if (!id || call.name !== delegateTool || this.seen.has(id)) continue
      this.seen.add(id)
      const summary = typeof call.args?.summary === 'string' ? call.args.summary.slice(0, 2000) : ''
      // Tool calls and user transcripts are independent streams. Wait for final input, with a
      // bounded fallback for turns without a finished marker. The server still requires speech.
      const timer = window.setTimeout(() => this.delegate(id), 1100)
      this.pending.set(id, { summary, timer })
    }
    if (this.inputFinished) {
      for (const id of this.pending.keys()) this.delegate(id)
      if (content?.turnComplete) this.inputFinished = false
    }
  }

  private delegate(id: string) {
    const pending = this.pending.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(id)
    this.inputFinished = false
    this.active.add(id)
    this.callbacks.event({ type: 'delegate', id, summary: pending.summary })
  }

  private send(write: (session: Session) => void) {
    if (!this.session || this.closed) return
    try { write(this.session) } catch { this.callbacks.fail('Gemini Live connection lost.') }
  }

  audio(data: string) {
    this.send(session => session.sendRealtimeInput({ audio: { data, mimeType: 'audio/pcm;rate=16000' } }))
  }

  endAudio() {
    this.send(session => session.sendRealtimeInput({ audioStreamEnd: true }))
  }

  update(update: VoiceUpdate) {
    const id = update.delegationId
    this.send(session => {
      if (!id) {
        session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: 'Chat context only: ' + update.text }] }], turnComplete: false })
        return
      }
      // One agent turn may include several injected instructions. Complete older calls silently.
      for (const previous of update.completedIds ?? []) {
        if (this.active.delete(previous)) session.sendToolResponse({ functionResponses: [{
          id: previous, name: delegateTool, response: {}, willContinue: false, scheduling: Schedule.SILENT,
        }] })
      }
      if (!this.active.has(id)) return
      const progress = update.kind === 'progress'
      const willContinue = progress || !!update.ongoing
      const silent = progress || (update.ongoing && update.kind === 'receipt')
      session.sendToolResponse({ functionResponses: [{
        name: delegateTool, id, response: update.kind === 'error' ? { error: update.text } : { output: update.text },
        scheduling: silent ? Schedule.SILENT : Schedule.WHEN_IDLE, willContinue,
      }] })
      if (!willContinue) this.active.delete(id)
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) clearTimeout(pending.timer)
    this.pending.clear()
    this.session?.close()
  }
}

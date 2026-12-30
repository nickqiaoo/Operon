import { GoogleGenAI, InteractionWebRTCTransport, type InteractionWebRTCConnection } from '@google/genai/web'
import { delegateTool, type VoiceClientEvent, type VoiceUpdate } from '@shared/voice'
import type { AudioTransport, TransportHost } from './transport'

// The SDK's ServerEvent union doesn't yet include the Live Interactions events.
interface LiveEvent {
  event_type: string
  transcript_id?: string
  transcription_type?: string
  source?: string
  text?: string
  call_id?: string
  name?: string
  arguments?: { summary?: string }
  usage?: { total_tokens?: number }
  status?: unknown
}

export class GeminiTransport implements AudioTransport {
  private transport?: InteractionWebRTCTransport
  private session?: InteractionWebRTCConnection
  private startedAt = 0
  private closed = false
  private draining = false
  private finished = false
  private drainTimer?: number
  private transcripts = new Map<string, 'user' | 'assistant'>()
  private inputFinished = false
  private pending = new Map<string, { summary: string; timer: number }>()
  private active = new Set<string>()
  private seen = new Set<string>()
  private updates: VoiceUpdate[] = []
  private totalTokens = 0
  private events: VoiceClientEvent[] = []
  private sending = false
  private flushTimer?: number

  constructor(private host: TransportHost) {}

  async start(mic: MediaStream) {
    const credential = await this.host.exchange()
    if (this.closed || this.draining) return
    if (credential.type !== 'token' || !credential.token.startsWith('auth_tokens/') || !credential.interactionId) {
      throw Error('Invalid Gemini Live session credential.')
    }
    const ai = new GoogleGenAI({ apiKey: credential.token, apiVersion: 'v1beta' })
    const transport = (this.transport = new InteractionWebRTCTransport({
      mediaStream: mic,
      onPeerConnection: (pc) => {
        if (pc instanceof RTCPeerConnection)
          pc.addEventListener('track', ({ track }) => {
            if (track.kind === 'audio') this.host.output(new MediaStream([track]))
          })
      },
    }))
    this.startedAt = performance.now()
    const session = await ai.interactions
      .connect(
        credential.interactionId,
        {
          transport,
          api_version: 'v1beta',
        },
        { timeout_ms: 30000 },
      )
      .catch(() => {
        throw Error('Could not connect to Gemini Live.')
      })
    if (this.closed || this.draining) {
      void session.cancel().catch(() => transport.close())
      return
    }
    this.session = session
    void this.listen(session)
    for (const update of this.updates.splice(0)) this.update(update)
    this.host.ready()
  }

  private async listen(session: InteractionWebRTCConnection) {
    try {
      for await (const event of session.receive()) {
        if (this.closed) return
        this.receive(event)
      }
    } catch {
      // SDK errors can include the signaling request. Only report a generic error.
    }
    if (this.draining) this.finish()
    else if (!this.closed) this.host.fail('Gemini Live connection lost.')
  }

  private receive(event: LiveEvent) {
    const id = event.transcript_id
    switch (event.event_type) {
      case 'output.transcript.start':
        if (event.source === 'user') this.inputFinished = false
        if (id) this.transcripts.set(id, event.source === 'user' ? 'user' : 'assistant')
        break
      case 'output.transcript.delta': {
        const role = id && this.transcripts.get(id)
        if (!role || event.transcription_type === 'interim' || !event.text) return
        const now = Math.round(performance.now() - this.startedAt)
        this.enqueue({ type: 'transcript', role, text: event.text, startMs: now, endMs: now })
        break
      }
      case 'output.transcript.stop':
        if (!id) return
        if (this.transcripts.get(id) === 'user') {
          this.inputFinished = true
          for (const callId of this.pending.keys()) this.delegate(callId)
        }
        this.transcripts.delete(id)
        break
      case 'function_call': {
        const callId = event.call_id
        if (this.draining || !callId || event.name !== delegateTool || this.seen.has(callId)) return
        this.seen.add(callId)
        const summary = typeof event.arguments?.summary === 'string' ? event.arguments.summary.slice(0, 2000) : ''
        // The call can precede its transcript. The server still requires actual user speech.
        const timer = window.setTimeout(() => this.delegate(callId), 1100)
        this.pending.set(callId, { summary, timer })
        if (this.inputFinished) this.delegate(callId)
        break
      }
      case 'usage_update': {
        const count = event.usage?.total_tokens
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
          this.totalTokens += count
          this.enqueue({ type: 'usage', totalTokenCount: this.totalTokens })
        }
        break
      }
      case 'interaction.status_update':
        if (event.status === 'failed') this.host.fail('Gemini Live session failed.')
        break
      case 'error':
        this.host.fail('Gemini Live session failed.')
        break
    }
  }

  private delegate(id: string) {
    const pending = this.pending.get(id)
    if (!pending || this.draining) return
    clearTimeout(pending.timer)
    this.pending.delete(id)
    this.inputFinished = false
    this.active.add(id)
    this.enqueue({ type: 'delegate', id, summary: pending.summary })
  }

  // One ordered stream of control events, never audio. A delegate must follow its transcript.
  private enqueue(event: VoiceClientEvent) {
    if (this.closed) return
    this.events.push(event)
    if (!this.sending && this.flushTimer === undefined) {
      this.flushTimer = window.setTimeout(() => void this.flush(), 35)
    }
  }

  private async flush() {
    this.flushTimer = undefined
    this.sending = true
    try {
      while (this.events.length && !this.closed) await this.host.send(this.events.splice(0, 64))
    } catch {
      this.host.fail('Could not sync voice chat.')
    } finally {
      this.sending = false
    }
  }

  update(update: VoiceUpdate) {
    if (this.closed || this.draining) return
    const session = this.session
    if (!session) {
      this.updates.push(update)
      return
    }
    const id = update.delegationId
    const lost = () => this.host.fail('Gemini Live connection lost.')
    // Live Interactions has one function_result per call. Keep the tool open during progress.
    if (!id || update.ongoing || update.kind === 'progress') {
      if (id && (!this.active.has(id) || update.kind === 'receipt')) return
      void session.send('Chat context only: ' + update.text).catch(lost)
      return
    }
    for (const callId of [...(update.completedIds ?? []), id]) {
      if (!this.active.delete(callId)) continue
      void session
        .send({
          event_type: 'function_result',
          call_id: callId,
          name: delegateTool,
          is_error: update.kind === 'error',
          result: { output: callId === id ? update.text : 'Included in the latest request.' },
        })
        .catch(lost)
    }
  }

  drain() {
    if (this.draining || this.closed) return
    this.draining = true
    if (!this.session) {
      this.finish()
      return
    }
    // Leave time for the last captions and for the ordered batch to reach Operon.
    this.drainTimer = window.setTimeout(() => this.finish(), 1200)
    void this.session.complete().catch(() => this.finish())
  }

  private finish() {
    if (this.finished || this.closed) return
    this.finished = true
    clearTimeout(this.drainTimer)
    this.enqueue({ type: 'drained' })
    this.closeMedia()
  }

  private closeMedia() {
    for (const item of this.pending.values()) clearTimeout(item.timer)
    this.pending.clear()
    this.session?.detach()
    this.transport?.close()
  }

  close() {
    this.closed = true
    clearTimeout(this.drainTimer)
    clearTimeout(this.flushTimer)
    this.closeMedia()
  }
}

import { createAudioTransport, type AudioTransport, type Handshake, type TransportHost } from './voice/transport'
import type { VoiceCallRecord, VoiceDraft, VoiceEvent, VoiceProvider } from '@shared/voice'
import { apiAuthHeaders, getBaseUrl, request } from './api-client'

export interface VoiceDraftTarget {
  getDraft: () => Promise<VoiceDraft>
  setBinding?: (busy: boolean) => void
  onBound: (chatId: number) => void
}

type EndReason = VoiceCallRecord['endReason']
let active: VoiceCall | undefined

// Analysis taps never connect to the speakers. The audio element remains the
// only playback path, and muting the mic leaves the remote track intact.
function audioProbe(context: AudioContext, stream: MediaStream) {
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.55
  const source = context.createMediaStreamSource(stream)
  source.connect(analyser)
  const wave = new Float32Array(analyser.fftSize)
  const bins = new Uint8Array(analyser.frequencyBinCount)
  const bin = (hz: number) => Math.round((hz * analyser.fftSize) / context.sampleRate)
  const low = bin(90),
    mid = bin(650),
    high = bin(4200)

  function rms() {
    analyser.getFloatTimeDomainData(wave)
    let sum = 0
    for (const value of wave) sum += value * value
    return Math.sqrt(sum / wave.length)
  }

  return {
    rms,
    sample() {
      const volume = Math.min(1, Math.max(0, (rms() - 0.006) * 9))
      if (!volume) return { volume: 0, brightness: 0 }
      analyser.getByteFrequencyData(bins)
      let bass = 0,
        treble = 0
      for (let i = low; i < mid; i++) bass += bins[i]
      for (let i = mid; i < high; i++) treble += bins[i]
      const brightness = treble / (high - mid) / (1 + bass / (mid - low))
      return { volume, brightness: Math.min(1, brightness) }
    },
    disconnect: () => source.disconnect(),
  }
}

export class VoiceCall {
  private readonly id = crypto.randomUUID()
  private readonly controller = new AbortController()
  private transport?: AudioTransport
  private readonly player = new Audio()
  private mic?: MediaStream
  private context?: AudioContext
  private meter?: number
  private input?: ReturnType<typeof audioProbe>
  private output?: ReturnType<typeof audioProbe>
  private timeout?: number
  private target?: () => VoiceDraftTarget
  private finishSetup!: () => void
  private readonly setup = new Promise<void>((resolve) => {
    this.finishSetup = resolve
  })
  private chatId?: number
  private binding?: Promise<void>
  private closing?: Promise<void>
  private requested = false
  private stopped = false
  private connected = false
  private receivedReply = false
  private receivedAudio = false
  private playbackStarted = false
  private signal = this.controller.signal

  constructor(private notify: (event: VoiceEvent | { type: 'connected' }) => void) {}

  private ready() {
    if (this.stopped || this.connected) return
    this.connected = true
    clearTimeout(this.timeout)
    this.notify({ type: 'connected' })
  }

  sampleAudio() {
    return { input: this.input?.sample(), output: this.output?.sample() }
  }

  private acceptBound(id: number) {
    if (this.chatId !== undefined) return
    this.chatId = id
    this.target?.().onBound(id)
  }

  private async bind(target: VoiceDraftTarget) {
    const path = '/voice/' + this.id + '/bind'
    target.setBinding?.(true)
    try {
      const draft = await target.getDraft().catch(async (error) => {
        // Release a pending handoff immediately if preparing the workspace failed.
        await request(path, { method: 'POST', body: JSON.stringify({ cancelled: true }) }).catch(() => undefined)
        throw error
      })
      const { chatId } = await request<{ chatId: number }>(path, { method: 'POST', body: JSON.stringify(draft) })
      this.acceptBound(chatId)
    } finally {
      target.setBinding?.(false)
    }
  }

  private async ensureChat() {
    if (this.chatId !== undefined || !this.target) return
    return (this.binding ??= this.bind(this.target()).finally(() => {
      this.binding = undefined
    }))
  }

  async beforeSend() {
    // The control stream must be registered before the keyboard can bind it.
    await this.setup
    if (this.stopped) await this.closing
    else await this.ensureChat()
    return this.chatId
  }

  async start(target: number | (() => VoiceDraftTarget), provider: VoiceProvider, voice: string) {
    if (typeof target === 'number') this.chatId = target
    else this.target = target
    active?.stop('switched-chat')
    active = this
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (this.stopped) {
        mic.getTracks().forEach((track) => track.stop())
        return
      }
      this.mic = mic
      const track = mic.getAudioTracks()[0]
      track.onended = () => this.fail('Microphone disconnected.')
      this.timeout = window.setTimeout(() => this.fail('Voice connection timed out.'), 35000)
      const context = (this.context = new AudioContext())
      this.input = audioProbe(context, mic)
      this.monitorSpeech()
      const host: TransportHost = {
        signal: this.signal,
        ready: () => this.ready(),
        fail: (message) => this.fail(message),
        output: (remote) => {
          if (this.stopped) return
          this.player.srcObject = remote
          this.output?.disconnect()
          this.output = audioProbe(context, remote)
          void this.player
            .play()
            .then(() => {
              this.playbackStarted = true
            })
            .catch(() => this.fail('Unable to play voice audio.'))
        },
        // The control stream stays open after the initial SDP answer or ephemeral token.
        exchange: (sdp) =>
          new Promise<Handshake>((resolve, reject) => {
            void this.stream(provider, voice, sdp, resolve).catch((error) => {
              reject(error)
              this.fail(error instanceof Error ? error.message : 'Voice connection failed.')
            })
          }),
        send: (events) =>
          request('/voice/' + this.id + '/events', {
            method: 'POST',
            body: JSON.stringify(events),
            signal: this.signal,
          }),
      }
      const transport = await createAudioTransport(provider, host)
      if (this.stopped) {
        transport.close()
        return
      }
      this.transport = transport
      await this.transport.start(mic)
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'Voice connection failed.')
    }
  }

  private async stream(
    provider: VoiceProvider,
    voice: string,
    sdp: string | undefined,
    answer: (value: Handshake) => void,
  ) {
    const base = await getBaseUrl()
    this.signal.throwIfAborted()
    this.requested = true
    const response = await fetch(base + '/voice/start', {
      method: 'POST',
      signal: this.signal,
      headers: { ...apiAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: this.id,
        chatId: this.chatId,
        draft: this.target ? true : undefined,
        provider,
        voice,
        sdp,
      }),
    })
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => null)
      throw Error(typeof body?.error === 'string' ? body.error : 'Voice setup failed. Check your provider settings.')
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        if (this.stopped) return
        throw Error('Voice session ended.')
      }
      pending += value
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        if (!line) continue
        const event: VoiceEvent = JSON.parse(line)
        if (event.type === 'caption' && event.role === 'assistant') this.receivedReply = true
        if (event.type === 'answer' || event.type === 'token') {
          if ((event.type === 'answer') !== !!sdp) throw Error('Unexpected voice transport.')
          this.finishSetup()
          answer(event)
        } else if (event.type === 'chat.required') {
          void this.ensureChat().catch(() => {
            /* The server returns a failed delivery or save error. */
          })
        } else if (event.type === 'chat.bound') this.acceptBound(event.chatId)
        else if (event.type === 'update') this.transport?.update?.(event.update)
        else if (event.type === 'drain') this.transport?.drain?.()
        else if (event.type === 'error') {
          if (this.stopped) this.notify(event)
          else this.fail(event.message)
        } else if (
          !this.stopped ||
          event.type === 'saved' ||
          event.type === 'delivery' ||
          event.type === 'caption' ||
          event.type === 'voice.boundary' ||
          event.type === 'voice.discard'
        )
          this.notify(event)
      }
    }
  }

  // Keep speech notifications independent of frame rate and window visibility.
  private monitorSpeech() {
    let last = 0
    this.meter = window.setInterval(() => {
      if (!this.receivedAudio && (this.output?.rms() ?? 0) > 0.006) this.receivedAudio = true
      const rms = this.input?.rms() ?? 0
      if (this.connected && rms > 0.025 && Date.now() - last > 500) {
        last = Date.now()
        void request('/voice/' + this.id + '/speaking', { method: 'POST' }).catch(() => undefined)
      }
    }, 100)
  }

  muteSpeaker(muted: boolean) {
    this.player.muted = muted
  }

  mute(muted: boolean) {
    this.mic?.getAudioTracks().forEach((track) => {
      track.enabled = !muted
    })
  }

  private fail(message: string) {
    if (this.stopped) return
    this.notify({ type: 'error', message })
    this.stop('error')
  }

  stop(reason: EndReason) {
    if (this.stopped) return this.closing
    this.stopped = true
    this.finishSetup()
    if (active === this) active = undefined
    clearTimeout(this.timeout)
    clearInterval(this.meter)
    this.mic?.getTracks().forEach((track) => track.stop())
    if (this.connected) {
      console.info('[voice] Playback summary', {
        reason,
        replyCaption: this.receivedReply,
        remoteTrack: !!this.output,
        nonSilentAudio: this.receivedAudio,
        playbackStarted: this.playbackStarted,
        speakerMuted: this.player.muted,
        contextState: this.context?.state,
      })
    }
    this.player.pause()
    this.player.srcObject = null
    this.input?.disconnect()
    this.output?.disconnect()
    void this.context?.close()
    if (!this.requested) {
      this.transport?.close()
      this.controller.abort()
      return
    }
    // Stop recording immediately, but allow final transcripts and usage to reach the server.
    const timer = window.setTimeout(
      () => {
        this.transport?.close()
        this.controller.abort()
      },
      this.target ? 35000 : 5000,
    )
    this.closing = request<{ chatId?: number }>('/voice/' + this.id + '/stop', {
      method: 'POST',
      body: JSON.stringify({ reason }),
      signal: this.signal,
    })
      .then(({ chatId }) => {
        if (chatId !== undefined) this.acceptBound(chatId)
      })
      .catch(() => this.controller.abort())
      .finally(() => {
        clearTimeout(timer)
        this.transport?.close()
      })
    return this.closing
  }
}

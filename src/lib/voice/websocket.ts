import type { VoiceClientEvent, VoiceUpdate } from '@shared/voice'
import captureCode from './capture.worklet.js?raw'
import type { AudioTransport, PcmSocket, TransportHost } from './transport'

export class WebSocketTransport implements AudioTransport {
  private readonly capture = new AudioContext({ sampleRate: 16000 })
  private processor?: AudioWorkletNode
  private readonly playing = new Set<AudioBufferSourceNode>()
  private nextPlay = 0
  private muted = false
  private stopped = false
  private closed = false
  private readonly updates: VoiceUpdate[] = []
  private readonly events: VoiceClientEvent[] = []
  private flushTimer?: number
  private drainTimer?: number
  private sending = false

  constructor(private host: TransportHost, private socket: PcmSocket) {}

  async start(mic: MediaStream, context: AudioContext) {
    const url = URL.createObjectURL(new Blob([captureCode], { type: 'text/javascript' }))
    try {
      await Promise.all([this.capture.audioWorklet.addModule(url), this.capture.resume(), context.resume()])
    } finally {
      URL.revokeObjectURL(url)
    }
    if (this.stopped) return
    const output = context.createMediaStreamDestination()
    this.host.output(output.stream)
    const token = await this.host.exchange()
    if (this.stopped) return
    await this.socket.connect(token, {
      audio: (data, rate) => this.play(output, data, rate),
      interrupt: () => this.interrupt(),
      event: event => this.enqueue(event),
      fail: this.host.fail,
    })
    if (this.stopped) { this.socket.close(); return }
    const node = this.processor = new AudioWorkletNode(this.capture, 'voice-capture', {
      numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
    })
    node.onprocessorerror = () => this.host.fail('Microphone capture failed.')
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (!this.muted && !this.stopped) this.socket.audio(btoa(String.fromCharCode(...new Uint8Array(data))))
    }
    this.capture.createMediaStreamSource(mic).connect(node)
    for (const update of this.updates.splice(0)) this.socket.update(update)
    this.host.ready()
  }

  private play(output: MediaStreamAudioDestinationNode, data: string, rate: number) {
    if (this.stopped) return
    const context = output.context
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
    const samples = new Int16Array(bytes.buffer)
    if (!samples.length) return
    const audio = context.createBuffer(1, samples.length, rate)
    const channel = audio.getChannelData(0)
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768
    const source = context.createBufferSource()
    source.buffer = audio
    source.connect(output)
    source.onended = () => { this.playing.delete(source); source.disconnect() }
    this.playing.add(source)
    if (this.nextPlay <= context.currentTime) this.nextPlay = context.currentTime + 0.035
    source.start(this.nextPlay)
    this.nextPlay += audio.duration
  }

  private interrupt() {
    for (const source of this.playing) { source.stop(); source.disconnect() }
    this.playing.clear()
    this.nextPlay = 0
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
    if (this.stopped) return
    if (!this.processor) this.updates.push(update)
    else this.socket.update(update)
  }

  mute(muted: boolean) {
    this.muted = muted
    if (muted) this.socket.endAudio()
  }

  stopAudio() {
    if (this.stopped) return
    this.stopped = true
    this.processor?.port.close()
    this.processor?.disconnect()
    void this.capture.close()
    this.interrupt()
    if (!this.muted) this.socket.endAudio()
  }

  drain() {
    // Google can finish transcribing after audioStreamEnd. Keep the socket open briefly.
    this.drainTimer = window.setTimeout(() => {
      this.socket.close()
      this.enqueue({ type: 'drained' })
    }, this.processor ? 900 : 0)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.stopAudio()
    clearTimeout(this.drainTimer)
    clearTimeout(this.flushTimer)
    this.socket.close()
  }
}

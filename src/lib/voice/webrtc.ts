import { OpenAILiveWebRTC } from 'openai/live/webrtc'
import type { AudioTransport, TransportHost } from './transport'

export class WebRTCTransport implements AudioTransport {
  private readonly live?: OpenAILiveWebRTC
  private readonly pc: RTCPeerConnection
  private disconnectTimer?: number

  constructor(
    private host: TransportHost,
    provider: 'openai' | 'qwen',
  ) {
    if (provider === 'openai') this.live = new OpenAILiveWebRTC()
    this.pc = this.live?.peerConnection ?? new RTCPeerConnection()
  }

  async start(mic: MediaStream) {
    const { pc, live, host } = this
    const track = mic.getAudioTracks()[0]
    pc.ontrack = ({ track }) => {
      if (track.kind === 'audio') host.output(new MediaStream([track]))
    }
    const exchangeSdp = async (sdp: string) => {
      const answer = await host.exchange(sdp)
      if (answer.type !== 'answer') throw Error('Missing WebRTC answer.')
      return answer.sdp
    }
    if (!live) return this.connectQwen(pc, track, exchangeSdp)
    pc.addTrack(track, mic)
    let started = false
    live.on('session.started', () => {
      started = true
      if (live.state === 'connected') host.ready()
    })
    live.onConnectionEvent((event) => {
      if (event.type === 'closed' && event.reason === 'remote') host.fail('Voice connection lost.')
      if (event.type === 'error' && event.fatal) host.fail('Voice connection lost.')
    })
    await live.connect({ exchangeSdp, signal: host.signal, timeoutMs: 35000 })
    if (started) host.ready()
  }

  private async connectQwen(
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    exchangeSdp: (sdp: string) => Promise<string>,
  ) {
    // Qwen expects both m-lines and an open channel before sending audio.
    const events = pc.createDataChannel('oai-events')
    const sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender
    pc.addTransceiver('video', { direction: 'recvonly' })
    let channelOpen = false
    let sending = false
    const startAudio = () => {
      if (sending || !channelOpen || pc.connectionState !== 'connected' || this.host.signal.aborted) return
      sending = true
      void sender
        .replaceTrack(track)
        .then(() => this.host.ready())
        .catch(() => this.host.fail('Could not start microphone audio.'))
    }
    pc.onconnectionstatechange = () => {
      clearTimeout(this.disconnectTimer)
      const lost = () => this.host.fail('Voice connection lost.')
      if (pc.connectionState === 'failed') lost()
      else if (pc.connectionState === 'disconnected') this.disconnectTimer = window.setTimeout(lost, 5000)
      else startAudio()
    }
    // Qwen may deliver a caption on either channel or both. The server
    // deduplicates the RTC copy against the control socket by event_id.
    let pending = Promise.resolve()
    const bind = (channel: RTCDataChannel) => {
      const opened = () => {
        channelOpen = true
        startAudio()
      }
      channel.onopen = opened
      if (channel.readyState === 'open') opened()
      channel.onmessage = ({ data }) => {
        if (typeof data !== 'string') return
        let event: Record<string, unknown>
        try {
          event = JSON.parse(data)
        } catch {
          return
        }
        if (!event) return
        const { type, event_id, delta, start_ms, end_ms } = event
        if (type === 'error' || type === 'session.error') return this.host.fail('Qwen reported a voice session error.')
        if (type !== 'session.input_transcript.delta' && type !== 'session.output_transcript.delta') return
        if (
          typeof event_id !== 'string' ||
          typeof delta !== 'string' ||
          !delta ||
          typeof start_ms !== 'number' ||
          typeof end_ms !== 'number'
        )
          return
        const role = type === 'session.input_transcript.delta' ? 'user' : 'assistant'
        pending = pending
          .then(async () => {
            if (!this.host.signal.aborted)
              await this.host.send([
                {
                  type: 'transcript',
                  eventId: event_id,
                  role,
                  text: delta,
                  startMs: start_ms,
                  endMs: end_ms,
                },
              ])
          })
          .catch(() => {
            /* The control socket still receives captions. */
          })
      }
    }
    bind(events)
    pc.ondatachannel = ({ channel }) => bind(channel)
    await pc.setLocalDescription(await pc.createOffer())
    this.host.signal.throwIfAborted()
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve, reject) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') resolve()
        }
        this.host.signal.addEventListener('abort', () => reject(this.host.signal.reason), { once: true })
      })
    }
    const sdp = await exchangeSdp(pc.localDescription!.sdp)
    if (this.host.signal.aborted) return
    await pc.setRemoteDescription({ type: 'answer', sdp })
    startAudio()
  }

  close() {
    clearTimeout(this.disconnectTimer)
    if (this.live) this.live.close()
    else this.pc.close()
  }
}

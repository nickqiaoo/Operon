import { userEvent } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'
import type { VoiceClientEvent, VoiceEvent } from '@shared/voice'
import { VoiceCall } from '../voice'

test('Gemini SDK negotiates WebRTC audio, routes tools and saves late speech', async () => {
  // Chromium requires user activation before an AudioContext can run.
  const button = document.body.appendChild(document.createElement('button'))
  await userEvent.click(button)
  button.remove()
  const context = new AudioContext()
  const input = context.createMediaStreamDestination()
  const tone = context.createOscillator()
  tone.connect(input)
  const mic = input.stream.getAudioTracks()[0]
  const play = HTMLMediaElement.prototype.play
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    this.muted = true
    return play.call(this)
  })
  vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue(input.stream)
  const notify = vi.fn()
  const call = new VoiceCall(notify)
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 4500, interval: 25 })

  const tools: unknown[] = []
  const events: VoiceClientEvent[] = []
  // Real SDK and native RTP/DataChannel, with a local peer standing in for Google.
  const peer = new RTCPeerConnection()
  const loopbackSdp = (sdp: string) => sdp.replace(/[a-f0-9-]+\.local\b/gi, '127.0.0.1')
  let channel!: RTCDataChannel
  peer.ondatachannel = (event) => {
    channel = event.channel
    channel.onmessage = ({ data }) => {
      const message = JSON.parse(data)
      if (message.event_type === 'interaction.complete') {
        channel.send(
          JSON.stringify({
            events: [
              { event_type: 'output.transcript.start', transcript_id: 'm', source: 'model' },
              { event_type: 'output.transcript.delta', transcript_id: 'm', text: 'tail' },
              { event_type: 'output.transcript.stop', transcript_id: 'm' },
              { event_type: 'interaction.completed' },
            ],
          }),
        )
      } else tools.push(message)
    }
  }
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const emit = (event: VoiceEvent) => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
  const stop = new Promise<void>((resolve) => {
    const original = window.fetch
    vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/voice/start')) {
        const body = JSON.parse(String(init?.body))
        expect(body).toMatchObject({ voice: 'Kore', provider: 'gemini', chatId: 42 })
        expect(body).not.toHaveProperty('sdp')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
              emit({ type: 'token', interactionId: 'test-live', token: 'auth_tokens/short-lived' })
            },
          }),
        )
      }
      if (path.endsWith('/v1beta/interactions/test-live:webrtc')) {
        expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('auth_tokens/short-lived')
        const { offer_sdp } = JSON.parse(String(init?.body))
        await peer.setRemoteDescription({ type: 'offer', sdp: loopbackSdp(offer_sdp) })
        peer.addTrack(mic.clone())
        await peer.setLocalDescription(await peer.createAnswer())
        await wait(() => expect(peer.iceGatheringState).toBe('complete'))
        return Response.json({ answer_sdp: loopbackSdp(peer.localDescription!.sdp) })
      }
      if (path.endsWith('/events')) {
        const batch: VoiceClientEvent[] = JSON.parse(String(init?.body))
        events.push(...batch)
        if (batch.some((item) => item.type === 'drained')) {
          emit({ type: 'saved' })
          stream.close()
          resolve()
        }
        return Response.json({ ok: true })
      }
      if (path.endsWith('/stop')) {
        emit({ type: 'drain' })
        await stop
        return Response.json({ ok: true })
      }
      if (path.endsWith('/speaking')) return Response.json({ ok: true })
      return original(url, init)
    })
  })
  try {
    tone.start()
    void call.start(42, 'gemini', 'Kore')
    await wait(() => expect(notify).toHaveBeenCalledWith({ type: 'connected' }))
    await wait(() => expect(channel?.label).toBe('events'))
    const remote = peer.getReceivers().find((receiver) => receiver.track.kind === 'audio')!
    const analyser = context.createAnalyser()
    context.createMediaStreamSource(new MediaStream([remote.track])).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const hasAudio = () => {
      analyser.getFloatTimeDomainData(samples)
      return samples.some((value) => Math.abs(value) > 0.01)
    }
    await wait(() => expect(hasAudio()).toBe(true))
    await wait(() => expect(call.sampleAudio().output?.volume).toBeGreaterThan(0.1))
    call.mute(true)
    expect(mic.enabled).toBe(false)
    await wait(() => expect(hasAudio()).toBe(false))
    call.mute(false)
    expect(mic.enabled).toBe(true)
    await wait(() => expect(hasAudio()).toBe(true))
    const delegate = {
      event_type: 'function_call',
      call_id: 'one',
      name: 'delegate_to_agent',
      arguments: { summary: 'inspect' },
    }
    channel.send(
      JSON.stringify({
        events: [
          { event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' },
          { event_type: 'output.transcript.delta', transcript_id: 'u', transcription_type: 'interim', text: 'wrong' },
          delegate,
          delegate,
          { event_type: 'output.transcript.delta', transcript_id: 'u', transcription_type: 'final', text: 'check' },
          { event_type: 'output.transcript.stop', transcript_id: 'u' },
          { event_type: 'usage_update', usage: { total_tokens: 10 } },
          { event_type: 'usage_update', usage: { total_tokens: 3 } },
        ],
      }),
    )
    await wait(() =>
      expect(events).toMatchObject([
        { type: 'transcript', role: 'user', text: 'check' },
        { type: 'delegate', id: 'one', summary: 'inspect' },
        { type: 'usage', totalTokenCount: 10 },
        { type: 'usage', totalTokenCount: 13 },
      ]),
    )
    emit({ type: 'update', update: { kind: 'receipt', text: 'started', delegationId: 'one', ongoing: true } })
    emit({ type: 'update', update: { kind: 'progress', text: 'working', delegationId: 'one' } })
    emit({ type: 'update', update: { kind: 'result', text: 'done', delegationId: 'one' } })
    await wait(() =>
      expect(tools).toMatchObject([
        { event_type: 'input', content: [{ type: 'text', text: 'Chat context only: working' }] },
        { event_type: 'function_result', call_id: 'one', name: 'delegate_to_agent', result: { output: 'done' } },
      ]),
    )
    call.stop('user')
    expect(mic.readyState).toBe('ended')
    await wait(() => expect(notify).toHaveBeenCalledWith({ type: 'saved' }))
    expect(events.slice(-2)).toMatchObject([
      { type: 'transcript', role: 'assistant', text: 'tail' },
      { type: 'drained' },
    ])
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
  } finally {
    peer.close()
    call.stop('user')
    mic.stop()
    tone.stop()
    await context.close()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
}, 16000)

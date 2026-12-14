import { userEvent } from '@vitest/browser/context'
import { expect, test, vi } from 'vitest'
import type { VoiceClientEvent, VoiceEvent } from '@shared/voice'
import { VoiceCall } from '../voice'

test('Gemini SDK streams microphone PCM, interrupts playback, routes tools and saves late speech', async () => {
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
  const frames: string[] = []
  const tools: unknown[] = []
  const events: VoiceClientEvent[] = []
  let socket!: GoogleEndpoint
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const emit = (event: VoiceEvent) => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
  const stop = new Promise<void>(resolve => {
    const original = window.fetch
    vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/voice/start')) {
        const body = JSON.parse(String(init?.body))
        expect(body).toMatchObject({ voice: 'Kore', provider: 'gemini', chatId: 42 })
        expect(body).not.toHaveProperty('sdp')
        return new Response(new ReadableStream<Uint8Array>({ start(controller) {
          stream = controller
          emit({ type: 'token', token: 'auth_tokens/short-lived' })
        } }))
      }
      if (path.endsWith('/events')) {
        const batch: VoiceClientEvent[] = JSON.parse(String(init?.body))
        events.push(...batch)
        if (batch.some(item => item.type === 'drained')) {
          emit({ type: 'saved' })
          stream.close()
          resolve()
        }
        return Response.json({ ok: true })
      }
      if (path.endsWith('/stop')) { emit({ type: 'drain' }); await stop; return Response.json({ ok: true }) }
      if (path.endsWith('/speaking')) return Response.json({ ok: true })
      return original(url, init)
    })
  })
  class GoogleEndpoint {
    onopen?: () => void
    onmessage?: (event: MessageEvent) => void
    onclose?: (event: CloseEvent) => void
    closed = false
    setup?: object
    ends = 0
    constructor(readonly url: string) {
      socket = this
      queueMicrotask(() => this.onopen?.())
    }
    receive(data: object) { this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) })) }
    send(raw: string) {
      const message = JSON.parse(raw)
      if (message.setup) {
        this.setup = message.setup
      }
      if (message.realtimeInput?.audio) frames.push(message.realtimeInput.audio.data)
      if (message.realtimeInput?.audioStreamEnd) this.ends++
      if (message.toolResponse) tools.push(...message.toolResponse.functionResponses)
    }
    close() { this.closed = true; this.onclose?.(new CloseEvent('close')) }
  }
  vi.stubGlobal('WebSocket', GoogleEndpoint)
  try {
    tone.start()
    void call.start(42, 'gemini', 'Kore')
    await wait(() => expect(socket?.setup).toBeDefined())
    expect(notify).not.toHaveBeenCalled()
    expect(frames).toHaveLength(0)
    socket.receive({ setupComplete: {} })
    await wait(() => expect(notify).toHaveBeenCalled())
    expect(notify.mock.calls[0]?.[0]).toEqual({ type: 'connected' })
    expect(socket.url).toContain('v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens/short-lived')
    expect(socket.setup).toMatchObject({ model: 'models/gemini-4-live' })
    await wait(() => expect(frames.some(data => atob(data).length === 640 && /[^\0]/.test(atob(data)))).toBe(true))
    call.mute(true)
    expect(mic.enabled).toBe(false)
    expect(socket.ends).toBe(1)
    const count = frames.length
    const pcm = new Int16Array(24000)
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i / 8) * 12000)
    const data = btoa(String.fromCharCode(...new Uint8Array(pcm.buffer)))
    for (let i = 0; i < 3; i++) socket.receive({ serverContent: { modelTurn: {
      parts: [{ inlineData: { data, mimeType: 'audio/pcm;rate=24000' } }],
    } } })
    await wait(() => expect(call.sampleAudio().output?.volume).toBeGreaterThan(0.1))
    socket.receive({ serverContent: { interrupted: true } })
    await vi.waitFor(() => expect(call.sampleAudio().output?.volume).toBe(0), { timeout: 700 })
    expect(frames.length).toBe(count)
    call.mute(false)
    await wait(() => expect(frames.length).toBeGreaterThan(count))
    const delegate = (id: string) => socket.receive({ toolCall: {
      functionCalls: [{ id, name: 'delegate_to_agent', args: { summary: 'inspect' } }],
    } })
    delegate('cancelled')
    socket.receive({ toolCallCancellation: { ids: ['cancelled'] } })
    delegate('one')
    delegate('one')
    socket.receive({ serverContent: { inputTranscription: { text: 'check', startOffset: '0.1s', finished: true } } })
    await wait(() => expect(events).toMatchObject([
      { type: 'transcript', role: 'user', text: 'check', startMs: 100 },
      { type: 'delegate', id: 'one', summary: 'inspect' },
    ]))
    emit({ type: 'update', update: { kind: 'receipt', text: 'started', delegationId: 'one', ongoing: true } })
    emit({ type: 'update', update: { kind: 'progress', text: 'working', delegationId: 'one' } })
    emit({ type: 'update', update: { kind: 'result', text: 'done', delegationId: 'one' } })
    await wait(() => expect(tools).toMatchObject([
      { id: 'one', response: { output: 'started' }, scheduling: 'SILENT', willContinue: true },
      { id: 'one', response: { output: 'working' }, scheduling: 'SILENT', willContinue: true },
      { id: 'one', response: { output: 'done' }, scheduling: 'WHEN_IDLE', willContinue: false },
    ]))
    socket.receive({ serverContent: { inputTranscription: { text: 'second', finished: true } } })
    delegate('two')
    await wait(() => expect(events).toContainEqual({ type: 'delegate', id: 'two', summary: 'inspect' }))
    socket.receive({ toolCallCancellation: { ids: ['two'] } })
    emit({ type: 'update', update: { kind: 'result', text: 'late', delegationId: 'two' } })
    await wait(() => expect(events).toContainEqual({ type: 'cancel', id: 'two' }))
    expect(tools).toHaveLength(3)
    call.stop('user')
    expect(mic.readyState).toBe('ended')
    expect(socket.ends).toBe(2)
    socket.receive({ serverContent: { outputTranscription: { text: 'tail' } } })
    await wait(() => expect(notify).toHaveBeenCalledWith({ type: 'saved' }))
    expect(events.slice(-2)).toMatchObject([{ type: 'transcript', text: 'tail' }, { type: 'drained' }])
    expect(socket.closed).toBe(true)
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
  } finally {
    call.stop('user')
    mic.stop()
    tone.stop()
    await context.close()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
}, 16000)

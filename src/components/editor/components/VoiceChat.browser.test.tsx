import { userEvent } from '@vitest/browser/context'
import { act, useReducer, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { PromptInputProvider } from '@/components/ai-elements/prompt-input-context'
import { VoiceSettingsTab } from '@/components/settings/VoiceSettingsTab'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { voiceSettingsQuery } from '@/lib/voice-queries'
import { openSettingsTab } from '@/lib/open-settings'
import { VoiceOrb } from './VoiceOrb'
import type { VoiceCall } from '@/lib/voice'
import { VoiceChat, VoiceSlot, type VoiceControls } from './VoiceChat'
import { Conversation, ConversationContent } from '@/components/ai-elements/conversation'
import { MessagesList } from './MessagesList'
import { updateTranscript, useVoiceMessages } from './voice-messages'
import type { VoiceConfig, VoiceTranscript } from '@shared/voice'
import type { UIMessage } from 'ai'

vi.mock('@/lib/open-settings', () => ({ openSettingsTab: vi.fn() }))

test.each([
  ['openai', 'existing'],
  ['qwen', 'delegate'],
  ['qwen', 'keyboard'],
  ['qwen', 'hangup'],
  ['qwen', 'cancel'],
])(
  'voice composer connects, mutes, and releases a loopback WebRTC call (%s, %s)',
  async (provider, scenario) => {
    const host = document.body.appendChild(document.createElement('div'))
    const bar = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const context = new AudioContext()
    const input = context.createMediaStreamDestination()
    const output = context.createMediaStreamDestination()
    const mic = input.stream
    const localTone = context.createOscillator()
    const remoteTone = context.createOscillator()
    localTone.connect(input)
    remoteTone.connect(output)
    remoteTone.frequency.value = 1000
    let player: HTMLMediaElement | undefined
    const play = HTMLMediaElement.prototype.play
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      player = this
      this.volume = 0
      return play.call(this)
    })
    const track = mic.getAudioTracks()[0]
    const peer = new RTCPeerConnection()
    // Chromium hides local host candidates behind mDNS without mic permissions.
    // Keep the test on this machine even when multicast DNS isn't available.
    const loopbackSdp = (sdp: string) => sdp.replace(/[a-f0-9-]+\.local\b/gi, '127.0.0.1')
    const originalFetch = window.fetch
    let channel: RTCDataChannel | undefined
    peer.ondatachannel = (event) => {
      channel = event.channel
    }
    const sync = vi.fn()
    const stop = vi.fn()
    const refresh = vi.fn()
    const createChat = vi.fn()
    let resolveBound!: () => void
    const bound = new Promise<void>((resolve) => {
      resolveBound = resolve
    })
    const onBound = vi.fn((_id: number) => resolveBound())
    let sending: Promise<number | undefined> | undefined
    const voiceRef: { current: VoiceCall | null } = { current: null }
    const client = new QueryClient()
    let history: UIMessage[] = []
    const entries: VoiceTranscript[] = []
    function Tab({ agent }: { agent: string }) {
      const [live, onTranscript] = useReducer(updateTranscript, new Map())
      const messages = useVoiceMessages(history, live, onTranscript)
      const [slot, setSlot] = useState<VoiceControls | null>(null)
      return (
        <>
          <VoiceSlot
            key={agent}
            showTrigger
            chatId={provider === 'qwen' ? targets[agent] : 42}
            setSlot={setSlot}
            refresh={refresh}
            host={bar}
            thinking={false}
          />
          {slot && <VoiceChat {...slot} voiceRef={voiceRef} onTranscript={onTranscript} />}
          {messages.length > 0 && (
            <Conversation>
              <ConversationContent>
                <MessagesList
                  messages={messages}
                  status="ready"
                  onPermissionDecide={async () => true}
                  onSendTo={() => undefined}
                  onSendToTab={() => undefined}
                  currentChatId="c"
                  availableModels={[]}
                />
              </ConversationContent>
            </Conversation>
          )}
        </>
      )
    }
    const targets = Object.fromEntries(
      ['codex', 'claude-code'].map((providerId) => [
        providerId,
        {
          getDraft: async () => ({ providerId, modelId: 'model-' + providerId, workspaceId: 8 }),
          onBound,
        },
      ]),
    )
    let stream: ReadableStreamDefaultController<Uint8Array>
    const send = (event: object) => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
    function caption(role: VoiceTranscript['role'], text: string) {
      const startMs = entries.length
      const entry: VoiceTranscript = { id: String(startMs), role, text, source: 'voice', startMs, endMs: startMs + 1 }
      entries.push(entry)
      send({ type: 'caption', callId: 'test', entry, role, text })
    }
    const rows = () => [...host.querySelectorAll('[data-message-item-role]')]
    const button = (label: string) => document.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')
    const waitFor = async (check: () => void) =>
      vi.waitFor(
        async () => {
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10))
          })
          check()
        },
        { timeout: 6000, interval: 1 },
      )
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue(mic)
    vi.stubGlobal('fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/voice/settings'))
        return Response.json({
          provider,
          configured: { openai: true, qwen: true },
          voices: { openai: 'alloy', qwen: 'yunshu' },
          workspace: 'ws',
        })
      if (path.endsWith('/voice/start')) {
        if (scenario === 'keyboard') sending = voiceRef.current!.beforeSend()
        const offer = JSON.parse(String(options?.body))
        if (provider === 'qwen') expect(offer).not.toHaveProperty('chatId')
        expect(offer).toMatchObject({
          ...(provider === 'qwen' ? { draft: true } : { chatId: 42 }),
          provider,
          voice: provider === 'qwen' ? 'yunshu' : 'alloy',
        })
        expect(offer).not.toHaveProperty('apiKey')
        await peer.setRemoteDescription({ type: 'offer', sdp: loopbackSdp(offer.sdp) })
        peer.addTrack(output.stream.getAudioTracks()[0], output.stream)
        await peer.setLocalDescription(await peer.createAnswer())
        if (peer.iceGatheringState !== 'complete')
          await new Promise<void>((resolve) => {
            peer.onicegatheringstatechange = () => {
              if (peer.iceGatheringState === 'complete') resolve()
            }
          })
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
          },
        })
        expect(createChat).not.toHaveBeenCalled()
        return new Response(body)
      }
      if (path.endsWith('/bind')) {
        createChat(JSON.parse(String(options?.body)))
        send({ type: 'chat.bound', chatId: 42 })
        return Response.json({ chatId: 42 })
      }
      if (path.endsWith('/events')) {
        sync(JSON.parse(String(options?.body)))
        return Response.json({ ok: true })
      }
      if (path.endsWith('/speaking')) return Response.json({ ok: true })
      if (path.includes('/voice/') && path.endsWith('/stop')) {
        stop(JSON.parse(String(options?.body)))
        if (scenario === 'hangup') {
          send({ type: 'chat.required' })
          await bound
          caption('assistant', '。')
        }
        send({ type: 'saved' })
        stream.close()
        return Response.json({ ok: true })
      }
      return originalFetch(url, options)
    })
    try {
      const render = (agent: string) =>
        act(async () =>
          root.render(
            <IntlProvider locale="en">
              <QueryClientProvider client={client}>
                <PromptInputProvider initialInput="keep draft">
                  <Tab agent={agent} />
                </PromptInputProvider>
              </QueryClientProvider>
            </IntlProvider>,
          ),
        )
      await render('codex')
      expect(createChat).not.toHaveBeenCalled()
      await act(async () => {
        // Chromium needs a trusted click to play the incoming WebRTC track.
        await userEvent.click(button('Start voice chat')!)
      })
      await waitFor(() => expect(stream).toBeDefined())
      const expectConnecting = () => {
        expect(bar.querySelector('[role="status"]')?.textContent).toBe('Connecting…')
        expect(bar.querySelector('canvas')).toBeNull()
        expect(button('Mute')?.disabled).toBe(true)
        expect(button('End voice chat')?.disabled).toBe(false)
      }
      expectConnecting()
      if (scenario === 'cancel') {
        await act(async () => button('End voice chat')!.click())
        await waitFor(() => expect(voiceRef.current).toBeNull())
        expect(bar.childElementCount).toBe(0)
        expect(button('Start voice chat')).not.toBeNull()
        expect(track.readyState).toBe('ended')
        expect(createChat).not.toHaveBeenCalled()
        return
      }
      send({ type: 'answer', sdp: loopbackSdp(peer.localDescription!.sdp) })
      await waitFor(() =>
        expect([peer.signalingState, peer.iceConnectionState, channel?.readyState]).toEqual([
          'stable',
          expect.stringMatching(/connected|completed/),
          'open',
        ]),
      )
      if (provider === 'openai') {
        // An open channel alone does not mean the model has started its session.
        expectConnecting()
        channel!.send(JSON.stringify({ type: 'session.started' }))
      }
      await waitFor(() =>
        expect([peer.iceGatheringState, peer.connectionState, channel?.readyState, button('Mute')?.disabled]).toEqual([
          'complete',
          'connected',
          'open',
          false,
        ]),
      )
      if (scenario === 'keyboard') {
        expect(await sending).toBe(42)
        expect(createChat).toHaveBeenCalledWith({ providerId: 'codex', modelId: 'model-codex', workspaceId: 8 })
      } else expect(createChat).not.toHaveBeenCalled()
      if (scenario === 'delegate') {
        const original = voiceRef.current
        await render('claude-code')
        expect(voiceRef.current).toBe(original)
        expect(stop).not.toHaveBeenCalled()
        expect(createChat).not.toHaveBeenCalled()
        send({ type: 'chat.required' })
        await voiceRef.current!.beforeSend()
        expect(createChat).toHaveBeenCalledTimes(1)
        expect(createChat).toHaveBeenCalledWith({
          providerId: 'claude-code',
          modelId: 'model-claude-code',
          workspaceId: 8,
        })
        expect(onBound).toHaveBeenCalledTimes(1)
        expect(onBound).toHaveBeenCalledWith(42)
      }
      if (scenario === 'hangup') {
        caption('user', '下午出去吗？')
        caption('assistant', '可以')
        await waitFor(() => expect(rows()[1]?.textContent).toContain('可以'))
        const reply = rows()[1]
        expect(rows()[0].querySelector('[data-testid="message-user"]')?.textContent).toContain('下午出去吗？')
        caption('assistant', '，出去走走')
        await waitFor(() => expect(reply.textContent).toContain('可以，出去走走'))
        expect(rows()[1]).toBe(reply)
        expect(rows()).toHaveLength(2)
      }
      expect(bar.querySelector('[role="status"]')).toBeNull()
      const orb = bar.querySelector('canvas')!
      const phase = (name: string) => waitFor(() => expect(orb.dataset.phase).toBe(name))
      await phase('listening')
      expect(bar.querySelector('button')).toBeNull()
      expect(host.querySelector('canvas')).toBeNull()
      expect(host.contains(button('End voice chat'))).toBe(true)
      await act(async () => button('Mute speaker')!.click())
      expect(player?.muted).toBe(true)
      expect(track.enabled).toBe(true)
      await act(async () => button('Unmute speaker')!.click())
      expect(player?.muted).toBe(false)
      localTone.start()
      await phase('hearing')
      await act(async () => button('Mute')!.click())
      expect(track.enabled).toBe(false)
      await phase('muted')
      if (provider === 'qwen') {
        channel!.send(
          JSON.stringify({
            type: 'session.output_transcript.delta',
            event_id: 'a1',
            delta: 'hello',
            start_ms: 1,
            end_ms: 2,
          }),
        )
        await waitFor(() =>
          expect(sync).toHaveBeenCalledWith([
            { type: 'transcript', eventId: 'a1', role: 'assistant', text: 'hello', startMs: 1, endMs: 2 },
          ]),
        )
      }
      remoteTone.start()
      await phase('speaking')
      await waitFor(() => expect(player?.paused).toBe(false))
      expect(player?.srcObject).toBeInstanceOf(MediaStream)
      remoteTone.stop()
      await phase('muted')
      await act(async () => button('Unmute')!.click())
      expect(track.enabled).toBe(true)
      await phase('hearing')
      localTone.stop()
      await phase('listening')
      const closing = voiceRef.current!
      await act(async () => button('End voice chat')!.click())
      if (scenario === 'hangup') {
        expect(await closing.beforeSend()).toBe(42)
        await waitFor(() => expect(rows()[1]?.textContent).toContain('可以，出去走走。'))
        const reply = rows()[1]
        const typed: UIMessage = { id: 'typed', role: 'user', parts: [{ type: 'text', text: 'ok' }] }
        history = [typed]
        await render('codex')
        expect(rows()[2].textContent).toContain('ok')
        history = [
          {
            id: 'voice-call-test',
            role: 'assistant',
            parts: [
              {
                type: 'data-voice-call',
                data: {
                  callId: 'test',
                  leftover: entries,
                  model: 'should-not-be-visible',
                },
              },
            ],
          },
          typed,
          { id: 'agent', role: 'assistant', parts: [{ type: 'text', text: 'Okay!' }] },
        ]
        await render('codex')
        expect(rows()[1]).toBe(reply)
        expect(rows().map((row) => row.getAttribute('data-message-item-role'))).toEqual([
          'user',
          'assistant',
          'user',
          'assistant',
        ])
        expect(rows()[2].textContent).toContain('ok')
        expect(host.textContent).not.toContain('should-not-be-visible')
        await act(async () => root.render(null))
        await render('codex')
        await waitFor(() => expect(rows()[1]?.textContent).toContain('可以，出去走走。'))
        expect(rows()).toHaveLength(4)
        expect(rows().map((row) => !!row.querySelector('button'))).toEqual([false, false, true, true])
        expect(onBound).toHaveBeenCalledWith(42)
      }
      if (provider === 'qwen') expect(createChat).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(refresh).toHaveBeenCalled())
      expect(track.readyState).toBe('ended')
      expect(stop).toHaveBeenCalledWith({ reason: 'user' })
      expect(bar.textContent).toBe('')
      expect(orb.isConnected).toBe(false)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      bar.remove()
      peer.close()
      track.stop()
      output.stream.getAudioTracks()[0].stop()
      await context.close()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  },
  20000,
)

test('opens voice settings without requesting the microphone when the saved provider is unconfigured', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient()
  const createChat = vi.fn()
  const mic = vi
    .spyOn(navigator.mediaDevices, 'getUserMedia')
    .mockRejectedValue(new Error('Unexpected microphone request'))
  vi.stubGlobal('fetch', async () => Response.json({ provider: 'qwen', configured: { qwen: false } }))
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <PromptInputProvider>
              <VoiceChat
                showTrigger
                chatId={{ getDraft: createChat, onBound: vi.fn() }}
                refresh={vi.fn()}
                host={null}
                thinking={false}
              />
            </PromptInputProvider>
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    await act(async () => host.querySelector('button')!.click())
    expect(openSettingsTab).toHaveBeenCalledWith('voice')
    expect(mic).not.toHaveBeenCalled()
    expect(createChat).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

test('falls back without WebGL and respects reduced motion while the agent works', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const call = { current: null }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
  try {
    await act(async () => root.render(<VoiceOrb call={call} mode="listening" />))
    const canvas = host.querySelector('canvas')!
    await vi.waitFor(() => expect(canvas.dataset.phase).toBe('listening'))
    expect(canvas.style.background).toContain('radial-gradient')
    expect(canvas.style.transform).not.toContain('rotate')
    await act(async () => root.render(<VoiceOrb call={call} mode="thinking" />))
    await vi.waitFor(() => expect(canvas.dataset.phase).toBe('thinking'))
    expect(canvas.style.filter).toContain('brightness(1.08)')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  }
})

test('voice settings select the media transport and default voice with the provider', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(voiceSettingsQuery.queryKey, {
    enabled: true,
    provider: 'openai',
    workspace: '',
    configured: { openai: true, qwen: true, gemini: false },
    voices: { openai: 'marin', qwen: 'zhixia', gemini: 'Kore' },
  })
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <VoiceSettingsTab />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    expect(host.textContent).toContain('gpt-live-1.1 · WebRTC')
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(1)
    expect(host.textContent).toContain('OpenAI API credits')
    expect(host.querySelector('#voice-workspace')).toBeNull()
    const key = host.querySelector<HTMLInputElement>('#voice-key-openai')!
    await act(async () => userEvent.fill(key, 'draft-key'))
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-controls="voice-key-openai"]')!.click())
    expect(key.type).toBe('text')
    for (const [model, voice, transport, provider] of [
      ['Gemini Live 1', 'Kore', 'WebRTC', 'gemini'],
      ['Qwen Live', 'zhixia', 'WebRTC', 'qwen'],
      ['GPT-Live 1.1', 'marin', 'WebRTC', 'openai'],
    ]) {
      await act(async () => userEvent.click(host.querySelector('[aria-label="Voice model"]')!))
      const option = [...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === model)
      expect(option).toBeDefined()
      await act(async () => userEvent.click(option!))
      expect(host.querySelector('[aria-label="Voice"]')?.textContent).toBe(voice)
      expect(host.textContent).toContain('· ' + transport)
      const input = host.querySelector<HTMLInputElement>('input[type="password"]')!
      expect(input.id).toBe('voice-key-' + provider)
      expect(input.value).toBe(provider === 'openai' ? 'draft-key' : '')
      expect(!!host.querySelector('#voice-workspace')).toBe(provider === 'qwen')
      expect(!!host.querySelector('[aria-label="Qwen region"]')).toBe(provider === 'qwen')
      expect(host.textContent?.includes('OpenAI API credits')).toBe(provider === 'openai')
      expect(host.textContent?.includes('Google AI Studio')).toBe(provider === 'gemini')
      expect(host.textContent?.includes('muted or idle')).toBe(provider === 'qwen')
    }
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
  }
})

test('the voice switch saves on its own and leaves unsaved edits as drafts', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const stored = {
    enabled: false,
    provider: 'openai',
    workspace: '',
    configured: { openai: true, qwen: false, gemini: false },
    voices: { openai: 'marin', qwen: 'zhixia', gemini: 'Kore' },
  }
  client.setQueryData(voiceSettingsQuery.queryKey, stored as VoiceConfig)
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      const { keys: _keys, ...saved } = body
      return Response.json({ ...saved, configured: stored.configured })
    }),
  )
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <VoiceSettingsTab />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const toggle = host.querySelector<HTMLButtonElement>('#voice-enabled')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => userEvent.click(host.querySelector('[aria-label="Voice model"]')!))
    await act(async () =>
      userEvent.click(
        [...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === 'Qwen Live')!,
      ),
    )
    await act(async () => toggle.click())
    expect(bodies[0]).toMatchObject({ enabled: true, provider: 'openai', keys: {} })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(client.getQueryData(voiceSettingsQuery.queryKey)?.enabled).toBe(true)
    await act(async () => [...host.querySelectorAll('button')].find((item) => item.textContent === 'Save')!.click())
    expect(bodies[1]).toMatchObject({ enabled: true, provider: 'qwen' })
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.unstubAllGlobals()
  }
})

test('voice settings reveal a saved key only on demand and mask it again after saving', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const config: VoiceConfig = {
    enabled: true,
    provider: 'qwen',
    workspace: '',
    configured: { openai: false, qwen: true, gemini: false },
    voices: { openai: 'marin', qwen: 'zhixia', gemini: 'Kore' },
  }
  client.setQueryData(voiceSettingsQuery.queryKey, config)
  const fetchKey = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith('/settings/reveal')) {
      expect(JSON.parse(String(init?.body))).toEqual({ provider: 'qwen' })
      return Response.json({ apiKey: 'saved-key' })
    }
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body)).keys).toEqual({})
    return Response.json(config)
  })
  vi.stubGlobal('fetch', fetchKey)
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <VoiceSettingsTab />
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const input = host.querySelector<HTMLInputElement>('#voice-key-qwen')!
    const toggle = () =>
      act(async () => {
        host.querySelector<HTMLButtonElement>('[aria-controls="voice-key-qwen"]')!.click()
        // Save stays off until the key has arrived.
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    expect(input.value).toBe('')
    expect(fetchKey).not.toHaveBeenCalled()
    await toggle()
    expect(input.type).toBe('text')
    expect(input.value).toBe('saved-key')
    await toggle()
    expect(input.type).toBe('password')
    expect(input.value).toBe('')
    await toggle()
    await act(async () => [...host.querySelectorAll('button')].find((item) => item.textContent === 'Save')!.click())
    expect(fetchKey).toHaveBeenCalledTimes(3)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(input.type).toBe('password')
    expect(input.value).toBe('')
    expect(client.getQueryData(voiceSettingsQuery.queryKey)).toEqual(config)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.unstubAllGlobals()
  }
})

test('remote voice settings read and write only the selected machine and keep saved keys hidden', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const local: VoiceConfig = {
    enabled: false,
    provider: 'openai',
    workspace: '',
    configured: { openai: true, qwen: true, gemini: false },
    voices: { openai: 'marin', qwen: 'zhixia', gemini: 'Kore' },
  }
  client.setQueryData(voiceSettingsQuery.queryKey, local)
  const dirty = vi.fn()
  const requests: string[] = []
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push((init?.method ?? 'GET') + ' ' + new URL(String(url)).pathname)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (body) writes.push(body)
    return Response.json({ ...local, provider: 'qwen', enabled: body?.enabled ?? false })
  })
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <QueryClientProvider client={client}>
            <ChatApiProvider nodeId="office">
              <VoiceSettingsTab onDirtyChange={dirty} />
            </ChatApiProvider>
          </QueryClientProvider>
        </IntlProvider>,
      ),
    )
    const waitFor = (check: () => void) =>
      vi.waitFor(async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10))
        })
        check()
      })
    await waitFor(() => expect(host.querySelector('#voice-key-qwen')).toBeTruthy())
    expect(host.querySelector('[aria-controls="voice-key-qwen"]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('#voice-enabled')!.click())
    await waitFor(() => expect(host.querySelector('#voice-enabled')?.getAttribute('aria-checked')).toBe('true'))
    await act(async () => userEvent.fill(host.querySelector<HTMLInputElement>('#voice-key-qwen')!, 'new-key'))
    expect(dirty).toHaveBeenLastCalledWith(true)
    await act(async () => [...host.querySelectorAll('button')].find((item) => item.textContent === 'Save')!.click())
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
    expect(requests).toEqual(['GET', 'PUT', 'PUT'].map((method) => method + ' /api/remote/office/voice/settings'))
    expect(writes).toMatchObject([
      { enabled: true, keys: {} },
      { enabled: true, keys: { qwen: 'new-key' } },
    ])
    expect(host.querySelector('[aria-controls="voice-key-qwen"]')).toBeNull()
    expect(client.getQueryData(voiceSettingsQuery.queryKey)).toEqual(local)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.unstubAllGlobals()
  }
})

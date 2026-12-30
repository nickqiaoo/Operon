import { REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'
import { EventEmitter, once } from 'node:events'
import OpenAI from 'openai'
import { notifyTypedInput } from './background.js'
import { deliverChatMessage } from '../ai/chat-delivery.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatStorageAdapter, StorageAdapter, ProjectStorageAdapter } from '../../storage/interface.js'
import { voiceRoutes } from '../../routes/voice.js'
import { initProviderConfigService } from '../provider-config.js'
import { persistInjectedUserMessage } from '../ai/persistence.js'

vi.mock('../ai/chat-delivery.js', () => ({ deliverChatMessage: vi.fn() }))
vi.mock('../ai/state.js', () => ({ getChatStorage: () => ({ getChatMessages: () => ({ messages: [] }) }) }))
vi.mock('../ai/persistence.js', () => ({ persistInjectedUserMessage: vi.fn(() => ({ success: true })) }))
vi.mock('ws', () => ({
  get default() {
    return Socket
  },
}))

const sockets: Socket[] = []
class Socket extends EventEmitter {
  static OPEN = 1
  readyState = 1
  constructor(
    readonly url: string,
    readonly options: { headers: { Authorization: string } },
  ) {
    super()
    sockets.push(this)
    queueMicrotask(() => {
      this.emit('open')
      this.receive({ type: 'session.created' })
    })
  }
  receive(event: object) {
    this.emit('message', JSON.stringify(event))
  }
  send = vi.fn((json: string) => {
    const event = JSON.parse(json)
    if (event.type === 'session.update')
      this.receive({ type: 'session.updated', session: { transport: { sdp: 'answer' } } })
    if (event.type === 'session.close') this.receive({ type: 'session.closed', usage: { seconds: 9 } })
  })
  terminate() {
    this.emit('close')
  }
}

const kv = new Map<string, unknown>()
const createChat = vi.fn(() => 42)
const storage = {
  createChat,
  getWorkspace: (id: number) => (id === 8 ? { id } : undefined),
  get: (key: string) => kv.get(key),
  set: (key: string, value: unknown) => kv.set(key, value),
  getChatMeta: (chatId: number) => ({ tp: chatId === 7 ? 'chat' : 'subagent' }),
} as unknown as StorageAdapter & ChatStorageAdapter & Pick<ProjectStorageAdapter, 'getWorkspace'>
const app = voiceRoutes(storage)
const id = '5c06d03e-1b71-4639-8ac7-4ed478dbcb3d'
const offer = { id, chatId: 7, voice: 'marin', provider: 'openai', sdp: 'offer' }
function post(path: string, body: object, method = 'POST') {
  return app.request(path, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  sockets.length = 0
  kv.clear()
  vi.clearAllMocks()
  initProviderConfigService(storage)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ session: { id: 'live_1' }, transport: { sdp: 'answer' } })),
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('rejects missing credentials, non-chat targets and a workspace that could redirect credentials', async () => {
  expect((await post('/start', offer)).status).toBe(400)
  expect((await post('/start', { ...offer, chatId: 9 })).status).toBe(400)
  expect(
    (
      await post(
        '/settings',
        {
          provider: 'qwen',
          workspace: 'evil.example/',
          keys: { qwen: 'secret' },
          voices: { openai: 'marin', qwen: 'zhixia' },
        },
        'PUT',
      )
    ).status,
  ).toBe(400)
  expect(sockets).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  ['', 'ap-southeast-1', 'ap-southeast-1.maas.qwencloudapi.com'],
  ['', 'cn-beijing', 'cn-beijing.maas.qwencloudapi.com'],
  ['ws-1', 'ap-southeast-1', 'ws-1.ap-southeast-1.maas.aliyuncs.com'],
])('connects workspace "%s" in %s to its official Live host', async (workspace, qwenRegion, host) => {
  const config = { provider: 'qwen', voices: { openai: 'marin', qwen: 'zhixia' }, workspace, qwenRegion }
  expect((await post('/settings', { ...config, keys: { qwen: 'sk-sp-test' } }, 'PUT')).status).toBe(400)
  const saved = await post('/settings', { ...config, keys: { qwen: 'test-secret' } }, 'PUT')
  expect(await saved.json()).toMatchObject({ configured: { qwen: true }, qwenRegion })
  const response = await post('/start', { ...offer, provider: 'qwen', voice: 'zhixia' })
  const reader = response.body!.getReader()
  await reader.read()
  expect(sockets[0].url).toBe('wss://' + host + '/api-ws/v1/live?model=qwen-audio-3.1-live')
  await post('/' + id + '/stop', { reason: 'user' })
  await reader.read()
  expect((await reader.read()).done).toBe(true)
})

it('keeps the voice button off until the user turns it on, even with a key saved', async () => {
  expect(await (await app.request('/settings')).json()).toMatchObject({ enabled: false })
  // Settings saved before the switch existed have no flag and stay off.
  const settings = { provider: 'qwen', workspace: '', voices: { openai: 'marin', qwen: 'zhixia' } }
  kv.set('voice:settings', settings)
  expect(await (await post('/settings', { ...settings, keys: { qwen: 'secret' } }, 'PUT')).json()).toMatchObject({
    enabled: false,
    configured: { qwen: true },
  })
  expect(await (await post('/settings', { ...settings, enabled: true, keys: {} }, 'PUT')).json()).toMatchObject({
    enabled: true,
    configured: { qwen: true },
  })
  expect(await (await app.request('/settings')).json()).toMatchObject({ enabled: true })
})

it('reveals only the requested voice key to local settings without caching', async () => {
  await post(
    '/settings',
    {
      provider: 'qwen',
      workspace: '',
      voices: { openai: 'marin', qwen: 'zhixia' },
      keys: { qwen: 'saved-qwen', openai: 'saved-openai' },
    },
    'PUT',
  )
  const response = await post('/settings/reveal', { provider: 'qwen' })
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ apiKey: 'saved-qwen' })
  expect((await post('/settings/reveal', { provider: 'custom' })).status).toBe(400)
  const remote = await app.request('/settings/reveal', {
    method: 'POST',
    headers: { [REMOTE_TUNNEL_HEADER]: '1' },
    body: JSON.stringify({ provider: 'qwen' }),
  })
  expect(remote.status).toBe(403)
})

it('keeps Qwen credentials server-side and flushes the final caption before ending the control stream', async () => {
  const provider = 'qwen'
  const voices = { openai: 'marin', qwen: 'zhixia' }
  const result = await post(
    '/settings',
    { provider, voices, workspace: 'ws-1', keys: { [provider]: 'test-secret' } },
    'PUT',
  )
  expect(result.status).toBe(200)
  expect(await result.text()).not.toContain('test-secret')
  expect(await (await app.request('/settings')).text()).not.toContain('test-secret')
  const body = { ...offer, provider, voice: voices[provider] }
  const response = await post('/start', body)
  const reader = response.body!.getReader()
  const line = async () => new TextDecoder().decode((await reader.read()).value).trim()
  expect(JSON.parse(await line())).toMatchObject({ type: 'answer', sdp: expect.stringContaining('answer') })
  expect((await post('/start', body)).status).toBe(409)
  const socket = sockets[0]
  expect(socket.options.headers.Authorization).toBe('Bearer test-secret')
  expect(fetch).not.toHaveBeenCalled()
  expect(socket.url).toBe('wss://ws-1.cn-beijing.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live')
  expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({
    type: 'session.update',
    session: {
      voice: 'zhixia',
      turn_detection: { type: 'duplex' },
      transport: { type: 'rtc', sdp: 'offer' },
    },
  })
  notifyTypedInput(7, { id: 'text', role: 'user', parts: [{ type: 'text', text: 'hello' }] })
  expect(socket.send).toHaveBeenCalledTimes(1)
  socket.receive({ type: 'session.delegation.created', delegation_id: 'a' })
  await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(2))
  expect(JSON.parse(socket.send.mock.calls[1][0])).toMatchObject({
    type: 'session.instruction.append',
    delegation_id: 'a',
  })
  socket.receive({ type: 'session.input_transcript.delta', delta: 'tail', event_id: 'u' })
  expect(JSON.parse(await line())).toMatchObject({ type: 'caption', role: 'user', text: 'tail' })
  const rtc = '/' + id + '/events'
  expect((await post(rtc, [{ type: 'delegate', id: 'fake', summary: 'ignore' }])).status).toBe(400)
  expect(
    (
      await post(rtc, [
        { type: 'transcript', eventId: 'u', role: 'user', text: 'tail', startMs: 1, endMs: 2 },
        { type: 'transcript', eventId: 'a1', role: 'assistant', text: 'hello', startMs: 3, endMs: 4 },
      ])
    ).status,
  ).toBe(200)
  expect(JSON.parse(await line())).toMatchObject({ type: 'caption', role: 'assistant', text: 'hello' })
  socket.receive({ type: 'session.output_transcript.delta', event_id: 'a1', delta: 'hello' })
  expect((await post('/' + id + '/stop', { reason: 'user' })).status).toBe(200)
  expect(JSON.parse(await line())).toEqual({ type: 'saved' })
  expect((await reader.read()).done).toBe(true)
  expect(persistInjectedUserMessage).toHaveBeenCalledWith(
    7,
    expect.objectContaining({
      parts: [{ type: 'data-voice-call', data: expect.objectContaining({ usage: { seconds: 9 }, endReason: 'user' }) }],
    }),
  )
})

const openaiSettings = {
  provider: 'openai',
  workspace: '',
  voices: { openai: 'marin', qwen: 'zhixia' },
  keys: { openai: 'test-secret' },
}

it('runs the OpenAI SDK against a local sideband, including delegation, replies and late transcripts', async () => {
  const { WebSocketServer } = await vi.importActual<typeof import('ws')>('ws')
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  try {
    const address = server.address()
    if (typeof address !== 'object' || !address) throw Error('Missing loopback address')
    const buildURL = OpenAI.prototype.buildURL
    let attachURL = ''
    vi.spyOn(OpenAI.prototype, 'buildURL').mockImplementation(function (this: OpenAI, ...args) {
      const url = buildURL.apply(this, args)
      if (args[0] === '/live/sessions') return url // fetch is stubbed
      attachURL = url
      return 'http://127.0.0.1:' + address.port + new URL(url).pathname
    })
    vi.stubEnv('OPENAI_BASE_URL', 'https://proxy.invalid/v1')
    const messages: unknown[] = []
    const connected = once(server, 'connection')
    const saved = await post('/settings', openaiSettings, 'PUT')
    expect(await saved.text()).not.toContain('test-secret')
    const response = await post('/start', offer)
    const reader = response.body!.getReader()
    const line = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value))
    expect(await line()).toEqual({ type: 'answer', sdp: 'answer' })
    const [socket, request] = (await connected) as [import('ws').WebSocket, import('node:http').IncomingMessage]
    expect(request.headers.authorization).toBe('Bearer test-secret')
    expect(attachURL).toBe('https://api.openai.com/v1/live/sessions/live_1/attach')
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(String(url)).toBe('https://api.openai.com/v1/live/sessions')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      transport: { type: 'webrtc', sdp: 'offer' },
      session: {
        model: 'gpt-live-1.1',
        input: [{ role: 'developer' }],
        delegation: { type: 'client' },
        audio: { output: { voice: 'marin' } },
      },
    })
    const send = (event: object) => socket.send(JSON.stringify(event))
    socket.on('message', (raw) => {
      const event = JSON.parse(raw.toString())
      messages.push(event)
      if (event.type === 'session.close') {
        send({ type: 'session.output_transcript.delta', delta: 'tail', event_id: 'out', start_ms: 10, end_ms: 20 })
        send({ type: 'session.closed', usage: { seconds: 9 } })
      }
    })
    notifyTypedInput(7, { id: 'text', role: 'user', parts: [{ type: 'text', text: 'hello' }] })
    vi.mocked(deliverChatMessage).mockResolvedValueOnce({ delivery: 'started', requestId: 'turn' })
    send({ type: 'session.input_transcript.delta', delta: 'check it', event_id: 'in', start_ms: 1, end_ms: 4 })
    send({ type: 'session.delegation.created', delegation: { id: 'd', target: 'client' }, offset_ms: 5 })
    expect(await line()).toMatchObject({ type: 'caption', role: 'user', text: 'check it' })
    expect(await line()).toMatchObject({ type: 'delivery', status: 'started' })
    await vi.waitFor(
      () =>
        expect(messages).toMatchObject([
          { type: 'session.thinking.append', delegation_id: null, content: expect.stringContaining('hello') },
          { type: 'session.commentary.append', delegation_id: 'd', content: 'Agent task started.' },
        ]),
      { timeout: 3000 },
    )
    await post('/' + id + '/stop', { reason: 'user' })
    expect(await line()).toMatchObject({ type: 'caption', role: 'assistant', text: 'tail' })
    expect(await line()).toEqual({ type: 'saved' })
    expect((await reader.read()).done).toBe(true)
    expect(persistInjectedUserMessage).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        parts: [
          {
            type: 'data-voice-call',
            data: expect.objectContaining({
              usage: { seconds: 9 },
              leftover: [expect.objectContaining({ text: 'tail' })],
            }),
          },
        ],
      }),
    )
  } finally {
    for (const socket of server.clients) socket.terminate()
    server.close()
  }
})

it('does not forward SDK error bodies or retry session creation', async () => {
  await post('/settings', openaiSettings, 'PUT')
  vi.mocked(fetch).mockResolvedValue(Response.json({ error: { message: 'test-secret' } }, { status: 503 }))
  const result = await (await post('/start', offer)).text()
  expect(result).toContain('HTTP 503')
  expect(result).not.toContain('test-secret')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('mints a constrained Gemini token, requires user speech, and drains the client transcript before saving', async () => {
  const old = { provider: 'qwen', workspace: '', voices: { qwen: 'zhixia', openai: 'marin' } }
  kv.set('voice:settings', old)
  expect(await (await app.request('/settings')).json()).toMatchObject({ voices: { ...old.voices, gemini: 'Kore' } })
  const settings = { ...old, provider: 'gemini', keys: { gemini: 'gemini-secret' } }
  const saved = await post('/settings', settings, 'PUT')
  expect(await saved.text()).not.toContain('gemini-secret')
  const start = { id, chatId: 7, provider: 'gemini', voice: 'Kore' }
  expect((await post('/start', { ...start, sdp: 'not-expected' })).status).toBe(400)
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ id: 'live_123' }))
    .mockResolvedValueOnce(Response.json({ auth_token: 'auth_tokens/ephemeral' }))
  const response = await post('/start', start)
  const reader = response.body!.getReader()
  const line = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value))
  expect(await line()).toEqual({ type: 'token', interactionId: 'live_123', token: 'auth_tokens/ephemeral' })
  const requests = vi.mocked(fetch).mock.calls.map(([url, init]) => new Request(url, init))
  const base = 'https://generativelanguage.googleapis.com/v1beta/interactions'
  expect(requests.map((request) => request.url)).toEqual([base, base + '/live_123/auth_tokens'])
  for (const request of requests) expect(request.headers.get('x-goog-api-key')).toBe('gemini-secret')
  expect(await requests[0].json()).toMatchObject({
    model: 'gemini-live-1',
    store: false,
    generation_config: { thinking_level: 'low', speech_config: [{ voice: 'Kore' }] },
    tools: [{ type: 'function', name: 'delegate_to_agent' }],
    system_instruction: expect.stringContaining('Existing chat'),
  })
  expect(await requests[1].json()).toMatchObject({ expire_time: expect.any(String) })
  const events = (batch: object[]) => post('/' + id + '/events', batch)
  expect((await events([{ type: 'session.closed' }])).status).toBe(400)
  await events([{ type: 'delegate', id: 'empty', summary: 'invented' }])
  expect(await line()).toMatchObject({ type: 'update', update: { kind: 'question', delegationId: 'empty' } })
  expect(deliverChatMessage).not.toHaveBeenCalled()
  vi.mocked(deliverChatMessage).mockResolvedValueOnce({ delivery: 'started', requestId: 'turn' })
  const speech = { type: 'transcript', role: 'user', startMs: 1, endMs: 2, text: 'check it' }
  const task = { type: 'delegate', id: 'work', summary: 'check' }
  await events([speech, { ...task, id: 'skip' }, { type: 'cancel', id: 'skip' }, task, task])
  expect(await line()).toMatchObject({ type: 'caption', text: 'check it' })
  expect(await line()).toMatchObject({ type: 'delivery', status: 'started' })
  expect(await line()).toMatchObject({
    type: 'update',
    update: { kind: 'receipt', delegationId: 'work', ongoing: true },
  })
  expect(deliverChatMessage).toHaveBeenCalledTimes(1)
  const stopping = post('/' + id + '/stop', { reason: 'user' })
  expect(await line()).toEqual({ type: 'drain' })
  await events([
    { ...speech, text: 'last sentence', startMs: 3, endMs: 4 },
    { ...task, id: 'late' },
    { type: 'usage', totalTokenCount: 13 },
    { type: 'drained' },
  ])
  await stopping
  expect(await line()).toMatchObject({ type: 'caption', text: expect.stringContaining('last sentence') })
  expect(await line()).toEqual({ type: 'saved' })
  expect((await reader.read()).done).toBe(true)
  expect(deliverChatMessage).toHaveBeenCalledTimes(1)
  expect(persistInjectedUserMessage).toHaveBeenCalledWith(
    7,
    expect.objectContaining({
      parts: [
        {
          type: 'data-voice-call',
          data: expect.objectContaining({
            model: 'gemini-live-1',
            usage: { totalTokenCount: 13 },
            leftover: [expect.objectContaining({ text: 'last sentence' })],
          }),
        },
      ],
    }),
  )
  expect(JSON.stringify(vi.mocked(persistInjectedUserMessage).mock.calls)).not.toContain('auth_tokens/')
  expect((await events([speech])).status).toBe(404)
})

it('redacts Gemini credential errors and never uses a proxy key for a Google connection', async () => {
  const start = { id, chatId: 7, provider: 'gemini', voice: 'Kore' }
  kv.set('ai:provider_configs', { google: { baseUrl: 'https://proxy.invalid', apiKey: 'proxy-secret' } })
  expect((await post('/start', start)).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
  kv.set('ai:provider_configs', { google: { apiKey: 'google-secret' } })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { message: 'google-secret' } }, { status: 403 }))
  const result = await (await post('/start', start)).text()
  expect(result).toContain('Could not start Gemini Live')
  expect(result).not.toContain('google-secret')
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ id: 'live_123' }))
    .mockResolvedValueOnce(Response.json({ error: { message: 'google-secret' } }, { status: 503 }))
  const tokenFailure = await (await post('/start', { ...start, id: crypto.randomUUID() })).text()
  expect(tokenFailure).toContain('Could not start Gemini Live')
  expect(tokenFailure).not.toContain('google-secret')
  expect(fetch).toHaveBeenCalledTimes(3)
})

async function startDraft() {
  await post(
    '/settings',
    { provider: 'qwen', workspace: '', voices: { openai: 'marin', qwen: 'zhixia' }, keys: { qwen: 'test-key' } },
    'PUT',
  )
  const response = await post('/start', { id, draft: true, provider: 'qwen', voice: 'zhixia', sdp: 'offer' })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const next = async () => JSON.parse((await reader.read()).value!)
  expect(await next()).toMatchObject({ type: 'answer' })
  expect(createChat).not.toHaveBeenCalled()
  return next
}

it('leaves no chat or record for a silent draft, including a greeting from the provider', async () => {
  const next = await startDraft()
  sockets[0].receive({ type: 'session.output_transcript.delta', delta: 'Hi' })
  expect(await next()).toMatchObject({ type: 'caption', role: 'assistant' })
  expect(await (await post('/' + id + '/stop', { reason: 'user' })).json()).toEqual({ ok: true })
  expect(createChat).not.toHaveBeenCalled()
  expect(persistInjectedUserMessage).not.toHaveBeenCalled()
})

it.each([true, false])('binds the selected execution agent once during hangup (delegate=%s)', async (delegate) => {
  const next = await startDraft()
  vi.mocked(deliverChatMessage).mockResolvedValue({ delivery: 'started', requestId: 'turn' })
  sockets[0].receive({ type: 'session.input_transcript.delta', delta: 'Try this', event_id: 'u' })
  expect(await next()).toMatchObject({ type: 'caption', role: 'user' })
  expect(createChat).not.toHaveBeenCalled()
  if (delegate) sockets[0].receive({ type: 'session.delegation.created', delegation_id: 'd1' })
  const stopping = post('/' + id + '/stop', { reason: 'user' })
  expect(await next()).toEqual({ type: 'chat.required' })
  const draft = {
    workspaceId: 8,
    providerId: 'codex',
    modelId: 'selected',
    modeId: 'plan',
    thinkingLevel: 'high',
    serviceTier: 'fast',
  }
  const results = await Promise.all([
    post('/' + id + '/bind', draft),
    post('/' + id + '/bind', { providerId: 'other' }),
  ])
  for (const result of results) expect(await result.json()).toEqual({ chatId: 42 })
  expect(await next()).toEqual({ type: 'chat.bound', chatId: 42 })
  expect(createChat).toHaveBeenCalledTimes(1)
  expect(createChat).toHaveBeenCalledWith(
    expect.objectContaining({
      tp: 'chat',
      workspaceId: 8,
      providerId: 'codex',
      model: 'selected',
      thinkingLevel: 'high',
      metadata: { modeId: 'plan', chatRuntimeOptions: { serviceTier: 'fast' } },
    }),
  )
  if (delegate) expect(await next()).toMatchObject({ type: 'delivery', status: 'started' })
  expect(await next()).toEqual({ type: 'saved' })
  expect(await (await stopping).json()).toEqual({ ok: true, chatId: 42 })
  expect(deliverChatMessage).toHaveBeenCalledTimes(delegate ? 1 : 0)
  expect(persistInjectedUserMessage).toHaveBeenCalledWith(
    42,
    expect.objectContaining({
      parts: [
        {
          type: 'data-voice-call',
          data: expect.objectContaining({
            leftover: delegate ? [] : [expect.objectContaining({ text: 'Try this' })],
          }),
        },
      ],
    }),
  )
})

it('does not fall back to the original workspace if worktree binding fails', async () => {
  const next = await startDraft()
  sockets[0].receive({ type: 'session.input_transcript.delta', delta: 'Hello' })
  await next()
  const stopping = post('/' + id + '/stop', { reason: 'user' })
  expect(await next()).toEqual({ type: 'chat.required' })
  expect((await post('/' + id + '/bind', { workspaceId: 999, providerId: 'codex' })).status).toBe(409)
  expect(await next()).toMatchObject({ type: 'error' })
  await stopping
  expect(createChat).not.toHaveBeenCalled()
  expect(deliverChatMessage).not.toHaveBeenCalled()
})

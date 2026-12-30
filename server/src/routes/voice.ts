import { REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'
import { Hono } from 'hono'
import { stream } from 'hono/streaming'
import { z } from 'zod'
import { voiceProviders, type VoiceConfig, type VoiceProvider, type VoiceSettings } from '@shared/voice'
import type { StorageAdapter, ChatStorageAdapter, ProjectStorageAdapter } from '../storage/interface.js'
import { getProviderConfig, setProviderConfig } from '../services/provider-config.js'
import { VoiceSession } from '../services/voice/session.js'

const providers = ['openai', 'qwen', 'gemini'] as const
const settingsSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.enum(providers),
  qwenRegion: z.enum(['ap-southeast-1', 'cn-beijing']).optional(),
  workspace: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{0,100}$/i),
  voices: z.object({
    openai: z.enum(voiceProviders.openai.voices),
    qwen: z.enum(voiceProviders.qwen.voices),
    gemini: z.enum(voiceProviders.gemini.voices).default('Kore'),
  }),
})
const setup = settingsSchema.extend({
  keys: z.object({
    openai: z.string().trim().optional(),
    qwen: z.string().trim().optional(),
    gemini: z.string().trim().optional(),
  }),
})
const draftSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().optional(),
  modeId: z.string().optional(),
  workspaceId: z.number().int().positive().optional(),
  thinkingLevel: z.string().optional(),
  serviceTier: z.string().optional(),
})
const offer = z
  .object({
    id: z.string().uuid(),
    chatId: z.number().int().positive().optional(),
    draft: z.literal(true).optional(),
    sdp: z.string().min(1).max(131072).optional(),
    provider: z.enum(providers),
    voice: z.string(),
  })
  .refine((value) => (value.chatId !== undefined) !== !!value.draft)
  .refine((value) => (value.provider !== 'gemini') === !!value.sdp)

const eventId = z.string().min(1).max(256)
const ms = z.number().int().nonnegative().max(86400000)
const events = z
  .array(
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('transcript'),
        eventId: eventId.optional(),
        role: z.enum(['user', 'assistant']),
        text: z.string().max(8192),
        startMs: ms,
        endMs: ms,
      }),
      z.object({ type: z.literal('delegate'), id: eventId, summary: z.string().max(2000) }),
      z.object({ type: z.literal('cancel'), id: eventId }),
      z.object({ type: z.literal('usage'), totalTokenCount: z.number().int().nonnegative() }),
      z.object({ type: z.literal('drained') }),
    ]),
  )
  .min(1)
  .max(64)

// Separate entries in ai:provider_configs keep voice-only credentials out of the chat provider catalog.
function credential(provider: VoiceProvider, workspace: string) {
  const config = getProviderConfig('voice-' + provider)
  if (config.apiKey) return config.apiKey
  if (provider === 'gemini') {
    const google = getProviderConfig('google')
    if (!google.baseUrl || /^https:\/\/generativelanguage\.googleapis\.com(\/v1(beta)?)?\/?$/.test(google.baseUrl))
      return google.apiKey
    return
  }
  if (provider === 'qwen' && !workspace) return
  const shared = getProviderConfig(provider === 'openai' ? 'openai' : 'dashscope')
  if (!shared.baseUrl || (provider === 'openai' && /^https:\/\/api\.openai\.com(\/v1)?\/?$/.test(shared.baseUrl)))
    return shared.apiKey
}

export function voiceRoutes(
  storage: StorageAdapter & ChatStorageAdapter & Pick<ProjectStorageAdapter, 'getWorkspace'>,
) {
  const app = new Hono()
  const calls = new Map<string, VoiceSession>()
  function settings(): VoiceConfig {
    const config = settingsSchema.parse(
      storage.get<VoiceSettings>('voice:settings') ?? {
        enabled: false,
        provider: 'openai',
        workspace: '',
        voices: { openai: 'marin', qwen: 'zhixia' },
      },
    )
    return {
      ...config,
      configured: {
        gemini: !!credential('gemini', ''),
        openai: !!credential('openai', config.workspace),
        qwen: !!credential('qwen', config.workspace),
      },
    }
  }

  app.get('/settings', (c) => c.json(settings()))
  app.post('/settings/reveal', async (c) => {
    if (c.req.header(REMOTE_TUNNEL_HEADER) === '1') return c.json({ error: 'Local settings only.' }, 403)
    const parsed = z.object({ provider: z.enum(providers) }).safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: 'Invalid voice provider.' }, 400)
    c.header('Cache-Control', 'no-store')
    return c.json({ apiKey: credential(parsed.data.provider, settings().workspace) ?? '' })
  })

  app.put('/settings', async (c) => {
    const parsed = setup.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: 'Check the workspace ID and voice settings.' }, 400)
    const { keys, ...config } = parsed.data
    if (keys.qwen?.startsWith('sk-sp-'))
      return c.json({ error: 'Qwen Live requires a pay-as-you-go API key. Token Plan is unsupported.' }, 400)
    for (const name of providers) {
      if (keys[name] !== undefined) setProviderConfig('voice-' + name, { apiKey: keys[name] || undefined })
    }
    storage.set('voice:settings', config)
    return c.json(settings())
  })

  app.post('/start', async (c) => {
    const parsed = offer.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: 'Invalid voice session.' }, 400)
    const { id, chatId, sdp, provider, voice } = parsed.data
    const meta = chatId !== undefined ? storage.getChatMeta(chatId) : undefined
    if (
      chatId !== undefined &&
      (meta?.tp !== 'chat' ||
        meta.metadata?.externalAgent ||
        meta.metadata?.workflowAgent ||
        meta.metadata?.assistantSpec)
    ) {
      return c.json({ error: 'Open an existing chat first.' }, 400)
    }
    if (calls.has(id) || (chatId !== undefined && [...calls.values()].some((call) => call.chatId === chatId))) {
      return c.json({ error: 'This chat already has a voice session.' }, 409)
    }
    const config = settings()
    const key = credential(provider, config.workspace)
    if (!key || !config.configured[provider] || !voiceProviders[provider].voices.some((item) => item === voice)) {
      return c.json({ error: 'Configure your voice provider in Settings.' }, 400)
    }
    c.header('Content-Type', 'application/x-ndjson')
    c.header('Cache-Control', 'no-store')
    return stream(c, async (output) => {
      const call = new VoiceSession(
        chatId,
        id,
        { ...config, provider, voices: { ...config.voices, [provider]: voice } },
        (event) => {
          void output.writeln(JSON.stringify(event))
        },
      )
      calls.set(id, call)
      output.onAbort(() => call.disconnect())
      try {
        await call.start(key, sdp)
        await call.ended
        await call.stop('disconnected')
      } catch (error) {
        await call.stop('error').catch(() => undefined)
        await output.writeln(
          JSON.stringify({
            type: 'error',
            message: error instanceof Error ? error.message : 'Voice connection failed.',
          }),
        )
      } finally {
        calls.delete(id)
      }
    })
  })

  app.post('/:id/bind', async (c) => {
    const body: unknown = await c.req.json()
    const call = calls.get(c.req.param('id'))
    if (!call) return c.json({ error: 'Unknown voice call.' }, 404)
    if (z.object({ cancelled: z.literal(true) }).safeParse(body).success) {
      call.bindingFailed()
      return c.json({ ok: true })
    }
    const parsed = draftSchema.safeParse(body)
    if (!parsed.success) {
      call.bindingFailed()
      return c.json({ error: 'Voice chat settings unavailable.' }, 400)
    }
    const { workspaceId, providerId, modelId, modeId, thinkingLevel, serviceTier } = parsed.data
    if (call.chatId === undefined && workspaceId !== undefined && !storage.getWorkspace(workspaceId)) {
      call.bindingFailed()
      return c.json({ error: 'Workspace unavailable.' }, 409)
    }
    const chatId = call.bind(() =>
      storage.createChat({
        tp: 'chat',
        title: 'Voice chat',
        updatedAt: Date.now(),
        workspaceId,
        providerId,
        model: modelId,
        thinkingLevel,
        metadata: { modeId, ...(serviceTier ? { chatRuntimeOptions: { serviceTier } } : {}) },
      }),
    )
    return c.json({ chatId })
  })

  app.post('/:id/events', async (c) => {
    const call = calls.get(c.req.param('id'))
    if (!call || call.settings.provider === 'openai') return c.json({ error: 'Unknown voice call.' }, 404)
    const parsed = events.safeParse(await c.req.json())
    if (!parsed.success) return c.json({ error: 'Invalid voice events.' }, 400)
    if (
      call.settings.provider === 'qwen' &&
      parsed.data.some((event) => event.type !== 'transcript' || !event.eventId)
    ) {
      return c.json({ error: 'Expected Qwen transcript events.' }, 400)
    }
    for (const event of parsed.data) call.receiveClient(event)
    return c.json({ ok: true })
  })

  app.post('/:id/speaking', (c) => {
    calls.get(c.req.param('id'))?.speaking()
    return c.json({ ok: true })
  })
  app.post('/:id/stop', async (c) => {
    const { reason } = await c.req.json<{ reason?: string }>()
    const call = calls.get(c.req.param('id'))
    await call?.stop(reason === 'switched-chat' || reason === 'user' || reason === 'error' ? reason : 'disconnected')
    return c.json({ ok: true, chatId: call?.chatId })
  })
  return app
}

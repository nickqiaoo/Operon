import { pairing, pairCode, confirmPair, revokePair, access, type Access } from '../gateway/im/pairing.js'
import type { SqliteStorage } from '../storage/sqlite.js'
import type { IMProviderRecord } from '../types/im.js'
import { Hono } from 'hono'
import type { IMStorageAdapter } from '../storage/interface.js'
import type { CreateIMProviderInput, IMSource, UpdateIMProviderInput } from '../types/im.js'
import type { IMProviderRegistry } from '../gateway/im/registry.js'
import { listIMSourceMeta } from '../gateway/im/source-meta.js'
import { buildSlackManifest } from '../gateway/im/providers/slack/manifest.js'
import {
  applyBotDefaults as applyTelegramBotDefaults,
  validateBotToken as validateTelegramBotToken,
} from '../gateway/im/providers/telegram/quick-setup.js'

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base || 'bot'
}

function generateInstanceId(storage: IMStorageAdapter, source: IMSource, displayName: string): string {
  const base = slugify(displayName).slice(0, 40) || 'bot'
  let candidate = base
  let n = 2
  while (storage.getIMProviderByInstance(source, candidate)) {
    candidate = `${base}-${n++}`
    if (n > 999) {
      candidate = `${base}-${Date.now().toString(36)}`
      break
    }
  }
  return candidate
}

export function adminIMRoutes(storage: SqliteStorage, registry: IMProviderRegistry) {
  const router = new Hono()

  router.get('/sources', (c) => {
    return c.json({ sources: listIMSourceMeta() })
  })

  const view = (provider: IMProviderRecord) => {
    const { credentialsJson, configJson, ...publicInfo } = provider
    return {
      ...publicInfo,
      access: access(configJson),
      connected: !!registry.getProvider(provider.id),
      pairing: pairing(storage, provider.id),
    }
  }
  const validBot = (id?: number): id is number => {
    const bot = id && Number.isSafeInteger(id) && storage.getAgent(id)
    return !!bot && !bot.hidden
  }

  router.post('/providers/:id/pair', async (c) => {
    const id = Number(c.req.param('id'))
    const provider = storage.getIMProvider(id)
    if (!provider?.enabled || !validBot(provider.agentId)) return c.json({ error: 'Choose an active Bot' }, 400)
    await registry.stopOne(id)
    const code = pairCode(storage, id)
    if (!(await registry.startOne(provider).catch(() => null))) return c.json({ error: 'Connection failed' }, 409)
    return c.json(code)
  })
  router.post('/providers/:id/confirm', async (c) => {
    const id = Number(c.req.param('id'))
    const body = await c.req.json<{ revision: string; access?: Partial<Access> }>()
    const provider = storage.getIMProvider(id)
    if (!provider?.enabled || !validBot(provider.agentId)) return c.json({ error: 'Connection unavailable' }, 409)
    const confirmed = storage
      .getDatabase()
      .transaction(() => {
        if (!body.revision || !confirmPair(storage, id, body.revision)) return false
        const permissions = access(JSON.stringify(body.access ?? {}))
        storage.updateIMProvider(id, {
          configJson: JSON.stringify({ ...JSON.parse(provider.configJson ?? '{}'), ...permissions }),
        })
        return true
      })
      .immediate()
    if (!confirmed) return c.json({ error: 'Pairing expired' }, 409)
    return c.json({ success: true })
  })
  router.get('/providers', (c) => {
    const source = c.req.query('source') as IMSource | undefined
    const enabledRaw = c.req.query('enabled')
    const enabled = enabledRaw === 'true' ? true : enabledRaw === 'false' ? false : undefined
    return c.json({ providers: storage.listIMProviders({ source, enabled }).map(view) })
  })

  router.get('/providers/:id', (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const provider = storage.getIMProvider(id)
    if (!provider) return c.json({ error: 'Not found' }, 404)
    return c.json({ provider: view(provider) })
  })

  router.post('/providers', async (c) => {
    const input = await c.req.json<Partial<CreateIMProviderInput> & { mode?: string }>()
    if (input.mode != null)
      return c.json({ error: 'Connection modes were removed. Update Operon and select a Bot.' }, 400)
    if (
      !input.source ||
      !['slack', 'telegram'].includes(input.source) ||
      !input.displayName ||
      !input.credentialsJson ||
      !validBot(input.agentId)
    )
      return c.json({ error: 'Platform, Bot, name and credentials are required' }, 400)
    if (
      storage
        .listIMProviders({ source: input.source })
        .some((p) => sameToken(p.credentialsJson, input.credentialsJson!))
    )
      return c.json({ error: 'This account is already connected' }, 409)
    const instanceId = input.instanceId?.trim() || generateInstanceId(storage, input.source, input.displayName)
    const provider = storage.createIMProvider({
      source: input.source,
      instanceId,
      agentId: input.agentId,
      selfUserId: input.selfUserId ?? '',
      selfBotId: input.selfBotId ?? null,
      displayName: input.displayName,
      credentialsJson: input.credentialsJson,
      configJson: null,
      enabled: input.enabled !== false,
    })
    if (provider.enabled) {
      await registry.startOne(provider).catch(() => {
        console.error('[admin-im] startOne failed:')
      })
    }
    return c.json({ provider: view(provider) }, 201)
  })

  router.put('/providers/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    const raw = await c.req.json<UpdateIMProviderInput & { source?: IMSource; mode?: string }>()
    const old = storage.getIMProvider(id)
    if (!old) return c.json({ error: 'Not found' }, 404)
    const agentId = raw.agentId === undefined ? old.agentId : raw.agentId
    if (!validBot(agentId)) return c.json({ error: 'Unknown Bot' }, 400)
    if (raw.credentialsJson || raw.source || raw.mode || raw.configJson)
      return c.json({ error: 'Recreate the connection to change credentials' }, 400)
    storage.coordinators.write(() => {
      if (agentId !== old.agentId || raw.enabled === false) revokePair(storage, id)
      storage.updateIMProvider(id, {
        agentId,
        enabled: raw.enabled ?? old.enabled,
        displayName: raw.displayName ?? old.displayName,
      })
    })
    const provider = storage.getIMProvider(id)
    if (!provider) return c.json({ error: 'Not found' }, 404)

    await registry.stopOne(id).catch(() => {})
    if (provider.enabled) {
      await registry.startOne(provider).catch(() => {
        console.error('[admin-im] restart failed:')
      })
    }
    return c.json({ provider: view(provider) })
  })

  router.delete('/providers/:id', async (c) => {
    const id = parseInt(c.req.param('id'), 10)
    storage.coordinators.write(() => {
      revokePair(storage, id)
      storage.deleteIMProvider(id)
    })
    await registry.stopOne(id).catch(() => {})
    return c.json({ success: true })
  })

  // ---- Slack Quick Setup ----

  // Returns the app manifest for the user to paste into Slack's
  // "Create New App -> From a manifest" flow. We deliberately do NOT create the
  // app for them via apps.manifest.create: that requires a workspace config
  // token, which is an extra credential the user has to mint, expires in ~12h,
  // and is not how anyone actually creates a Slack bot.
  router.post('/slack/quick-setup/manifest', async (c) => {
    const body = await c.req.json<{ displayName?: string; description?: string }>()
    const displayName = body.displayName?.trim()
    if (!displayName) return c.json({ error: 'displayName is required' }, 400)
    const manifest = buildSlackManifest({ displayName, description: body.description })
    return c.json({ manifest: JSON.stringify(manifest, null, 2) })
  })

  // ---- Telegram Quick Setup ----

  router.post('/telegram/quick-setup/validate-token', async (c) => {
    const body = await c.req.json<{ token?: string }>()
    const token = body.token?.trim()
    if (!token) return c.json({ error: 'token is required' }, 400)
    try {
      const info = await validateTelegramBotToken(token)
      return c.json({ bot: info })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  router.post('/telegram/quick-setup/recheck/:providerId', async (c) => {
    const providerId = parseInt(c.req.param('providerId'), 10)
    const record = storage.getIMProvider(providerId)
    if (!record) return c.json({ error: 'Provider not found' }, 404)
    if (record.source !== 'telegram') return c.json({ error: 'Provider is not Telegram' }, 400)
    let token: string | undefined
    try {
      const creds = JSON.parse(record.credentialsJson) as { botToken?: string }
      token = creds.botToken
    } catch {
      return c.json({ error: 'Stored credentials are not valid JSON' }, 500)
    }
    if (!token) return c.json({ error: 'Stored credentials missing botToken' }, 500)
    try {
      const info = await validateTelegramBotToken(token)
      return c.json({ bot: info })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  router.post('/telegram/quick-setup/create-provider', async (c) => {
    const body = await c.req.json<{
      token?: string
      mode?: string
      displayName?: string
      description?: string
      agentId?: number
    }>()
    const token = body.token?.trim()
    const displayName = body.displayName?.trim()
    if (body.mode != null) return c.json({ error: 'Update Operon and select a Bot.' }, 400)
    if (!token) return c.json({ error: 'token is required' }, 400)
    if (!displayName) return c.json({ error: 'displayName is required' }, 400)
    if (!validBot(body.agentId)) return c.json({ error: 'Choose a Bot' }, 400)
    if (
      storage
        .listIMProviders({ source: 'telegram' })
        .some((p) => sameToken(p.credentialsJson, JSON.stringify({ botToken: token })))
    )
      return c.json({ error: 'This account is already connected' }, 409)
    let info
    try {
      info = await validateTelegramBotToken(token)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400)
    }

    // Apply default config — best-effort; surface failure but don't abort
    // provider creation since the token is already validated and stored.
    let applyWarning: string | null = null
    try {
      await applyTelegramBotDefaults(token, {
        displayName,
        description: body.description?.slice(0, 512),
      })
    } catch (err) {
      applyWarning = err instanceof Error ? err.message : String(err)
      console.warn('[admin-im] telegram applyBotDefaults failed:', applyWarning)
    }

    const instanceId = generateInstanceId(storage, 'telegram', displayName)
    const provider = storage.createIMProvider({
      source: 'telegram',
      instanceId,
      agentId: body.agentId,
      selfUserId: String(info.id),
      selfBotId: null,
      displayName,
      credentialsJson: JSON.stringify({ botToken: token }),
      configJson: null,
      enabled: true,
    })
    await registry.startOne(provider).catch(() => {
      console.error('[admin-im] telegram startOne failed:')
    })

    return c.json(
      {
        provider: view(provider),
        bot: info,
        applyWarning,
      },
      201,
    )
  })

  return router
}

function sameToken(a: string, b: string) {
  try {
    const get = (s: string) => {
      const c = JSON.parse(s)
      return c.botToken ?? c.bot_token
    }
    return !!get(a) && get(a) === get(b)
  } catch {
    return false
  }
}

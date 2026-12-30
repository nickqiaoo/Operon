import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchProviderModels, initProviderConfigService } from '../src/services/provider-config.js'
import { makeTestApp, type TestApp } from './helpers/make-app.js'

describe('built-in model lists', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads Pi chat models without a separate vendor fetcher', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('Offline'))
    vi.stubGlobal('fetch', fetch)
    const models = await fetchProviderModels('mistral', { apiKey: 'k' })
    expect(models).toContainEqual({ id: 'mistral-large-latest', name: expect.any(String) })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('/api/provider-configs', () => {
  let ctx: TestApp

  beforeEach(async () => {
    ctx = await makeTestApp()
  })

  afterEach(() => {
    ctx.cleanup()
  })

  it('GET returns entries for all known providers', async () => {
    const res = await ctx.request('/api/provider-configs')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      configs: Record<string, { hasApiKey: boolean; enabled: boolean }>
      providers: Array<{ id: string; label: string }>
    }
    expect(
      body.providers.filter((provider) => provider.label === 'Vercel AI Gateway').map((provider) => provider.id),
    ).toEqual(['vercel-ai-gateway'])
    expect(body.configs.vercel).toBeUndefined()
    // A fresh storage has no configs, so every provider should report hasApiKey=false
    for (const key of ['anthropic', 'openai', 'google']) {
      expect(body.configs[key]).toBeDefined()
      expect(body.configs[key].hasApiKey).toBe(false)
      expect(body.configs[key].enabled).toBe(false)
    }
  })

  it('ignores legacy entries without migrating their credentials', async () => {
    const saved = { vercel: { apiKey: 'saved-key', enabled: true }, glm: { apiKey: 'glm-key' } }
    ctx.storage.set('ai:provider_configs', saved)
    initProviderConfigService(ctx.storage)
    const res = await ctx.request('/api/provider-configs')
    const body = (await res.json()) as { configs: Record<string, { hasApiKey: boolean }> }
    expect(body.configs['vercel-ai-gateway'].hasApiKey).toBe(false)
    expect(body.configs.vercel).toBeUndefined()
    expect(body.configs.glm).toBeUndefined()
    expect(ctx.storage.get('ai:provider_configs')).toEqual(saved)
  })

  it('PUT persists apiKey and a subsequent GET reflects it', async () => {
    const put = await ctx.request('/api/provider-configs/anthropic', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-test', enabled: true }),
    })
    expect(put.status).toBe(200)

    const get = await ctx.request('/api/provider-configs')
    const body = (await get.json()) as {
      configs: Record<string, { hasApiKey: boolean; apiKey?: string; enabled: boolean }>
    }
    expect(body.configs.anthropic.hasApiKey).toBe(true)
    expect(body.configs.anthropic.apiKey).toBe('sk-test')
    expect(body.configs.anthropic.enabled).toBe(true)
  })

  it('PUT persists manualModels (trimmed + deduped) and GET reflects them', async () => {
    const put = await ctx.request('/api/provider-configs/deepseek', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'sk-test',
        manualModels: ['deepseek-chat', ' deepseek-chat ', '', 'deepseek-reasoner'],
      }),
    })
    expect(put.status).toBe(200)

    const get = await ctx.request('/api/provider-configs')
    const body = (await get.json()) as {
      configs: Record<string, { manualModels?: string[] }>
    }
    expect(body.configs.deepseek.manualModels).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  })

  it('PUT without manualModels leaves an existing list untouched', async () => {
    await ctx.request('/api/provider-configs/deepseek', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-test', manualModels: ['deepseek-chat'] }),
    })
    // A later save that only changes enabled must not wipe manualModels
    await ctx.request('/api/provider-configs/deepseek', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })

    const get = await ctx.request('/api/provider-configs')
    const body = (await get.json()) as {
      configs: Record<string, { manualModels?: string[]; enabled: boolean }>
    }
    expect(body.configs.deepseek.manualModels).toEqual(['deepseek-chat'])
    expect(body.configs.deepseek.enabled).toBe(true)
  })

  it('saves how a cloud provider signs in, and drops the key when switching to a method without one', async () => {
    const save = (body: object) =>
      ctx.request('/api/provider-configs/amazon-bedrock', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const read = async () => {
      const body = (await (await ctx.request('/api/provider-configs')).json()) as {
        configs: Record<
          string,
          { usable: boolean; apiKey?: string; authMethod?: string; env?: Record<string, string>; enabled: boolean }
        >
      }
      return body.configs['amazon-bedrock']
    }
    await save({ apiKey: 'k', authMethod: 'api-key', env: { AWS_REGION: 'us-east-1' } })
    expect(await read()).toMatchObject({
      usable: true,
      apiKey: 'k',
      authMethod: 'api-key',
      env: { AWS_REGION: 'us-east-1' },
    })

    const profile = { authMethod: 'aws-profile', env: { AWS_PROFILE: 'dev', AWS_REGION: 'us-west-2' } }
    await save(profile)
    expect(await read()).toMatchObject({ usable: true, ...profile })
    expect((await read())?.apiKey).toBeUndefined()

    await save({ enabled: true })
    expect(await read()).toMatchObject({ usable: true, enabled: true, ...profile })
  })

  it('GET /:providerId/models without an API key returns 400', async () => {
    const res = await ctx.request('/api/provider-configs/anthropic/models')
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toBeTruthy()
  })
})

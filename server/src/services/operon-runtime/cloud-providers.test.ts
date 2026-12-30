import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http2 from 'node:http2'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StorageAdapter } from '../../storage/interface.js'
import {
  fetchProviderModels,
  initProviderConfigService,
  isProviderUsable,
  normalizeProviderConfig,
  setProviderConfig,
  type ProviderConfig,
} from '../provider-config.js'
import { modelManager, resolveModel, syncModelProvider } from './resolve-model.js'

const AMBIENT = [
  'AWS_PROFILE',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_CLOUD_API_KEY',
  'GOOGLE_CLOUD_PROJECT',
  'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AZURE_OPENAI_BASE_URL',
  'AZURE_OPENAI_RESOURCE_NAME',
  'AZURE_OPENAI_API_VERSION',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_GATEWAY_ID',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
]

beforeEach(() => {
  for (const name of AMBIENT) vi.stubEnv(name, undefined)
  const kv = new Map<string, unknown>()
  initProviderConfigService({
    get: (key: string) => kv.get(key),
    set: (key: string, value: unknown) => {
      kv.set(key, value)
    },
  } as unknown as StorageAdapter)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function configure(providerId: string, config: ProviderConfig): void {
  setProviderConfig(providerId, normalizeProviderConfig(providerId, config))
  syncModelProvider(providerId)
}

function ask(modelId: string) {
  return resolveModel(modelId).complete({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 }],
  })
}

/** The request a model makes, for the providers that go through fetch. */
async function requestOf(modelId: string): Promise<Request> {
  const seen: Request[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(new Request(input, init))
    return new Response('{"error":{"message":"stub"}}', {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
  })
  await ask(modelId)
  expect(seen[0]).toBeDefined()
  return seen[0]!
}

/** Bedrock's SDK speaks HTTP/2 rather than fetch, so it gets a real server. */
async function bedrockAuthorization(config: ProviderConfig): Promise<string | undefined> {
  let authorization: string | undefined
  const server = http2.createServer((req, res) => {
    authorization = req.headers.authorization
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end('{"message":"stub"}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    configure('amazon-bedrock', { ...config, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
    await ask('amazon-bedrock/us.anthropic.claude-opus-5-5')
    return authorization
  } finally {
    server.close()
  }
}

describe('Amazon Bedrock', () => {
  it('signs in with a Bedrock API key', async () => {
    expect(await bedrockAuthorization({ apiKey: 'bedrock-key', env: { AWS_REGION: 'eu-west-1' } })).toBe(
      'Bearer bedrock-key',
    )
  })

  it('signs requests with the profile, for the chosen region', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'operon-aws-'))
    writeFileSync(path.join(dir, 'credentials'), '[dev]\naws_access_key_id = AKIDDEV\naws_secret_access_key = secret\n')
    writeFileSync(path.join(dir, 'config'), '[profile dev]\nregion = us-west-2\n')
    vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', path.join(dir, 'credentials'))
    vi.stubEnv('AWS_CONFIG_FILE', path.join(dir, 'config'))
    try {
      const authorization = await bedrockAuthorization({
        // Left over from the other method: must not be sent.
        apiKey: 'bedrock-key',
        authMethod: 'aws-profile',
        env: { AWS_PROFILE: 'dev', AWS_REGION: 'eu-west-1' },
      })
      expect(authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDDEV\/\d+\/eu-west-1\/bedrock\//)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})

describe('Google Vertex AI', () => {
  it('signs in with an API key', async () => {
    configure('google-vertex', { apiKey: 'google-key' })
    const request = await requestOf('google-vertex/gemini-3.8-flash')
    expect(new URL(request.url).hostname).toBe('aiplatform.googleapis.com')
    expect(request.headers.get('x-goog-api-key')).toBe('google-key')
  })

  it('hands Pi the project, location and key file, with ~ expanded', async () => {
    const exists = path.join(os.homedir(), 'key.json')
    configure('google-vertex', {
      apiKey: 'old-key',
      authMethod: 'service-account',
      env: { GOOGLE_CLOUD_PROJECT: 'p', GOOGLE_CLOUD_LOCATION: 'global', GOOGLE_APPLICATION_CREDENTIALS: '~/key.json' },
    })
    expect(await modelManager.credentials.read('google-vertex')).toEqual({
      type: 'api_key',
      env: { GOOGLE_CLOUD_PROJECT: 'p', GOOGLE_CLOUD_LOCATION: 'global', GOOGLE_APPLICATION_CREDENTIALS: exists },
    })
  })
})

describe('Azure', () => {
  it('goes to the resource, under the mapped deployment name', async () => {
    configure('azure', {
      apiKey: 'azure-key',
      env: {
        AZURE_OPENAI_BASE_URL: 'https://res.openai.azure.com',
        AZURE_OPENAI_DEPLOYMENT_NAME_MAP: 'chat-latest=my-deployment',
      },
    })
    const request = await requestOf('azure/chat-latest')
    expect(request.url).toMatch(/^https:\/\/res\.openai\.azure\.com\/openai\/v1\/responses/)
    expect(request.headers.get('api-key')).toBe('azure-key')
    expect(await request.json()).toMatchObject({ model: 'my-deployment' })
  })
})

describe('Cloudflare', () => {
  it('fills the account into Workers AI addresses', async () => {
    configure('cloudflare-workers-ai', { apiKey: 'cf-key', env: { CLOUDFLARE_ACCOUNT_ID: 'acct' } })
    const request = await requestOf('cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731')
    expect(request.url).toBe('https://api.cloudflare.com/client/v4/accounts/acct/ai/v1/chat/completions')
    expect(request.headers.get('authorization')).toBe('Bearer cf-key')
  })

  it('signs in to AI Gateway with its own header', async () => {
    configure('cloudflare-ai-gateway', {
      apiKey: 'cf-key',
      env: { CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_GATEWAY_ID: 'gw' },
    })
    const request = await requestOf('cloudflare-ai-gateway/claude-fable-5')
    expect(request.url).toMatch(/^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/acct\/gw\/anthropic\/v1\/messages/)
    expect(request.headers.get('cf-aig-authorization')).toBe('Bearer cf-key')
  })
})

describe('cloud provider settings', () => {
  it('is usable once the chosen method has everything it requires', () => {
    expect(isProviderUsable('amazon-bedrock', { apiKey: 'k' })).toBe(false)
    expect(isProviderUsable('amazon-bedrock', { apiKey: 'k', env: { AWS_REGION: 'us-east-1' } })).toBe(true)
    expect(
      isProviderUsable('amazon-bedrock', {
        authMethod: 'aws-profile',
        env: { AWS_PROFILE: 'dev', AWS_REGION: 'us-east-1' },
      }),
    ).toBe(true)
    expect(isProviderUsable('google-vertex', { authMethod: 'adc', env: { GOOGLE_CLOUD_PROJECT: 'p' } })).toBe(false)
    expect(
      isProviderUsable('azure', { apiKey: 'k', env: { AZURE_OPENAI_BASE_URL: 'https://res.openai.azure.com' } }),
    ).toBe(true)
  })

  it('keeps only what the chosen method uses', () => {
    expect(
      normalizeProviderConfig('amazon-bedrock', {
        apiKey: 'k',
        enabled: true,
        authMethod: 'aws-profile',
        env: { AWS_PROFILE: ' dev ', AWS_REGION: 'us-east-1', PATH: '/evil' },
      }),
    ).toEqual({
      apiKey: undefined,
      baseUrl: undefined,
      enabled: true,
      authMethod: 'aws-profile',
      env: { AWS_PROFILE: 'dev', AWS_REGION: 'us-east-1' },
    })
    expect(normalizeProviderConfig('openai', { apiKey: 'k', authMethod: 'x', env: { A: 'b' } })).not.toHaveProperty(
      'env.A',
    )
  })

  it('lists the catalog, even behind another address, and says when setup is incomplete', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const models = await fetchProviderModels('amazon-bedrock', {
      apiKey: 'k',
      baseUrl: 'https://vpce.example.com',
      env: { AWS_REGION: 'us-east-1' },
    })
    expect(models.map((model) => model.id)).toContain('us.anthropic.claude-opus-5-5')
    expect(fetch).not.toHaveBeenCalled()
    await expect(fetchProviderModels('amazon-bedrock', { apiKey: 'k' })).rejects.toThrow('not fully configured')
  })

  it('gives Pi no credential until the provider is usable, and drops a removed one', async () => {
    configure('azure', { apiKey: 'k' })
    expect(await modelManager.credentials.read('azure')).toBeUndefined()
    configure('azure', { apiKey: 'k', env: { AZURE_OPENAI_BASE_URL: 'https://res.openai.azure.com' } })
    expect(await modelManager.credentials.list()).toEqual([{ providerId: 'azure', type: 'api_key' }])
  })
})

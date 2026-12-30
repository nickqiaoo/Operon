/**
 * Built-in providers that need more than an API key: a region, a project, an account, or
 * credentials already on the machine. Each lists the ways to sign in, and what each way asks for.
 *
 * Field names are the environment variables Pi reads the values from. Values are saved per
 * provider and handed to Pi with the credential; they are never put into the process environment.
 */

export interface CloudProviderField {
  env: string
  required: boolean
  placeholder: string
}

export interface CloudAuthMethod {
  id: string
  /** Whether this way of signing in takes a key. */
  apiKey: boolean
  fields: readonly CloudProviderField[]
}

export interface CloudProvider {
  /** The first one is the default. */
  methods: readonly CloudAuthMethod[]
  /** Whether requests can be pointed at another address, such as a proxy or a private endpoint. */
  baseUrl: boolean
}

export interface CloudProviderSettings {
  apiKey?: string
  authMethod?: string
  env?: Record<string, string>
}

const required = (env: string, placeholder: string): CloudProviderField => ({ env, required: true, placeholder })
const optional = (env: string, placeholder: string): CloudProviderField => ({ env, required: false, placeholder })

const AWS_REGION = required('AWS_REGION', 'us-east-1')
const GOOGLE_PROJECT = required('GOOGLE_CLOUD_PROJECT', 'my-project')
const GOOGLE_LOCATION = required('GOOGLE_CLOUD_LOCATION', 'global')
const CLOUDFLARE_ACCOUNT = required('CLOUDFLARE_ACCOUNT_ID', '0123456789abcdef0123456789abcdef')

const CLOUD_PROVIDERS: Readonly<Record<string, CloudProvider>> = {
  'amazon-bedrock': {
    baseUrl: true,
    methods: [
      { id: 'api-key', apiKey: true, fields: [AWS_REGION] },
      { id: 'aws-profile', apiKey: false, fields: [required('AWS_PROFILE', 'default'), AWS_REGION] },
    ],
  },
  'google-vertex': {
    baseUrl: true,
    methods: [
      { id: 'api-key', apiKey: true, fields: [] },
      { id: 'adc', apiKey: false, fields: [GOOGLE_PROJECT, GOOGLE_LOCATION] },
      {
        id: 'service-account',
        apiKey: false,
        fields: [required('GOOGLE_APPLICATION_CREDENTIALS', '~/service-account.json'), GOOGLE_PROJECT, GOOGLE_LOCATION],
      },
    ],
  },
  azure: {
    baseUrl: false,
    methods: [
      {
        id: 'api-key',
        apiKey: true,
        fields: [
          required('AZURE_OPENAI_BASE_URL', 'https://my-resource.openai.azure.com'),
          optional('AZURE_OPENAI_DEPLOYMENT_NAME_MAP', 'gpt-6=my-deployment'),
        ],
      },
    ],
  },
  'cloudflare-ai-gateway': {
    baseUrl: false,
    methods: [
      { id: 'api-key', apiKey: true, fields: [CLOUDFLARE_ACCOUNT, required('CLOUDFLARE_GATEWAY_ID', 'my-gateway')] },
    ],
  },
  'cloudflare-workers-ai': {
    baseUrl: false,
    methods: [{ id: 'api-key', apiKey: true, fields: [CLOUDFLARE_ACCOUNT] }],
  },
}

export function cloudProvider(providerId: string): CloudProvider | undefined {
  return Object.hasOwn(CLOUD_PROVIDERS, providerId) ? CLOUD_PROVIDERS[providerId] : undefined
}

/** The method with this id, or the provider's default one. */
export function cloudAuthMethod(provider: CloudProvider, methodId: string | undefined): CloudAuthMethod {
  return provider.methods.find((method) => method.id === methodId) ?? provider.methods[0]!
}

/** Only what the chosen method uses, trimmed, so switching methods leaves nothing of the old one behind. */
export function cloudProviderSettings(provider: CloudProvider, settings: CloudProviderSettings): CloudProviderSettings {
  const method = cloudAuthMethod(provider, settings.authMethod)
  const env: Record<string, string> = {}
  for (const field of method.fields) {
    const value = settings.env?.[field.env]?.trim()
    if (value) env[field.env] = value
  }
  return {
    apiKey: method.apiKey ? settings.apiKey?.trim() || undefined : undefined,
    // Left unset until something is chosen, so turning a provider on does not change its settings.
    authMethod: settings.authMethod === undefined ? undefined : method.id,
    env: Object.keys(env).length > 0 ? env : undefined,
  }
}

/** Whether everything the chosen method requires is filled in. */
export function isCloudProviderReady(provider: CloudProvider, settings: CloudProviderSettings): boolean {
  const method = cloudAuthMethod(provider, settings.authMethod)
  return (
    (!method.apiKey || !!settings.apiKey?.trim()) &&
    method.fields.every((field) => !field.required || !!settings.env?.[field.env]?.trim())
  )
}

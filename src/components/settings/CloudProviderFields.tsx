import { defineMessages, FormattedMessage, type MessageDescriptor, useIntl } from 'react-intl'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { CloudAuthMethod, CloudProvider } from '@shared/cloud-providers'
import { Input } from '@/components/ui/input'
import { FIELD_LABEL } from '@/components/ui/form-styles'

const methodLabels: Record<string, MessageDescriptor> = defineMessages({
  'api-key': { id: 'settings.providers.auth.apiKey', defaultMessage: 'API key' },
  'aws-profile': { id: 'settings.providers.auth.awsProfile', defaultMessage: 'AWS profile' },
  // design-ok W1: Google's name for it
  adc: { id: 'settings.providers.auth.adc', defaultMessage: 'Application Default Credentials' },
  'service-account': { id: 'settings.providers.auth.serviceAccount', defaultMessage: 'Service account file' },
})

const methodHints: Record<string, MessageDescriptor> = defineMessages({
  'aws-profile': {
    id: 'settings.providers.auth.awsProfileHint',
    defaultMessage: 'Uses a profile from ~/.aws on this machine, including SSO and assumed roles.',
  },
  adc: {
    id: 'settings.providers.auth.adcHint',
    defaultMessage: 'Run gcloud auth application-default login on this machine first.',
  },
})

const fieldLabels: Record<string, MessageDescriptor> = defineMessages({
  AWS_REGION: { id: 'settings.providers.field.awsRegion', defaultMessage: 'Region' },
  AWS_PROFILE: { id: 'settings.providers.field.awsProfile', defaultMessage: 'Profile' },
  GOOGLE_CLOUD_PROJECT: { id: 'settings.providers.field.googleProject', defaultMessage: 'Project ID' },
  GOOGLE_CLOUD_LOCATION: { id: 'settings.providers.field.googleLocation', defaultMessage: 'Location' },
  GOOGLE_APPLICATION_CREDENTIALS: { id: 'settings.providers.field.googleKeyFile', defaultMessage: 'Key file path' },
  AZURE_OPENAI_BASE_URL: { id: 'settings.providers.field.azureEndpoint', defaultMessage: 'Endpoint' },
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP: {
    id: 'settings.providers.field.azureDeployments',
    defaultMessage: 'Deployment names',
  },
  CLOUDFLARE_ACCOUNT_ID: { id: 'settings.providers.field.cloudflareAccount', defaultMessage: 'Account ID' },
  CLOUDFLARE_GATEWAY_ID: { id: 'settings.providers.field.cloudflareGateway', defaultMessage: 'Gateway ID' },
})

const fieldHints: Record<string, MessageDescriptor> = defineMessages({
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP: {
    id: 'settings.providers.field.azureDeploymentsHint',
    defaultMessage: 'Optional. For deployments not named after their model: model=deployment, separated by commas.',
  },
})

/** How a cloud provider signs in. Nothing to show when there is only one way. */
export function CloudAuthMethodSelect({
  provider,
  method,
  onChange,
}: {
  provider: CloudProvider
  method: CloudAuthMethod
  onChange: (methodId: string) => void
}) {
  const intl = useIntl()
  if (provider.methods.length < 2) return null
  const hint = methodHints[method.id]
  return (
    <div className="space-y-1.5">
      <div className={FIELD_LABEL}>
        <FormattedMessage id="settings.providers.authMethod" defaultMessage="Authentication" />
      </div>
      <Select value={method.id} onValueChange={onChange}>
        <SelectTrigger
          aria-label={intl.formatMessage({ id: 'settings.providers.authMethod', defaultMessage: 'Authentication' })}
          size="sm"
          className="w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {provider.methods.map(({ id }) => {
            const label = methodLabels[id]
            return (
              <SelectItem key={id} value={id}>
                {label ? <FormattedMessage {...label} /> : id}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      {hint && (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage {...hint} />
        </p>
      )}
    </div>
  )
}

export function CloudProviderFields({
  method,
  values,
  onChange,
}: {
  method: CloudAuthMethod
  values: Record<string, string>
  onChange: (env: string, value: string) => void
}) {
  return method.fields.map(({ env, placeholder }) => {
    const label = fieldLabels[env]
    const hint = fieldHints[env]
    return (
      <label key={env} className="block space-y-1.5">
        <span className={FIELD_LABEL}>{label ? <FormattedMessage {...label} /> : env}</span>
        <Input
          type="text"
          value={values[env] ?? ''}
          onChange={(e) => onChange(env, e.target.value)}
          placeholder={placeholder}
          className="h-8 font-mono"
          spellCheck={false}
        />
        {hint && (
          <span className="block text-xs text-muted-foreground">
            <FormattedMessage {...hint} />
          </span>
        )}
      </label>
    )
  })
}

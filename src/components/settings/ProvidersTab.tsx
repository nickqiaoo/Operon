import { LoadFailed, SettingsSkeleton } from '@/components/ui/load-state'
import { useQueryClient, useMutation } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useMemo, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { invalidateProviderQueries, useProviderConfigs } from '@/lib/provider-queries'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  AlertCircle,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  CUSTOM_PROVIDER_APIS,
  customProviderId,
  isCustomProviderApi,
  type CustomProviderApi,
  type CustomProviderInfo,
  type ProviderConfigState,
} from '@shared/provider-config'
import { cloudAuthMethod, cloudProvider, isCloudProviderReady } from '@shared/cloud-providers'
import { CloudAuthMethodSelect, CloudProviderFields } from './CloudProviderFields'
import { ModelIcon } from '@/components/icons/ProviderLabel'
import { LogoImage } from '@/components/icons/LogoImage'
import { endpointLogo, providerLogo } from '@/lib/provider-logos'
import type { BrandLogo } from '@/lib/lobe-icons'
import { cn } from '@/lib/utils'
import { FormattedMessage, useIntl } from 'react-intl'

import { useTransientFlag } from '@/hooks/useTransientFlag'
import { usePageBack } from '@/hooks/useAndroidBackButton'
import { Input } from '@/components/ui/input'
import { FIELD_LABEL } from '@/components/ui/form-styles'
import { confirmDialog } from '@/lib/confirm-dialog'
import { toast } from 'sonner'
import { useResettableState } from '@/hooks/useResettableState'

interface ProviderModel {
  id: string
  name: string
}

interface ProviderMeta {
  id: string
  label: string
  logo: BrandLogo
  placeholder: string
  defaultBaseUrl: string
  /** Set on user-added providers: they pick their own name and wire API. */
  custom?: CustomProviderInfo
}

/** Selected while a custom provider is being added: it gets its real id when first saved. */
const NEW_CUSTOM_ID = 'new-custom'

/** Product names of the APIs, so not translated. */
const CUSTOM_API_LABELS: Record<CustomProviderApi, string> = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
}

const CUSTOM_BASE_URL_PLACEHOLDERS: Record<CustomProviderApi, string> = {
  'openai-completions': 'https://api.example.com/v1',
  'openai-responses': 'https://api.example.com/v1',
  'anthropic-messages': 'https://api.example.com/anthropic',
}

function customProviderMeta(id: string, custom: CustomProviderInfo): ProviderMeta {
  return { id, label: custom.name, logo: endpointLogo, placeholder: 'API key…', defaultBaseUrl: '', custom }
}

// ---------------------------------------------------------------------------
// Right panel
// ---------------------------------------------------------------------------
function ProviderPanel({
  provider,
  saved,
  takenIds,
  onSaved,
  onDeleted,
  onNameChange,
}: {
  provider: ProviderMeta
  saved: ProviderConfigState | undefined
  /** Every saved provider id, so a new custom one gets an id of its own. */
  takenIds: ReadonlySet<string>
  /** `createdId` is set when a custom provider was just added, so it can be selected. */
  onSaved: (createdId?: string) => void
  onDeleted: () => void
  /** A custom provider's name as it is typed, for its row in the list. */
  onNameChange?: (name: string) => void
}) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const isCustom = provider.custom !== undefined
  const isNew = provider.id === NEW_CUSTOM_ID
  const [name, setName, resetName] = useResettableState(provider.custom?.name ?? '')
  const [customApi, setCustomApi, resetCustomApi] = useResettableState<CustomProviderApi>(
    provider.custom?.api ?? 'openai-completions',
  )
  const [apiKey, setApiKey, resetApiKey] = useResettableState(saved?.apiKey ?? '')
  const [baseUrl, setBaseUrl, resetBaseUrl] = useResettableState(saved?.baseUrl ?? '')
  const [authMethod, setAuthMethod, resetAuthMethod] = useResettableState(saved?.authMethod)
  const [env, setEnv, resetEnv] = useResettableState<Record<string, string>>(saved?.env ?? {})
  const [manualModels, setManualModels, resetManualModels] = useResettableState<string[]>(saved?.manualModels ?? [])
  const [newModelId, setNewModelId, resetNewModelId] = useResettableState('')
  const [showKey, setShowKey, resetShowKey] = useResettableState(false)
  const [savedOk, flashSavedOk, clearSavedOk] = useTransientFlag(2000)
  const [saveErr, flashSaveErr, clearSaveErr] = useTransientFlag(2000)
  const [models, setModels, resetModels] = useResettableState<ProviderModel[]>([])
  const [modelError, setModelError, resetModelError] = useResettableState('')
  const intl = useIntl()

  const savedManualModels = saved?.manualModels ?? []

  // Another provider, or this one saved with other values: the form starts over from them.
  const savedKey = JSON.stringify([
    provider.id,
    provider.custom?.name,
    provider.custom?.api,
    saved?.apiKey,
    saved?.baseUrl,
    saved?.manualModels,
    saved?.authMethod,
    saved?.env,
  ])
  const [shownKey, setShownKey] = useState(savedKey)
  if (shownKey !== savedKey) {
    setShownKey(savedKey)
    resetApiKey(saved?.apiKey ?? '')
    resetBaseUrl(saved?.baseUrl ?? '')
    resetAuthMethod(saved?.authMethod)
    resetEnv(saved?.env ?? {})
    resetManualModels(saved?.manualModels ?? [])
    resetNewModelId('')
    resetShowKey(false)
    resetModels([])
    resetModelError('')
    resetName(provider.custom?.name ?? '')
    resetCustomApi(provider.custom?.api ?? 'openai-completions')
  }

  // A custom endpoint is reachable with just its address; a key is optional there.
  const cloud = isCustom ? undefined : cloudProvider(provider.id)
  const method = cloud && cloudAuthMethod(cloud, authMethod)
  const takesKey = !method || method.apiKey
  const hasCredential = cloud
    ? isCloudProviderReady(cloud, { apiKey, authMethod, env })
    : isCustom
      ? !!baseUrl.trim()
      : !!apiKey.trim()
  const isConfigured = saved?.usable ?? false
  const isEnabled = saved?.enabled ?? false
  const manualModelsDirty =
    manualModels.length !== savedManualModels.length || manualModels.some((m, i) => m !== savedManualModels[i])
  const customDirty = isCustom && (name.trim() !== (provider.custom?.name ?? '') || customApi !== provider.custom?.api)
  const cloudDirty =
    !!cloud &&
    !!method &&
    (method.id !== cloudAuthMethod(cloud, saved?.authMethod).id ||
      method.fields.some((field) => (env[field.env] ?? '').trim() !== (saved?.env?.[field.env] ?? '')))
  const isDirty =
    (takesKey && apiKey.trim() !== (saved?.apiKey ?? '')) ||
    baseUrl.trim() !== (saved?.baseUrl ?? '') ||
    manualModelsDirty ||
    customDirty ||
    cloudDirty
  // A custom provider needs a name and an address before there is anything to save,
  // a cloud one everything its sign-in method requires.
  const canSave = isDirty && (!isCustom || (!!name.trim() && !!baseUrl.trim())) && (!cloud || hasCredential)
  const customInfo: CustomProviderInfo | undefined = isCustom ? { name: name.trim(), api: customApi } : undefined

  function addManualModel() {
    const id = newModelId.trim()
    if (!id || manualModels.includes(id)) {
      setNewModelId('')
      return
    }
    setManualModels((prev) => [...prev, id])
    setNewModelId('')
  }

  function removeManualModel(id: string) {
    setManualModels((prev) => prev.filter((m) => m !== id))
  }

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: async () => {
      const id = isNew ? customProviderId(name.trim(), takenIds) : provider.id
      await api.providerConfigSave(id, {
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
        manualModels,
        ...(customInfo ? { custom: customInfo } : {}),
        ...(method ? { authMethod: method.id, env } : {}),
        // Adding one is asking to use it.
        ...(isNew ? { enabled: true } : {}),
      })
      return id
    },
    onMutate: () => {
      clearSavedOk()
      clearSaveErr()
    },
    onSuccess: async (id) => {
      flashSavedOk()
      // Reload first: a new id must be in the list before it can be selected.
      await invalidateProviderQueries(queryClient)
      onSaved(isNew ? id : undefined)
    },
    onError: flashSaveErr,
  })

  const { mutate: setEnabled, isPending: toggling } = useMutation({
    mutationFn: (enabled: boolean) => api.providerConfigSave(provider.id, { enabled }),
    onSuccess: () => invalidateProviderQueries(queryClient),
    onError: (error) => toast.error(error.message),
  })

  const { mutate: fetchModels, isPending: fetchingModels } = useMutation({
    mutationFn: async () => {
      // An unsaved custom provider has no id yet; any `custom-*` one is fine, nothing is stored.
      const id = isNew ? customProviderId(name.trim() || 'draft', takenIds) : provider.id
      const res = await api.providerConfigFetchModels(id, {
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl,
        ...(customInfo ? { custom: customInfo } : {}),
        ...(method ? { authMethod: method.id, env } : {}),
      })
      // The HTTP helper resolves on non-2xx too, returning { error } with no
      // models — so guard instead of trusting res.models to be an array.
      if (!res.models) throw new Error(res.error)
      return res.models
    },
    onMutate: () => {
      setModelError('')
      setModels([])
    },
    onSuccess: setModels,
    onError: (error) =>
      setModelError(
        error.message ||
          intl.formatMessage({ id: 'settings.providers.fetchFailed', defaultMessage: 'Failed to fetch models' }),
      ),
  })

  async function handleDelete() {
    if (
      !(await confirmDialog({
        title: intl.formatMessage(
          { id: 'settings.providers.removeTitle', defaultMessage: 'Remove “{name}”?' },
          { name: provider.label },
        ),
        description: intl.formatMessage({
          id: 'settings.providers.removeHint',
          defaultMessage: 'Its API key and model list are deleted from this machine.',
        }),
        confirmLabel: intl.formatMessage({
          id: 'settings.providers.removeProvider',
          defaultMessage: 'Remove provider',
        }),
        destructive: true,
      }))
    )
      return
    await api.providerConfigDelete(provider.id)
    await invalidateProviderQueries(queryClient)
    onDeleted()
  }

  return (
    <div className="space-y-5">
      {/* ── Header ── */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-10 h-10 flex-shrink-0">
            <LogoImage logo={provider.logo} className="size-[22px] shrink-0" />
          </div>
          <div>
            <div className="text-sm font-semibold flex items-center gap-2">
              {isCustom
                ? name.trim() || <FormattedMessage id="settings.providers.newCustom" defaultMessage="New provider" />
                : provider.label}
              {isConfigured && (
                <span className="inline-flex items-center gap-1 text-[11px] font-normal text-status-ok">
                  <Check className="h-3 w-3" />{' '}
                  <FormattedMessage id="settings.providers.configured" defaultMessage="Configured" />
                </span>
              )}
            </div>
          </div>
        </div>
        {/* Enable toggle — an unsaved custom provider has nothing to turn on yet. */}
        {!isNew && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {isCustom && (
              <Button size="sm" variant="ghost" onClick={() => void handleDelete()} className="h-7 gap-1.5 text-xs">
                <Trash2 className="h-3.5 w-3.5" />
                <FormattedMessage id="settings.providers.remove" defaultMessage="Remove" />
              </Button>
            )}
            <Switch
              checked={isEnabled}
              onCheckedChange={(enabled) => setEnabled(enabled)}
              disabled={toggling}
              aria-label={intl.formatMessage(
                { id: 'settings.providers.enable', defaultMessage: 'Enable {name}' },
                { name: provider.label },
              )}
            />
          </div>
        )}
      </div>

      <div className="border-t border-border/40" />

      {/* ── Name + API (custom providers) ── */}
      {isCustom && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className={FIELD_LABEL}>
              <FormattedMessage id="settings.providers.name" defaultMessage="Name" />
            </div>
            <Input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                onNameChange?.(e.target.value)
              }}
              placeholder={intl.formatMessage({
                id: 'settings.providers.namePlaceholder',
                defaultMessage: 'e.g. DeepInfra',
              })}
              className="h-8"
              spellCheck={false}
            />
          </div>
          <div className="space-y-1.5">
            <div className={FIELD_LABEL}>
              <FormattedMessage id="settings.providers.apiType" defaultMessage="API" />
            </div>
            <Select
              value={customApi}
              onValueChange={(v) => {
                if (isCustomProviderApi(v)) setCustomApi(v)
              }}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CUSTOM_PROVIDER_APIS.map((a) => (
                  <SelectItem key={a} value={a}>
                    {CUSTOM_API_LABELS[a]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* ── Sign-in method (cloud providers) ── */}
      {cloud && method && <CloudAuthMethodSelect provider={cloud} method={method} onChange={setAuthMethod} />}

      {/* ── API Key ── */}
      {takesKey && (
        <div className="space-y-1.5">
          <div className={FIELD_LABEL}>
            <FormattedMessage id="settings.providers.apiKey" defaultMessage="API key" />
          </div>
          <div className="relative">
            <Input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={provider.placeholder}
              className="h-8 pr-9 font-mono"
              spellCheck={false}
            />
            {(apiKey.length > 0 || (!isCustom && hasCredential)) && (
              <button
                type="button"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {isCustom ? (
              <FormattedMessage
                id="settings.providers.customKeyHint"
                defaultMessage="Optional — leave blank for an endpoint that needs no key."
              />
            ) : hasCredential ? (
              <FormattedMessage id="settings.providers.clickSaveToUpdate" defaultMessage="Click Save to update." />
            ) : (
              <FormattedMessage
                id="settings.providers.apiKeyRequired"
                defaultMessage="Required to use this provider."
              />
            )}
          </p>
        </div>
      )}

      {/* ── Region, project, account… (cloud providers) ── */}
      {method && (
        <CloudProviderFields
          method={method}
          values={env}
          onChange={(key, value) => setEnv((prev) => ({ ...prev, [key]: value }))}
        />
      )}

      {/* ── Base URL ── */}
      {(!cloud || cloud.baseUrl) && (
        <div className="space-y-1.5">
          <div className={FIELD_LABEL}>
            <FormattedMessage id="settings.providers.baseUrl" defaultMessage="Base URL" />
          </div>
          <Textarea
            aria-label={intl.formatMessage({ id: 'settings.providers.baseUrl', defaultMessage: 'Base URL' })}
            rows={2}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value.replace(/[\r\n]/g, ''))}
            placeholder={isCustom ? CUSTOM_BASE_URL_PLACEHOLDERS[customApi] : provider.defaultBaseUrl}
            // One line is as tall as the inputs around it; a long URL wraps.
            className="min-h-8 py-1 leading-[22px] font-mono [overflow-wrap:anywhere]"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {isCustom ? (
              <FormattedMessage
                id="settings.providers.customBaseUrlHint"
                defaultMessage="Required. The base URL from the provider's docs — OpenAI-compatible ones usually end in /v1."
              />
            ) : (
              <FormattedMessage
                id="settings.providers.baseUrlHint"
                defaultMessage="Leave blank to use the default endpoint. Override for proxies or self-hosted deployments."
              />
            )}
          </p>
        </div>
      )}

      {/* ── Custom model IDs ── */}
      <div className="space-y-2">
        <div className={FIELD_LABEL}>
          <FormattedMessage id="settings.providers.customModels" defaultMessage="Custom model IDs" />
        </div>
        <div className="flex items-center gap-2">
          <Input
            type="text"
            value={newModelId}
            onChange={(e) => setNewModelId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addManualModel()
              }
            }}
            placeholder={intl.formatMessage({
              id: 'settings.providers.customModelsPlaceholder',
              defaultMessage: 'e.g. my-model-v1',
            })}
            className="h-8 flex-1 font-mono"
            spellCheck={false}
          />
          <Button
            size="sm"
            variant="secondary"
            onClick={addManualModel}
            disabled={!newModelId.trim()}
            className="h-8 gap-1.5 shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <FormattedMessage id="common.add" defaultMessage="Add" />
          </Button>
        </div>
        {manualModels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {manualModels.map((id) => (
              <span
                key={id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border/50 bg-muted/30 pl-2.5 pr-1.5 py-1 text-xs font-mono"
              >
                <ModelIcon model={id} provider={provider.id} size={12} />
                <span className="truncate max-w-[220px]">{id}</span>
                <button
                  type="button"
                  onClick={() => removeManualModel(id)}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={intl.formatMessage({
                    id: 'settings.providers.removeModel',
                    defaultMessage: 'Remove model',
                  })}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="settings.providers.customModelsHint"
            defaultMessage="Add model IDs by hand when this provider's API can't list them. Saved IDs appear in the chat model picker."
          />
        </p>
      </div>

      {/* ── Actions ── */}
      <div className="flex flex-col gap-3 pt-1 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => fetchModels()}
            disabled={fetchingModels || !hasCredential}
            className="h-8 gap-1.5"
          >
            {fetchingModels ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <FormattedMessage id="settings.providers.fetchModels" defaultMessage="Fetch models" />
          </Button>
          {modelError && (
            <span className="flex items-center gap-1 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5" /> {modelError}
            </span>
          )}
          {models.length > 0 && !modelError && (
            <span className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.providers.modelsAvailable"
                defaultMessage="{count} models available"
                values={{ count: models.length }}
              />
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 lg:justify-end">
          {savedOk && (
            <span className="flex items-center gap-1 text-xs text-status-ok">
              <Check className="h-3.5 w-3.5" /> <FormattedMessage id="common.saved" defaultMessage="Saved" />
            </span>
          )}
          {saveErr && (
            <span className="flex items-center gap-1 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5" />{' '}
              <FormattedMessage id="settings.providers.failed" defaultMessage="Failed" />
            </span>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => save()}
            disabled={saving || !canSave}
            className="h-8 gap-1.5"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <FormattedMessage id="common.save" defaultMessage="Save" />
          </Button>
        </div>
      </div>

      {/* ── Model list ── */}
      {models.length > 0 && (
        <div className="space-y-2">
          <div className={FIELD_LABEL}>
            <FormattedMessage id="settings.providers.availableModels" defaultMessage="Available models" />
          </div>
          <div className="rounded-xl bg-muted/20 border border-border/60 p-3 max-h-52 overflow-y-auto code-scrollbar">
            <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
              {models.map((m) => (
                <div key={m.id} className="flex items-center gap-2">
                  <ModelIcon model={m.id} provider={provider.id} />
                  <span className="text-xs text-foreground/70 font-mono truncate">{m.id}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Left column item
// ---------------------------------------------------------------------------
function ProviderItem({
  provider,
  state,
  selected,
  onClick,
}: {
  provider: ProviderMeta
  state: ProviderConfigState | undefined
  selected: boolean
  onClick: () => void
}) {
  const label = provider.label || <FormattedMessage id="settings.providers.newCustom" defaultMessage="New provider" />
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          className={cn(
            'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left transition-colors',
            // Below lg the list is a page of its own: nothing stays open beside it.
            selected
              ? 'text-muted-foreground max-lg:hover:bg-row-hover lg:bg-row-selected lg:text-foreground'
              : 'text-muted-foreground hover:bg-row-hover hover:text-foreground',
          )}
        >
          <div className="flex items-center justify-center w-6 h-6 flex-shrink-0">
            <LogoImage logo={provider.logo} className="size-3.5 shrink-0" />
          </div>
          <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-medium break-words">{label}</span>
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full flex-shrink-0',
              state?.enabled ? 'bg-accent-green' : state?.usable ? 'bg-accent-warm' : 'bg-muted-foreground/20',
            )}
          />
          <ChevronRight className="size-4 shrink-0 text-muted-foreground/70 lg:hidden" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-xs whitespace-normal break-words">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------
export function ProvidersTab() {
  const [selectedId, setSelectedId] = useState('anthropic')
  // Below lg the list and the panel can't sit side by side: show one at a time.
  const [mobileDetail, setMobileDetail] = useState(false)
  const previewList = usePageBack(mobileDetail, () => setMobileDetail(false))
  const detail = mobileDetail && !previewList
  const query = useProviderConfigs()
  const { data } = query
  const configs: Record<string, ProviderConfigState> = data?.configs ?? {}
  const providers = useMemo<ProviderMeta[]>(
    () =>
      (data?.providers ?? []).map((provider) => ({
        ...provider,
        logo: providerLogo(provider.logo) ?? endpointLogo,
        placeholder: 'API key…',
      })),
    [data?.providers],
  )
  const [draftName, setDraftName] = useState('')

  if (query.isPending) return <SettingsSkeleton />
  if (!data) return <LoadFailed retry={query.refetch} />

  const customProviders = Object.entries(configs).flatMap(([id, cfg]) =>
    cfg.custom ? [customProviderMeta(id, cfg.custom)] : [],
  )
  const configPriority = (id: string): number => {
    const config = configs[id]
    if (config?.enabled) return 2
    return config &&
      (config.usable || config.hasApiKey || config.baseUrl || config.manualModels?.length || config.custom)
      ? 1
      : 0
  }
  const sortedProviders = [...providers, ...customProviders].sort((a, b) => configPriority(b.id) - configPriority(a.id))
  const newCustom = customProviderMeta(NEW_CUSTOM_ID, { name: '', api: 'openai-completions' })
  const draftRow = { ...newCustom, label: draftName.trim() }
  const selectedProvider =
    (selectedId === NEW_CUSTOM_ID ? newCustom : undefined) ??
    [...providers, ...customProviders].find((p) => p.id === selectedId) ??
    providers[0] ??
    customProviders[0]
  const takenIds = new Set(Object.keys(configs))

  function open(id: string) {
    setSelectedId(id)
    setMobileDetail(true)
  }

  function handleSaved(createdId?: string) {
    if (createdId) setSelectedId(createdId)
  }

  function handleDeleted() {
    setSelectedId(providers[0]?.id ?? 'anthropic')
    setMobileDetail(false)
  }

  return (
    <div className="grid min-h-[520px] gap-4 lg:grid-cols-[256px_minmax(0,1fr)] lg:gap-6">
      {/* Left column */}
      <div
        className={cn(
          'min-h-0 flex-col self-start overflow-hidden lg:flex lg:max-h-[min(640px,70dvh)] lg:border-r lg:border-border/40 lg:pr-4',
          detail ? 'hidden' : 'flex',
        )}
      >
        <p className="heading-section px-2 pb-2 shrink-0">
          <FormattedMessage id="settings.providers.heading" defaultMessage="Providers" />
        </p>

        <div className="min-h-0 overflow-y-auto overscroll-contain pr-1 code-scrollbar">
          <div className="space-y-0.5">
            {sortedProviders.map((p) => (
              <ProviderItem
                key={p.id}
                provider={p}
                state={configs[p.id]}
                selected={p.id === selectedId}
                onClick={() => open(p.id)}
              />
            ))}
          </div>

          <div className="mt-2 space-y-0.5">
            {selectedId === NEW_CUSTOM_ID ? (
              <ProviderItem provider={draftRow} state={undefined} selected onClick={() => open(NEW_CUSTOM_ID)} />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setDraftName('')
                  open(NEW_CUSTOM_ID)
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
              >
                <span className="flex items-center justify-center w-6 h-6 flex-shrink-0">
                  <Plus className="h-3.5 w-3.5" />
                </span>
                <FormattedMessage id="settings.providers.addCustom" defaultMessage="Add provider" />
              </button>
            )}
          </div>
        </div>

        {/* Legend */}
        <div className="mt-4 shrink-0 pt-3 px-2 space-y-1.5 border-t border-border/40">
          {[
            {
              dot: 'bg-accent-green',
              key: 'enabled',
              label: <FormattedMessage id="settings.providers.legendEnabled" defaultMessage="Enabled" />,
            },
            {
              dot: 'bg-accent-warm',
              key: 'configured',
              label: <FormattedMessage id="settings.providers.configured" defaultMessage="Configured" />,
            },
            {
              dot: 'bg-muted-foreground/20',
              key: 'notConfigured',
              label: <FormattedMessage id="settings.providers.legendNotConfigured" defaultMessage="Not configured" />,
            },
          ].map(({ dot, key, label }) => (
            <div key={key} className="flex items-center gap-2 text-[10px] text-muted-foreground">
              <span className={cn('h-1.5 w-1.5 rounded-full flex-shrink-0', dot)} />
              {label}
            </div>
          ))}
        </div>
      </div>

      {/* Right column */}
      <div className={cn('min-w-0 lg:block', detail ? 'block' : 'hidden')}>
        {/* The phone shell's own Back already returns to the list. */}
        <Button
          variant="ghost"
          size="sm"
          className="mb-4 h-7 gap-1.5 -ml-2 text-xs text-muted-foreground hover:text-foreground lg:hidden phone:hidden"
          onClick={() => setMobileDetail(false)}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <FormattedMessage id="settings.tab.providers" defaultMessage="AI providers" />
        </Button>
        {selectedProvider && (
          <ProviderPanel
            key={selectedProvider.id}
            provider={selectedProvider}
            saved={configs[selectedProvider.id]}
            takenIds={takenIds}
            onSaved={handleSaved}
            onDeleted={handleDeleted}
            onNameChange={selectedProvider.id === NEW_CUSTOM_ID ? setDraftName : undefined}
          />
        )}
      </div>
    </div>
  )
}

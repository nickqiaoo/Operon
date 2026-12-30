import { useChatApi } from '@/lib/chat-api-context'
import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { apiOn, useChatNodeId } from './chat-api-context'
import { effortOptionsForModel, type ProviderEffortOption } from './effort-levels'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for the agent providers (`/ai/providers`) and each
 * provider's model / mode / capability catalog (`/ai/providers/:id/models`).
 *
 * Both used to be fetched by every surface that needed them — each open chat
 * tab, the new-tab menu, settings, the cron and canvas pages — with a
 * hand-rolled listener set for invalidation and a module-level promise as a
 * makeshift cache. One cache entry per key now serves all of them: a new tab
 * reads its provider's models synchronously instead of flashing an empty
 * picker, and a settings save refreshes every consumer through
 * `invalidateProviderQueries()`.
 */

export type ProviderSummary = Awaited<ReturnType<typeof api.getProviders>>[number]

type ProviderConfigCategory = 'model' | 'mode' | 'thought_level' | 'service_tier'

export interface ProviderConfigOptionResponse {
  category: ProviderConfigCategory
  currentValue?: string
  options: Array<{
    value: string
    name: string
    description?: string
    providerLogo?: string
    providerLabel?: string
    supportedEffortLevels?: string[]
    defaultEffort?: string
    supportsAutoMode?: boolean
    supportsFastMode?: boolean
    supportsAdaptiveThinking?: boolean
  }>
}

export interface ProviderModelsResponse {
  models?: Array<{
    id?: string
    modelId?: string
    name: string
    providerLogo?: string
    providerLabel?: string
  }>
  currentModelId?: string
  modes?: Array<{ id: string; name: string; description?: string }>
  currentModeId?: string
  serviceTiers?: Array<{ id: string; name: string; description?: string }>
  currentServiceTier?: string
  commands?: Array<{ id: string; name: string; description?: string }>
  skills?: Array<{ name: string; description?: string }>
  slashCommands?: Array<{ name: string; description?: string; type?: 'skill' | 'command' }>
  features?: {
    injection?: boolean
    steerWithdraw?: boolean
    steerSendNow?: boolean
    goal?: boolean
    planMode?: boolean
    dynamicSwitch?: boolean
    contextUsage?: boolean
    sideChat?: boolean
    /** Context and quota live in the Session panel, not over the composer. */
    sessionPanel?: boolean
  }
  configOptions?: ProviderConfigOptionResponse[]
  // Set by the backend SWR cache when the provider's model list isn't ready yet
  // (e.g. copilot's background probe is still running). We poll until it clears.
  modelsPending?: boolean
  modelSource?: 'cached' | 'fallback' | 'unavailable'
  modelAttempts?: number
  modelsRefreshing?: boolean
}

export const providerKeys = {
  all: ['providers'] as const,
  /** `nodeId`: the registry of the machine a remote tab's chat lives on. */
  list: (nodeId?: string) => (nodeId ? (['providers', 'list', nodeId] as const) : (['providers', 'list'] as const)),
  models: (providerId: string, nodeId?: string) =>
    nodeId ? (['providers', 'models', providerId, nodeId] as const) : (['providers', 'models', providerId] as const),
  decisionModels: () => ['providers', 'decision-models'] as const,
  configs: () => ['providers', 'configs'] as const,
  antigravityAuth: () => ['providers', 'antigravity-auth'] as const,
}

// Availability flips when a CLI is installed or a key is saved; the save paths
// invalidate explicitly, so this only bounds how stale a quiet tab can get.
const THIRTY_SECONDS = 30_000

const MODEL_RETRY_MS = [5_000, 15_000, 30_000, 60_000]

function modelPollInterval(providerId: string, data: ProviderModelsResponse | undefined, errors: number) {
  if (errors) return MODEL_RETRY_MS[errors - 1] ?? 300_000
  if (data?.modelsRefreshing) return 2_000
  if (!data?.modelsPending) return false
  const attempts = data.modelAttempts ?? 1
  // Copilot starts its own background process. Check it frequently during startup.
  if (providerId === 'copilot' && attempts <= 15) return 2_000
  return MODEL_RETRY_MS[attempts - 1] ?? 300_000
}

/** Shared by `useProviders` and imperative reads (`queryClient.fetchQuery`). */
export const providersQuery = queryOptions({
  queryKey: providerKeys.list(),
  queryFn: () => api.getProviders(),
  staleTime: THIRTY_SECONDS,
})

/** The providers of one machine (`undefined`: this one). */
export function providersQueryFor(chatNodeId: string | undefined) {
  if (!chatNodeId) return providersQuery
  return queryOptions({
    queryKey: providerKeys.list(chatNodeId),
    queryFn: () => apiOn(chatNodeId).getProviders(),
    staleTime: THIRTY_SECONDS,
  })
}

/**
 * Every registered provider, available or not. Filter at the call site. Inside a
 * tab showing another machine's chat: that machine's providers (the agents the
 * chat can switch to run there).
 */
export function useProviders(options?: { enabled?: boolean }) {
  const chatNodeId = useChatNodeId()
  return useQuery({ ...providersQueryFor(chatNodeId), enabled: options?.enabled })
}

/**
 * One provider's catalog. `nodeId`: on another machine, read through the old
 * delegation route (a remote external agent whose chat is here). `chatNodeId`:
 * on the machine a remote tab's chat lives on, through that machine's own API.
 * Both describe the same machine's catalog, so they share a cache slot.
 */
/** `chatNodeId`: the machine the chat runs on (undefined: this one). */
export function providerModelsQuery(providerId: string, chatNodeId?: string) {
  return queryOptions({
    queryKey: providerKeys.models(providerId, chatNodeId),
    queryFn: () => apiOn(chatNodeId).getProviderModels(providerId),
    staleTime: THIRTY_SECONDS,
    refetchOnReconnect: (query) => (query.state.data?.modelsPending ? 'always' : true),
    refetchInterval: ({ state }) =>
      modelPollInterval(providerId, state.data, state.status === 'error' ? state.errorUpdateCount : 0),
  })
}

/** One provider's model / mode / capability catalog. Disabled until `providerId` is known. */
export function useProviderModels(providerId: string | undefined) {
  const chatNodeId = useChatNodeId()
  return useQuery({
    ...providerModelsQuery(providerId ?? '', chatNodeId),
    enabled: !!providerId,
  })
}

const selectSideChat = (data: ProviderModelsResponse) => data.features?.sideChat === true

/**
 * Whether a provider can branch a session off another (what a side chat is
 * built on), read from its cached model catalog. Never fetches: a capability
 * question is always about an open conversation, and opening one loads its
 * provider's catalog.
 */
export function useProviderSupportsSideChat(providerId: string | undefined): boolean {
  const chatNodeId = useChatNodeId()
  const { data } = useQuery({
    ...providerModelsQuery(providerId ?? '', chatNodeId),
    enabled: false,
    select: selectSideChat,
  })
  return !!providerId && data === true
}

/** Non-reactive read of the same, for event handlers and store code. */
export function providerSupportsSideChat(providerId: string | undefined, chatNodeId?: string): boolean {
  if (providerId == null) return false
  return (
    queryClient.getQueryData<ProviderModelsResponse>(providerKeys.models(providerId, chatNodeId))?.features
      ?.sideChat === true
  )
}

/**
 * The name a picker shows for `modelId`, read from the provider's catalog the
 * way the composer reads it: the model option's name, else the models list.
 * An unknown id falls back to itself, and no specific model ("" or "default")
 * to undefined. Display only: the id a request sends never changes.
 */
export function modelDisplayName(
  data: ProviderModelsResponse | undefined,
  modelId: string | null | undefined,
): string | undefined {
  if (!modelId || modelId === 'default') return undefined
  const option = data?.configOptions?.find((c) => c.category === 'model')?.options?.find((o) => o.value === modelId)
  const listed = data?.models?.find((m) => (m.id ?? m.modelId) === modelId)
  return option?.name || listed?.name || modelId
}

/** `modelDisplayName` for a model on `nodeId`'s machine (undefined: this one), from the cached catalog. */
export function useModelDisplayName(
  providerId: string | null | undefined,
  modelId: string | null | undefined,
  nodeId?: string,
) {
  const { data } = useQuery({
    ...providerModelsQuery(providerId ?? '', nodeId),
    enabled: !!providerId && !!modelId && modelId !== 'default',
  })
  return modelDisplayName(data, modelId)
}

export interface ProviderModelOption {
  modelId: string
  name: string
}

/**
 * The flat `models` list (id + name) the simple pickers show — settings seats,
 * spec seats. Null while loading, empty when the fetch failed or there is no
 * provider. Reads the same cache entry as `useProviderModels`.
 */
export function useProviderModelOptions(providerId: string | undefined): ProviderModelOption[] | null {
  const { data, isError } = useProviderModels(providerId)
  return useMemo(() => {
    if (!providerId || (isError && !data)) return providerId ? [] : null
    if (!data) return null
    return (data.models ?? []).flatMap((m) => (m.modelId ? [{ modelId: m.modelId, name: m.name }] : []))
  }, [providerId, data, isError])
}

/**
 * Decision models the configured providers can run, offered only for Auto review. Null while
 * loading, empty when the fetch failed. Keyed under providers so a provider save refreshes it.
 */
export function useDecisionModelOptions(): ProviderModelOption[] | null {
  const api = useChatApi()
  const { data, isError } = useQuery({
    queryKey: providerKeys.decisionModels(),
    queryFn: () => api.autoReviewDecisionModels(),
    staleTime: THIRTY_SECONDS,
  })
  return isError ? [] : (data?.models ?? null)
}

const NO_EFFORT_OPTIONS: ProviderEffortOption[] = []

/**
 * The effort levels a settings picker offers for a model. Empty until a model is picked, or when
 * the model has none. Reads the same cache entry as `useProviderModels`.
 */
export function useProviderEffortOptions(
  providerId: string | undefined,
  modelId: string | undefined,
): ProviderEffortOption[] {
  const { data } = useProviderModels(providerId)
  return useMemo(() => {
    if (!data || !modelId) return NO_EFFORT_OPTIONS
    const levels = data.configOptions?.find((c) => c.category === 'thought_level')?.options ?? []
    const model = data.configOptions?.find((c) => c.category === 'model')?.options.find((o) => o.value === modelId)
    return effortOptionsForModel(
      levels.map((o) => ({ value: o.value, label: o.name })),
      model?.supportedEffortLevels,
    )
  }, [data, modelId])
}

/** The model providers Settings can set up, and what is saved for each. */
export function useProviderConfigs() {
  const api = useChatApi()
  return useQuery({ queryKey: providerKeys.configs(), queryFn: () => api.providerConfigGetAll() })
}

/** Antigravity's sign-in state. Always re-read on mount: the `agy` CLI shares it and can change it. */
export function useAntigravityAuthStatus() {
  const api = useChatApi()
  return useQuery({
    queryKey: providerKeys.antigravityAuth(),
    queryFn: () => api.antigravityAuthStatus(),
    staleTime: 0,
  })
}

/**
 * Call whenever provider configs are saved, toggled or deleted: refreshes the
 * provider list and every provider's model catalog for all mounted consumers.
 */
export function invalidateProviderQueries(client = queryClient) {
  return client.invalidateQueries({ queryKey: providerKeys.all })
}

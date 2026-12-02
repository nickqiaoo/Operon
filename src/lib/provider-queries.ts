import { useMemo } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { apiOn, useChatNodeId } from './chat-api-context'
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
    goal?: boolean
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
}

export const providerKeys = {
  all: ['providers'] as const,
  /** `nodeId`: the registry of the machine a remote tab's chat lives on. */
  list: (nodeId?: string) => nodeId ? ['providers', 'list', nodeId] as const : ['providers', 'list'] as const,
  models: (providerId: string, nodeId?: string) =>
    nodeId ? ['providers', 'models', providerId, nodeId] as const : ['providers', 'models', providerId] as const,
  decisionModels: () => ['providers', 'decision-models'] as const,
  configs: () => ['providers', 'configs'] as const,
  antigravityAuth: () => ['providers', 'antigravity-auth'] as const,
}

// Availability flips when a CLI is installed or a key is saved; the save paths
// invalidate explicitly, so this only bounds how stale a quiet tab can get.
const THIRTY_SECONDS = 30_000

// How the frontend backs off while a provider is still warming up. copilot's
// probe takes ~10-20s, so ~15 tries at 2s covers the cold-start window.
const MODELS_PENDING_POLL_MS = 2_000
const MODELS_PENDING_MAX_ATTEMPTS = 15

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
    queryFn: async () => (await apiOn(chatNodeId).getProviderModels(providerId)) as ProviderModelsResponse,
    staleTime: THIRTY_SECONDS,
    refetchInterval: (query) => {
      const data = query.state.data
      const stillWarming =
        data?.modelsPending === true &&
        !data.configOptions?.some((c) => c.category === 'model' && c.options.length > 0) &&
        !data.models?.length
      return stillWarming && query.state.dataUpdateCount <= MODELS_PENDING_MAX_ATTEMPTS
        ? MODELS_PENDING_POLL_MS
        : false
    },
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
  const { data } = useQuery({ ...providerModelsQuery(providerId ?? '', chatNodeId), enabled: false, select: selectSideChat })
  return !!providerId && data === true
}

/** Non-reactive read of the same, for event handlers and store code. */
export function providerSupportsSideChat(providerId: string | undefined, chatNodeId?: string): boolean {
  if (providerId == null) return false
  return queryClient.getQueryData<ProviderModelsResponse>(providerKeys.models(providerId, chatNodeId))?.features?.sideChat === true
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
    if (!providerId || isError) return providerId ? [] : null
    if (!data) return null
    return (data.models ?? []).flatMap((m) => (m.modelId ? [{ modelId: m.modelId, name: m.name }] : []))
  }, [providerId, data, isError])
}

/**
 * Decision models the configured providers can run, offered only for Auto review. Null while
 * loading, empty when the fetch failed. Keyed under providers so a provider save refreshes it.
 */
export function useDecisionModelOptions(): ProviderModelOption[] | null {
  const { data, isError } = useQuery({
    queryKey: providerKeys.decisionModels(),
    queryFn: () => api.autoReviewDecisionModels(),
    staleTime: THIRTY_SECONDS,
  })
  return isError ? [] : (data?.models ?? null)
}

export interface ProviderEffortOption {
  value: string
  label: string
}

/** Which of a provider's effort levels a model offers. Pure: the chat composer and the settings pickers share it. */
export function effortOptionsForModel(
  all: ProviderEffortOption[],
  modelId: string | undefined,
  supported: string[] | undefined,
): ProviderEffortOption[] {
  // Prefer the per-model effort list when the provider advertises it.
  if (supported) return all.filter((o) => supported.includes(o.value))
  // Fallback heuristic for providers without per-model capability data.
  const id = modelId?.toLowerCase() ?? ''
  if (id.includes('haiku')) return []
  if (!id.includes('opus')) return all.filter((o) => o.value !== 'xhigh' && o.value !== 'max')
  return all
}

const NO_EFFORT_OPTIONS: ProviderEffortOption[] = []

/**
 * The effort levels a settings picker offers for a model. Empty until a model is picked, or when
 * the model has none. Reads the same cache entry as `useProviderModels`.
 */
export function useProviderEffortOptions(providerId: string | undefined, modelId: string | undefined): ProviderEffortOption[] {
  const { data } = useProviderModels(providerId)
  return useMemo(() => {
    if (!data || !modelId) return NO_EFFORT_OPTIONS
    const levels = data.configOptions?.find((c) => c.category === 'thought_level')?.options ?? []
    const model = data.configOptions?.find((c) => c.category === 'model')?.options.find((o) => o.value === modelId)
    return effortOptionsForModel(levels.map((o) => ({ value: o.value, label: o.name })), modelId, model?.supportedEffortLevels)
  }, [data, modelId])
}

/** The model providers Settings can set up, and what is saved for each. */
export function useProviderConfigs() {
  return useQuery({ queryKey: providerKeys.configs(), queryFn: () => api.providerConfigGetAll() })
}

/** Antigravity's local sign-in state. Always re-read on mount: a chat can sign in too. */
export function useAntigravityAuthStatus() {
  return useQuery({ queryKey: providerKeys.antigravityAuth(), queryFn: () => api.antigravityAuthStatus(), staleTime: 0 })
}

/**
 * Call whenever provider configs are saved, toggled or deleted: refreshes the
 * provider list and every provider's model catalog for all mounted consumers.
 */
export function invalidateProviderQueries() {
  return queryClient.invalidateQueries({ queryKey: providerKeys.all })
}

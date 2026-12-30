import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { effortOptionsForModel } from '@/lib/effort-levels'
import { useQueryClient } from '@tanstack/react-query'
import { apiOn, useChatNodeId } from '@/lib/chat-api-context'
import { providerKeys, useProviderModels, type ProviderModelsResponse } from '@/lib/provider-queries'

export interface DynamicModel {
  id: string
  label: string
  providerId: string
  /** Send-to placeholder when this provider has no model catalog. */
  providerOnly?: boolean
  provider: string
  group: string
  hasThinking: boolean
  supportedEffortLevels?: string[]
  defaultEffort?: string
  supportsAutoMode?: boolean
  supportsFastMode?: boolean
  supportsAdaptiveThinking?: boolean
}

export interface ProviderCommand {
  id: string
  name: string
  description?: string
}

export interface ProviderSkillInfo {
  name: string
  description: string
}

export interface SlashCommandItem {
  name: string
  description: string
  type: 'skill' | 'command'
}

interface ProviderConfig {
  modes: { value: string; label: string; description?: string }[]
  defaultMode: string
  serviceTiers: { value: string; label: string; description?: string }[]
  defaultServiceTier: string
  thinkingEfforts: { value: string; label: string }[]
  commands: ProviderCommand[]
  skills: ProviderSkillInfo[]
  slashCommands: SlashCommandItem[]
  supportsInjection: boolean
  supportsSteerWithdraw: boolean
  supportsSteerSendNow: boolean
  supportsGoal: boolean
  supportsPlanMode: boolean
  /** Provider can switch model / mode on a live session, so the pickers stay usable mid-turn. */
  supportsDynamicSwitch: boolean
  /** Provider reports a per-category context-window breakdown for the usage panel. */
  supportsContextUsage: boolean
  /** Provider declares a Session panel (`features.sessionPanel`; every ACP agent). */
  supportsSessionPanel: boolean
}

export interface InitialModelOptions {
  preserveModel?: boolean
  modeId?: string
  serviceTier?: string
}

/**
 * Merge skills that share a colon-delimited prefix into a single entry.
 * e.g. "build-ios-apps:ios-debugger-agent" and "build-ios-apps:swiftui-liquid-glass"
 * become one entry named "build-ios-apps".
 */
export function dedupeByPrefix<T extends { name: string; type?: 'skill' | 'command' }>(items: T[]): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    // Command namespaces (e.g. MCP prompts) are part of their executable name.
    const colonIdx = item.type === 'command' ? -1 : item.name.indexOf(':')
    const key = colonIdx !== -1 ? item.name.slice(0, colonIdx) : item.name
    if (seen.has(key)) continue
    seen.add(key)
    if (colonIdx !== -1) {
      result.push({ ...item, name: key })
    } else {
      result.push(item)
    }
  }
  return result
}

interface ProviderCatalog {
  models: DynamicModel[]
  config: ProviderConfig
}

const EMPTY_MODELS_RESPONSE: ProviderModelsResponse = {}
// Stable identities: `availableModels` feeds effect deps and memoized rows.
const NO_MODELS: DynamicModel[] = []
const NO_SLASH_COMMANDS: SlashCommandItem[] = []
const NO_CONFIGS: Record<string, ProviderConfig> = {}

/** Turns the raw `/ai/providers/:id/models` payload into what the pickers render. Pure. */
function deriveProviderCatalog(providerId: string, data: ProviderModelsResponse): ProviderCatalog {
  const modelConfigOpt = data.configOptions?.find((c) => c.category === 'model')
  const effortConfig = data.configOptions?.find((c) => c.category === 'thought_level')
  const modeConfigOpt = data.configOptions?.find((c) => c.category === 'mode')
  const serviceTierConfigOpt = data.configOptions?.find((c) => c.category === 'service_tier')

  const modes = modeConfigOpt?.options?.length
    ? modeConfigOpt.options.map((o) => ({ value: o.value, label: o.name, description: o.description }))
    : data.modes?.length
      ? data.modes.map((m) => ({ value: m.id, label: m.name, description: m.description }))
      : []
  const serviceTiers = serviceTierConfigOpt?.options?.length
    ? serviceTierConfigOpt.options.map((o) => ({ value: o.value, label: o.name, description: o.description }))
    : data.serviceTiers?.length
      ? data.serviceTiers.map((tier) => ({ value: tier.id, label: tier.name, description: tier.description }))
      : []

  const config: ProviderConfig = {
    modes,
    defaultMode: modeConfigOpt?.currentValue ?? data.currentModeId ?? '',
    serviceTiers,
    defaultServiceTier: serviceTierConfigOpt?.currentValue ?? data.currentServiceTier ?? '',
    thinkingEfforts: effortConfig?.options?.map((o) => ({ value: o.value, label: o.name })) ?? [],
    commands: (data.commands ?? []).map((c) => ({ id: c.id, name: c.name, description: c.description })),
    skills: dedupeByPrefix((data.skills ?? []).map((s) => ({ name: s.name, description: s.description ?? '' }))),
    slashCommands: dedupeByPrefix(
      (data.slashCommands ?? []).map((s) => ({
        name: s.name,
        description: s.description ?? '',
        type: s.type ?? 'skill',
      })),
    ),
    supportsInjection: data.features?.injection === true,
    supportsSteerWithdraw: data.features?.steerWithdraw === true,
    supportsSteerSendNow: data.features?.steerSendNow === true,
    supportsGoal: data.features?.goal === true,
    supportsPlanMode: data.features?.planMode === true,
    supportsDynamicSwitch: data.features?.dynamicSwitch === true,
    supportsContextUsage: data.features?.contextUsage === true,
    supportsSessionPanel: data.features?.sessionPanel === true,
  }

  // provider info comes back from the models endpoint in each option
  const providerLogo = modelConfigOpt?.options?.[0]?.providerLogo ?? providerId
  const providerLabel = modelConfigOpt?.options?.[0]?.providerLabel ?? providerId

  const models: DynamicModel[] = []
  if (modelConfigOpt?.options?.length) {
    for (const opt of modelConfigOpt.options) {
      models.push({
        id: opt.value,
        label: opt.name,
        providerId,
        provider: opt.providerLogo ?? providerLogo,
        group: opt.providerLabel ?? providerLabel,
        hasThinking: !!opt.supportedEffortLevels?.length,
        supportedEffortLevels: opt.supportedEffortLevels,
        defaultEffort: opt.defaultEffort,
        supportsAutoMode: opt.supportsAutoMode,
        supportsFastMode: opt.supportsFastMode,
        supportsAdaptiveThinking: opt.supportsAdaptiveThinking,
      })
    }
  } else if (data.models?.length) {
    for (const m of data.models) {
      const modelId = m.id ?? m.modelId
      if (!modelId) continue
      models.push({
        id: modelId,
        label: m.name,
        providerId,
        provider: m.providerLogo ?? providerLogo,
        group: m.providerLabel ?? providerLabel,
        hasThinking: false,
      })
    }
  }

  return { models, config }
}

export function useModelManagement(initialModel: string, providerId?: string, initialOptions?: InitialModelOptions) {
  const [model, setModelState] = useState(initialModel)
  const [currentModes, setCurrentModes] = useState<Record<string, string>>({})
  const [currentServiceTiers, setCurrentServiceTiers] = useState<Record<string, string>>({})

  // Served from the shared query cache: every tab on the same provider reads
  // one entry, a settings save refreshes them all (`invalidateProviderQueries`),
  // and the copilot warm-up poll lives in the query's `refetchInterval`.
  const modelsQuery = useProviderModels(providerId)
  const client = useQueryClient()
  const nodeId = useChatNodeId()
  const refreshModels = useCallback(() => {
    if (!providerId) return
    void client
      .fetchQuery({
        queryKey: providerKeys.models(providerId, nodeId),
        queryFn: () => apiOn(nodeId).getProviderModels(providerId, true),
        staleTime: 0,
        retry: false,
      })
      .catch(() => {
        /* The shared query exposes the error to the picker. */
      })
  }, [client, nodeId, providerId])
  const { data: modelsData, refetch: refetchModels } = modelsQuery
  // `refetch` ignores `enabled`: never fire it without a provider.
  const refetch = useCallback(() => {
    if (providerId) void refetchModels()
  }, [providerId, refetchModels])

  const catalog = useMemo(
    () => (providerId ? deriveProviderCatalog(providerId, modelsData ?? EMPTY_MODELS_RESPONSE) : null),
    [providerId, modelsData],
  )
  const availableModels = catalog?.models ?? NO_MODELS
  // A pending catalog can be empty, static or cached. Saved selections must not be
  // checked against this stand-in catalog: with no model picked there is no
  // effort list, and the mode list may be the bare default, so a
  // remembered choice read as invalid and was replaced for good.
  const catalogPending = !modelsData || modelsData.modelsPending === true
  const providerConfigs = useMemo(
    () => (providerId && catalog ? { [providerId]: catalog.config } : NO_CONFIGS),
    [providerId, catalog],
  )

  // Seed the mode / service-tier selection from the conversation's saved
  // options, falling back to the provider's default. Reseeds wholesale when the
  // provider or saved options change; otherwise only fills a provider that has
  // no selection yet (the list was still warming up), so a background refetch
  // never overwrites what the user picked.
  const seededFor = useRef<string | null>(null)
  useEffect(() => {
    if (!providerId || !catalog || catalogPending) return
    const initialMode = initialOptions?.modeId
    const initialServiceTier = initialOptions?.serviceTier
    const { modes, defaultMode, serviceTiers, defaultServiceTier } = catalog.config
    const resolvedMode = initialMode && modes.some((mode) => mode.value === initialMode) ? initialMode : defaultMode
    const resolvedServiceTier =
      initialServiceTier && serviceTiers.some((tier) => tier.value === initialServiceTier)
        ? initialServiceTier
        : defaultServiceTier

    const key = `${providerId}\u0000${initialMode ?? ''}\u0000${initialServiceTier ?? ''}`
    const reseed = seededFor.current !== key
    seededFor.current = key
    const seed = (resolved: string) => (prev: Record<string, string>) => {
      if (reseed) return resolved ? { [providerId]: resolved } : {}
      return providerId in prev || !resolved ? prev : { ...prev, [providerId]: resolved }
    }
    setCurrentModes(seed(resolvedMode))
    setCurrentServiceTiers(seed(resolvedServiceTier))
  }, [providerId, catalog, catalogPending, initialOptions?.modeId, initialOptions?.serviceTier])

  // Auto-select first available model when the list changes
  useEffect(() => {
    if (
      availableModels.length > 0 &&
      (!model || (!catalogPending && !initialOptions?.preserveModel && !availableModels.find((m) => m.id === model)))
    ) {
      setModelState(availableModels[0].id)
    }
  }, [availableModels, model, initialOptions?.preserveModel, catalogPending])

  // A server-owned chat may use a valid model absent from a short UI catalog.
  // Keep its actual model visible instead of labeling it as the first entry.
  // Memoized: this reaches every message row as `availableModels`, so a fresh
  // array per render re-rendered a sub-agent's whole transcript on each token.
  const preserveModel = initialOptions?.preserveModel || catalogPending
  const visibleModels = useMemo<DynamicModel[]>(
    () =>
      preserveModel && model && !availableModels.some((item) => item.id === model)
        ? [
            {
              id: model,
              label: model === 'default' ? 'Default' : model,
              providerId: providerId ?? '',
              provider: providerId ?? '',
              group: providerId ?? '',
              hasThinking: false,
            },
            ...availableModels,
          ]
        : availableModels,
    [preserveModel, model, availableModels, providerId],
  )
  const selectedModel = visibleModels.find((item) => item.id === model) ?? visibleModels[0]
  const currentProviderId = selectedModel?.providerId

  // When the selected model doesn't support 'auto' / fast mode, drop those
  // selections so we never send an unsupported config (e.g. switching to Haiku).
  useEffect(() => {
    if (!currentProviderId) return
    if (selectedModel?.supportsAutoMode === false && currentModes[currentProviderId] === 'auto') {
      setCurrentModes((prev) => ({ ...prev, [currentProviderId]: 'default' }))
    }
  }, [currentProviderId, selectedModel?.supportsAutoMode, currentModes])

  useEffect(() => {
    if (!currentProviderId) return
    if (selectedModel?.supportsFastMode === false && currentServiceTiers[currentProviderId] === 'fast') {
      setCurrentServiceTiers((prev) => ({ ...prev, [currentProviderId]: '' }))
    }
  }, [currentProviderId, selectedModel?.supportsFastMode, currentServiceTiers])
  const currentProviderConfig = currentProviderId ? providerConfigs[currentProviderId] : undefined
  const modeOptions = useMemo(() => {
    const all = currentProviderConfig?.modes ?? []
    // Hide 'auto' on models that don't support it (capability advertised by init).
    if (selectedModel?.supportsAutoMode === false) return all.filter((o) => o.value !== 'auto')
    return all
  }, [currentProviderConfig?.modes, selectedModel?.supportsAutoMode])
  const currentMode = currentProviderId ? (currentModes[currentProviderId] ?? '') : ''
  const serviceTierOptions = useMemo(() => {
    const all = currentProviderConfig?.serviceTiers ?? []
    // Hide the Fast toggle on models that don't support fast mode.
    if (selectedModel?.supportsFastMode === false) return all.filter((o) => o.value !== 'fast')
    return all
  }, [currentProviderConfig?.serviceTiers, selectedModel?.supportsFastMode])
  const currentServiceTier = currentProviderId ? (currentServiceTiers[currentProviderId] ?? '') : ''
  const thinkingEffortOptions = useMemo(
    () => effortOptionsForModel(currentProviderConfig?.thinkingEfforts ?? [], selectedModel?.supportedEffortLevels),
    [currentProviderConfig?.thinkingEfforts, selectedModel?.supportedEffortLevels],
  )
  // What a saved effort may be checked against. Undefined while the list loads, and for a model
  // that isn't in it: there the saved effort is all there is to go by.
  const modelListed = availableModels.some((item) => item.id === selectedModel?.id)
  const thinkingEffortValues = useMemo(
    () => (catalogPending || !modelListed ? undefined : thinkingEffortOptions.map((option) => option.value)),
    [catalogPending, modelListed, thinkingEffortOptions],
  )
  const setModel = useCallback((newModel: string) => {
    setModelState(newModel)
  }, [])

  const setMode = useCallback(
    (nextMode: string) => {
      if (!currentProviderId) return
      setCurrentModes((prev) => ({ ...prev, [currentProviderId]: nextMode }))
    },
    [currentProviderId],
  )

  const setServiceTier = useCallback(
    (nextServiceTier: string) => {
      if (!currentProviderId) return
      setCurrentServiceTiers((prev) => ({ ...prev, [currentProviderId]: nextServiceTier }))
    },
    [currentProviderId],
  )

  const toggleFastMode = useCallback(() => {
    if (!currentProviderId) return
    if (!serviceTierOptions.some((option) => option.value === 'fast')) return

    const fallbackServiceTier = serviceTierOptions.find((option) => option.value !== 'fast')?.value ?? ''
    const nextServiceTier = currentServiceTier === 'fast' ? fallbackServiceTier : 'fast'
    setCurrentServiceTiers((prev) => ({ ...prev, [currentProviderId]: nextServiceTier }))
  }, [currentProviderId, currentServiceTier, serviceTierOptions])

  const modelsLoading = !!providerId && modelsQuery.isPending
  const modelsFailed = modelsQuery.isLoadingError
  const refreshing = modelsQuery.isFetching || (!modelsQuery.isError && !!modelsData?.modelsRefreshing)
  const modelSource =
    modelsData?.modelSource ?? (modelsQuery.isError ? (modelsData ? 'cached' : 'unavailable') : undefined)
  const modelRefresh = useMemo(
    () => (providerId ? { refresh: refreshModels, busy: refreshing, source: modelSource } : undefined),
    [providerId, refreshModels, refreshing, modelSource],
  )

  // The same object until something in it changes: a chat hands it whole to its
  // memoized parts, and renders again for every piece of a streaming reply.
  return useMemo(
    () => ({
      model,
      setModel,
      availableModels: visibleModels,
      selectedModel,
      currentProviderConfig,
      modeOptions,
      currentMode,
      serviceTierOptions,
      currentServiceTier,
      thinkingEffortOptions,
      thinkingEffortValues,
      catalogPending,
      modelsLoading,
      modelsFailed,
      modelRefresh,
      setMode,
      setServiceTier,
      toggleFastMode,
      slashCommands: currentProviderConfig?.slashCommands ?? NO_SLASH_COMMANDS,
      supportsInjection: currentProviderConfig?.supportsInjection ?? false,
      supportsSteerWithdraw: currentProviderConfig?.supportsSteerWithdraw ?? false,
      supportsSteerSendNow: currentProviderConfig?.supportsSteerSendNow ?? false,
      supportsGoal: currentProviderConfig?.supportsGoal ?? false,
      supportsDynamicSwitch: currentProviderConfig?.supportsDynamicSwitch ?? false,
      supportsContextUsage: currentProviderConfig?.supportsContextUsage ?? false,
      supportsSessionPanel: currentProviderConfig?.supportsSessionPanel ?? false,
      refetch,
    }),
    [
      model,
      setModel,
      visibleModels,
      selectedModel,
      currentProviderConfig,
      modeOptions,
      currentMode,
      serviceTierOptions,
      currentServiceTier,
      thinkingEffortOptions,
      thinkingEffortValues,
      catalogPending,
      modelsLoading,
      modelsFailed,
      modelRefresh,
      setMode,
      setServiceTier,
      toggleFastMode,
      refetch,
    ],
  )
}

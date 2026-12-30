import { readModelMenu, saveModelMenu } from './provider-models-snapshot.js'
import { buildProviderModelsResult, type ProviderModelsResult } from './provider-config.js'
import { getProviderBaseDescriptor, getProviderDescriptorPatch } from './helpers.js'

interface ProviderModelsRefresh {
  generation: number
  promise: Promise<void>
}

const FRESH_MS = 60_000

const cache = new Map<string, ProviderModelsResult>()
const inflight = new Map<string, ProviderModelsRefresh>()
const generations = new Map<string, number>()

const getGeneration = (providerId: string): number => generations.get(providerId) ?? 0

async function fetchAndStore(providerId: string, generation: number, force: boolean): Promise<void> {
  let previous = cache.get(providerId)
  if (!previous) {
    const saved = readModelMenu(providerId)
    if (saved) {
      previous = buildProviderModelsResult(undefined)
      previous.modelsPending = true
      previous.modelSource = 'cached'
      applyMenu(previous, saved)
      cache.set(providerId, previous)
    }
  }
  let result: ProviderModelsResult
  try {
    result = buildProviderModelsResult(await getProviderBaseDescriptor(providerId, force))
  } catch (error) {
    if (!previous) throw error
    console.warn(`[AI] Failed to refresh models for ${providerId}:`, error)
    result = { ...previous, modelsPending: true }
  }
  if (getGeneration(providerId) !== generation) return

  if (result.modelsPending) {
    const attempts = (previous?.modelAttempts ?? 0) + 1
    const saved =
      previous && (!previous.modelsPending || previous.modelSource === 'cached')
        ? previous.configOptions.find((option) => option.category === 'model')
        : undefined
    if (saved) applyMenu(result, saved)
    result.modelSource = saved ? 'cached' : result.models.length ? 'fallback' : 'unavailable'
    result.modelAttempts = attempts
  } else if (result.models.length) {
    saveModelMenu(
      providerId,
      result.configOptions.find((option) => option.category === 'model'),
    )
  }

  cache.set(providerId, result)
}

function applyMenu(result: ProviderModelsResult, saved: ProviderModelsResult['configOptions'][number]) {
  result.models = saved.options.map(({ value, name, description, providerId }) => ({
    modelId: value,
    name,
    description,
    providerId,
  }))
  result.configOptions = [saved, ...result.configOptions.filter((option) => option.category !== 'model')]
  result.currentModelId = saved.currentValue ?? saved.options[0].value
}

function refreshProviderModels(providerId: string, force = false): Promise<void> {
  const generation = getGeneration(providerId)
  const current = inflight.get(providerId)
  if (current?.generation === generation) return current.promise

  const refresh = fetchAndStore(providerId, generation, force).finally(() => {
    if (inflight.get(providerId)?.promise === refresh) {
      inflight.delete(providerId)
    }
  })
  inflight.set(providerId, { generation, promise: refresh })
  return refresh
}

function withDynamicState(providerId: string, base: ProviderModelsResult): ProviderModelsResult {
  const patch = getProviderDescriptorPatch(providerId)
  if (!patch) return base

  // A session only knows its own model's levels: they fill in that model where the catalog says
  // nothing, and never narrow the shared list, which would hide the other models' levels.
  const levels = patch.thinkingLevels?.map((level) => ({ value: level.id, name: level.name }))
  const listed = base.configOptions.find((option) => option.category === 'thought_level')?.options ?? []
  const effortsPerModel = base.configOptions.some(
    (option) => option.category === 'model' && option.options.some((model) => model.supportedEffortLevels),
  )
  const shared =
    levels && effortsPerModel
      ? [...listed, ...levels.filter((level) => !listed.some((item) => item.value === level.value))]
      : levels
  const options =
    shared === undefined
      ? base.configOptions
      : [
          ...base.configOptions.filter((option) => option.category !== 'thought_level'),
          ...(shared.length > 0
            ? [
                {
                  category: 'thought_level' as const,
                  currentValue: patch.currentThinkingLevel,
                  options: shared,
                },
              ]
            : []),
        ]
  const configOptions = options.map((option) => {
    if (option.category === 'model' && patch.currentModelId !== undefined) {
      return {
        ...option,
        currentValue: patch.currentModelId,
        options: option.options.map((model) =>
          levels && model.value === patch.currentModelId && !model.supportedEffortLevels
            ? { ...model, supportedEffortLevels: levels.map((level) => level.value) }
            : model,
        ),
      }
    }
    if (option.category === 'mode' && patch.currentModeId !== undefined) {
      return { ...option, currentValue: patch.currentModeId }
    }
    if (option.category === 'thought_level' && patch.currentThinkingLevel !== undefined) {
      return { ...option, currentValue: patch.currentThinkingLevel }
    }
    if (option.category === 'service_tier' && patch.currentServiceTier !== undefined) {
      return { ...option, currentValue: patch.currentServiceTier }
    }
    return option
  })

  return {
    ...base,
    ...(patch.currentModelId !== undefined ? { currentModelId: patch.currentModelId } : {}),
    ...(patch.currentModeId !== undefined ? { currentModeId: patch.currentModeId } : {}),
    ...(patch.currentServiceTier !== undefined ? { currentServiceTier: patch.currentServiceTier } : {}),
    ...(patch.slashCommands !== undefined ? { slashCommands: patch.slashCommands } : {}),
    configOptions,
  }
}

export function peekProviderModels(providerId: string) {
  const entry = cache.get(providerId)
  return entry && !entry.modelsPending ? withDynamicState(providerId, entry) : undefined
}

export async function getProviderModelsCached(providerId: string, force = false): Promise<ProviderModelsResult> {
  const entry = cache.get(providerId)
  if (entry && !force && !entry.modelsPending) {
    const result = withDynamicState(providerId, entry)
    if (Date.now() - entry.fetchedAt <= FRESH_MS) return result
    void refreshProviderModels(providerId).catch((error) => console.warn('[AI] Model refresh failed', error))
    return { ...result, modelsRefreshing: true }
  }

  // Await retries so the client receives the recovered list on this request.
  const refresh = refreshProviderModels(providerId, force)
  const snapshot = cache.get(providerId)
  if (!force && snapshot?.modelSource === 'cached' && !snapshot.modelAttempts) {
    // Serve the persisted list immediately while the first probe runs.
    void refresh.catch((error) => console.warn('[AI] Model refresh failed', error))
    return { ...withDynamicState(providerId, snapshot), modelsRefreshing: true }
  }
  await refresh
  const fresh = cache.get(providerId)
  if (!fresh) {
    // The provider may have been invalidated while its cold request was in
    // flight. Retry against the new generation instead of returning stale data.
    return getProviderModelsCached(providerId)
  }
  return withDynamicState(providerId, fresh)
}

export async function warmAllProviders(providerIds: string[]): Promise<void> {
  await Promise.allSettled(providerIds.map((providerId) => refreshProviderModels(providerId)))
}

export function invalidateProviderModels(providerId?: string): void {
  if (providerId) {
    generations.set(providerId, getGeneration(providerId) + 1)
    cache.delete(providerId)
    saveModelMenu(providerId)
    return
  }

  const providerIds = new Set([...cache.keys(), ...inflight.keys()])
  for (const id of providerIds) {
    generations.set(id, getGeneration(id) + 1)
  }
  cache.clear()
}

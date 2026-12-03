import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { Model } from '../../types.js'
import { RuntimeInjectionUnavailableError } from '../../types.js'
import type { AcpDiscoveryContext, AcpModelDiscovery, AcpProviderConfig, AcpSteering, AcpUsage } from '../acp/index.js'

/**
 * Grok's own current model, as advertised by the `initialize` handshake.
 *
 * Keep it in step with what the agent actually offers: the shared ACP session
 * only calls `setSessionModel` when the selection differs from this constant, so
 * a stale value costs a redundant call, and the fallback list below would name a
 * model that no longer exists whenever the probe fails.
 */
export const GROK_DEFAULT_MODEL_ID = 'grok-4.6'

const GROK_FALLBACK_MODELS: Model[] = [
  {
    id: GROK_DEFAULT_MODEL_ID,
    name: 'Grok 4.6',
    description: "SpaceXAI's frontier coding model",
    providerId: 'grok',
    providerLabel: 'Grok',
    providerLogo: 'grok',
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Read Grok's advertised models from the `initialize` response `_meta.modelState`. */
function extractGrokModels(ctx: AcpDiscoveryContext, preferredModelId?: string): AcpModelDiscovery {
  const initialize = ctx.initialize
  const modelState = ctx.session?.models ?? (isRecord(initialize?._meta) ? initialize._meta.modelState : undefined)
  const available = isRecord(modelState) && Array.isArray(modelState.availableModels)
    ? modelState.availableModels
    : []

  const models: Model[] = available
    .map((entry): Model | null => {
      if (!isRecord(entry) || typeof entry.modelId !== 'string') return null
      // Grok advertises the window per model on the entry's own `_meta`
      // (a few hundred K, varying by model).
      const entryMeta = isRecord(entry._meta) ? entry._meta : undefined
      const contextWindow = num(entryMeta?.totalContextTokens)
      const efforts = Array.isArray(entryMeta?.reasoningEfforts)
        ? entryMeta.reasoningEfforts.filter(isRecord).map((effort) => effort.value).filter(
            (value): value is string => typeof value === 'string',
          )
        : undefined
      return {
        id: entry.modelId,
        name: typeof entry.name === 'string' ? entry.name : entry.modelId,
        description: typeof entry.description === 'string' ? entry.description : undefined,
        providerId: 'grok',
        providerLabel: 'Grok',
        providerLogo: 'grok',
        ...(efforts ? { supportedEffortLevels: efforts } : {}),
        ...(contextWindow > 0 ? { contextWindow } : {}),
      }
    })
    .filter((model): model is Model => model !== null)

  const resolved = models.length > 0 ? models : GROK_FALLBACK_MODELS
  const availableIds = new Set(resolved.map((m) => m.id))
  const advertisedCurrent = isRecord(modelState) && typeof modelState.currentModelId === 'string'
    ? modelState.currentModelId
    : undefined

  const currentModelId =
    preferredModelId && availableIds.has(preferredModelId)
      ? preferredModelId
      : advertisedCurrent && availableIds.has(advertisedCurrent)
        ? advertisedCurrent
        : resolved[0].id

  return { models: resolved, currentModelId }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** JSON round-trip so the raw `_meta` is a plain JSONObject for `usage.raw`. */
function toJsonRecord(value: unknown): AcpUsage['raw'] {
  try {
    return JSON.parse(JSON.stringify(value ?? {})) as AcpUsage['raw']
  } catch {
    return undefined
  }
}

/**
 * Grok reports a full per-turn breakdown on the prompt response's
 * `_meta.usage` (and mirrors the top-line counters flat on `_meta`). Map it onto
 * the AI-SDK usage shape; returns undefined when neither form is present.
 */
function parseGrokUsage(meta: Record<string, unknown> | undefined): AcpUsage | undefined {
  if (!isRecord(meta)) return undefined
  const usage = isRecord(meta.usage) ? meta.usage : meta
  const hasCounts =
    typeof usage.totalTokens === 'number' ||
    typeof usage.inputTokens === 'number' ||
    typeof usage.outputTokens === 'number'
  if (!hasCounts) return undefined

  const inputTokens = num(usage.inputTokens)
  const outputTokens = num(usage.outputTokens)
  const cachedInputTokens = num(usage.cachedReadTokens)
  const reasoningTokens = num(usage.reasoningTokens)
  const totalTokens = num(usage.totalTokens) || inputTokens + outputTokens

  return {
    inputTokens,
    inputTokenDetails: {
      noCacheTokens: Math.max(inputTokens - cachedInputTokens, 0),
      cacheReadTokens: cachedInputTokens,
      cacheWriteTokens: 0,
    },
    outputTokens,
    outputTokenDetails: { textTokens: undefined, reasoningTokens },
    totalTokens,
    raw: toJsonRecord(meta),
  }
}

/**
 * Grok stamps the session's *current* context size on every `session/update`
 * `_meta.totalTokens`. Unlike the turn's `usage.inputTokens` (summed over the
 * turn's model calls) this is a gauge: it tracks the live prompt size and can
 * dip as the prompt is re-assembled. It is the only Grok number that means
 * "how full is the context".
 */
function parseGrokContextTokens(meta: Record<string, unknown> | undefined): number | undefined {
  if (!isRecord(meta)) return undefined
  const totalTokens = meta.totalTokens
  if (typeof totalTokens !== 'number' || !Number.isFinite(totalTokens) || totalTokens <= 0) {
    return undefined
  }
  return totalTokens
}

/**
 * Grok reports skills and builtin commands through the same
 * `available_commands_update` list; only the skills carry `_meta.path` (the
 * SKILL.md they were loaded from) and `_meta.scope` ('user' | 'bundled').
 * It picks skills up from every agent's convention — `~/.grok/skills`,
 * `~/.agents/skills`, `~/.claude/skills`, `~/.claude/commands`, and plugin
 * caches — so this list is not Grok-authored content only.
 */
function classifyGrokCommand(command: acp.AvailableCommand): 'skill' | 'command' | undefined {
  const meta = isRecord(command._meta) ? command._meta : undefined
  return typeof meta?.path === 'string' && meta.path.trim() ? 'skill' : 'command'
}

/** Prompt ids of the turns Grok starts for an interjection no turn was left to take. */
const INTERJECT_FALLBACK_PREFIX = 'interject-fallback-'

/** Private notifications come back as untyped JSON; ACP's reasons are the ones we know. */
function grokStopReason(value: unknown): acp.StopReason {
  return value === 'cancelled' || value === 'max_tokens' || value === 'max_turn_requests' || value === 'refusal'
    ? value
    : 'end_turn'
}

/**
 * Grok takes a message into the running turn through `x.ai/interject` (checked on
 * 1.0.100). A second `session/prompt` does not: plain, it queues for the next turn;
 * with `_meta.sendNow` it *cancels* the running one, moving its command to the
 * background and dropping the half-written reply from the model's history.
 */
const GROK_STEERING: AcpSteering = {
  async deliver(request, { sessionId, text, id }) {
    const response = await request('_x.ai/interject', { sessionId, text, interjectionId: id })
    const error = isRecord(response) ? response.error : undefined
    if (error != null) {
      throw new RuntimeInjectionUnavailableError(isRecord(error) && typeof error.message === 'string' ? error.message : JSON.stringify(error))
    }
  },
  ownTurn(method, params) {
    if (method === '_x.ai/queue/changed') {
      const id = params.runningPromptId
      return typeof id === 'string' && id.startsWith(INTERJECT_FALLBACK_PREFIX) ? { type: 'started', id } : undefined
    }
    if (method !== '_x.ai/session_notification' || !isRecord(params.update)) return undefined
    const update = params.update
    const id = update.prompt_id
    if (update.sessionUpdate !== 'turn_completed' || typeof id !== 'string' || !id.startsWith(INTERJECT_FALLBACK_PREFIX)) return undefined
    const failed = update.stop_reason === 'error'
    return {
      type: 'ended',
      id,
      stopReason: grokStopReason(update.stop_reason),
      ...(isRecord(update.usage) ? { meta: { usage: update.usage } } : {}),
      ...(failed ? { error: typeof update.agent_result === 'string' ? update.agent_result : 'Grok could not finish the reply' } : {}),
    }
  },
  // Every update a model response produces carries the moment its stream opened.
  responseId(meta) {
    const startedAt = meta?.streamStartMs
    return typeof startedAt === 'number' ? String(startedAt) : undefined
  },
}

export const GROK_CONFIG: AcpProviderConfig = {
  providerId: 'grok',
  cliId: 'grok',
  label: 'Grok',
  logo: 'grok',
  agentArgs: ['agent', 'stdio'],
  modes: [
    { id: 'default', name: 'Default', description: 'Ask before edits and commands' },
    { id: 'plan', name: 'Plan', description: 'Read-only planning; no tool execution' },
    { id: 'auto', name: 'Auto', description: 'Auto-approve safe operations' },
    { id: 'bypassPermissions', name: 'Full Access', description: 'Auto-approve everything' },
  ],
  defaultModeId: 'default',
  defaultModelId: GROK_DEFAULT_MODEL_ID,
  features: {
    permissions: true,
    attachments: false,
    injection: true,
    steer: true,
    sessionResume: true,
  },
  steering: GROK_STEERING,
  modelProbe: 'initialize',
  // Worth the extra newSession (~1.3s): it puts Grok's 46 commands — 32 of them
  // skills — in the `/` menu before the first message instead of after it.
  probeCommands: true,
  extractModels: extractGrokModels,
  parseUsage: parseGrokUsage,
  parseContextTokens: parseGrokContextTokens,
  classifyCommand: classifyGrokCommand,
}

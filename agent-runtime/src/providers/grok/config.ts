import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { DetailedContextUsage, DetailedContextUsageCategory, Model } from '../../types.js'
import { RuntimeInjectionUnavailableError } from '../../types.js'
import type {
  AcpDiscoveryContext,
  AcpModelDiscovery,
  AcpProviderConfig,
  AcpRetryState,
  AcpSteering,
  AcpUsage,
} from '../acp/index.js'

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
  const available = isRecord(modelState) && Array.isArray(modelState.availableModels) ? modelState.availableModels : []

  const models: Model[] = available
    .map((entry): Model | null => {
      if (!isRecord(entry) || typeof entry.modelId !== 'string') return null
      // Grok advertises the window per model on the entry's own `_meta`
      // (a few hundred K, varying by model).
      const entryMeta = isRecord(entry._meta) ? entry._meta : undefined
      const contextWindow = num(entryMeta?.totalContextTokens)
      const efforts = Array.isArray(entryMeta?.reasoningEfforts)
        ? entryMeta.reasoningEfforts
            .filter(isRecord)
            .map((effort) => effort.value)
            .filter((value): value is string => typeof value === 'string')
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
  const advertisedCurrent =
    isRecord(modelState) && typeof modelState.currentModelId === 'string' ? modelState.currentModelId : undefined

  const currentModelId =
    preferredModelId && availableIds.has(preferredModelId)
      ? preferredModelId
      : advertisedCurrent && availableIds.has(advertisedCurrent)
        ? advertisedCurrent
        : resolved[0].id

  return { models: resolved, currentModelId, ...(models.length ? {} : { fallback: true }) }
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
      throw new RuntimeInjectionUnavailableError(
        isRecord(error) && typeof error.message === 'string' ? error.message : JSON.stringify(error),
      )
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
    if (
      update.sessionUpdate !== 'turn_completed' ||
      typeof id !== 'string' ||
      !id.startsWith(INTERJECT_FALLBACK_PREFIX)
    )
      return undefined
    const failed = update.stop_reason === 'error'
    return {
      type: 'ended',
      id,
      stopReason: grokStopReason(update.stop_reason),
      ...(isRecord(update.usage) ? { meta: { usage: update.usage } } : {}),
      ...(failed
        ? { error: typeof update.agent_result === 'string' ? update.agent_result : 'Grok could not finish the reply' }
        : {}),
    }
  },
  // Every update a model response produces carries the moment its stream opened.
  responseId(meta) {
    const startedAt = meta?.streamStartMs
    return typeof startedAt === 'number' ? String(startedAt) : undefined
  },
}

/**
 * Grok retries a failed model request on its own (up to 50 times, checked on
 * 1.0.106) and says so on `x.ai/session_notification`:
 *
 * ```json
 * { "sessionUpdate": "retry_state", "type": "retrying", "attempt": 2, "max_retries": 50,
 *   "reason": "request error: … tls handshake eof", "error_type": "http" }
 * { "sessionUpdate": "retry_state", "type": "failed", "error_type": "api", "message": "API error (status 402 …)" }
 * ```
 *
 * Any type other than `retrying` ends the retries; how the turn went arrives
 * with the prompt's answer.
 */
export function grokRetryState(method: string, params: Record<string, unknown>): AcpRetryState | null | undefined {
  if (method !== '_x.ai/session_notification' || !isRecord(params.update)) return undefined
  const update = params.update
  if (update.sessionUpdate !== 'retry_state') return undefined
  if (update.type !== 'retrying') return null
  const attempt = num(update.attempt)
  const maxAttempts = num(update.max_retries)
  if (attempt <= 0 || maxAttempts <= 0) return undefined
  return {
    attempt,
    maxAttempts,
    ...(typeof update.reason === 'string' && update.reason.trim() ? { reason: update.reason } : {}),
  }
}

/**
 * Grok's own context breakdown, from `x.ai/session/info` (checked on 1.0.106):
 *
 * ```json
 * "context": { "used": 16964, "total": 256000, "systemPromptTokens": 1798,
 *   "toolDefinitionsTokens": 9391, "messageTokens": 15698, "usagePct": 7,
 *   "autoCompactThresholdPercent": 80, "compactionCount": 0,
 *   "usageCategories": [{ "label": "Skills", "tokens": 8497, "detail": "79 skills" },
 *                       { "label": "AGENTS.md", "tokens": 6411, "detail": "3 files" }] }
 * ```
 *
 * `used` is what Grok itself reports as the window's fill (`used + free = total`,
 * the same number as its `/context`). The parts are its estimates, and they do
 * not add up to it — together they ran ~60% over on a real session — and the
 * `usageCategories` (skills, AGENTS.md, …) are content *inside* `messageTokens`.
 * So the parts are split as system prompt / tools / each category / the rest of
 * the messages, then scaled to `used`: the rows keep Grok's proportions and add
 * up to the header's number, instead of a bar that overflows its own total.
 */
export function parseGrokContextUsage(response: unknown, modelId: string): DetailedContextUsage | null {
  const info = isRecord(response) && isRecord(response.result) ? response.result : response
  if (!isRecord(info) || !isRecord(info.context)) return null
  const context = info.context
  const used = num(context.used)
  const total = num(context.total)
  if (total <= 0 || used <= 0) return null

  const categories = Array.isArray(context.usageCategories)
    ? context.usageCategories.filter(isRecord).flatMap((category) => {
        const tokens = num(category.tokens)
        return typeof category.label === 'string' && tokens > 0 ? [{ name: category.label, tokens }] : []
      })
    : []
  const inMessages = categories.reduce((sum, category) => sum + category.tokens, 0)
  const estimates = [
    { name: 'System prompt', tokens: num(context.systemPromptTokens) },
    { name: 'Tool definitions', tokens: num(context.toolDefinitionsTokens) },
    ...categories,
    { name: 'Messages', tokens: Math.max(0, num(context.messageTokens) - inMessages) },
  ].filter((part) => part.tokens > 0)
  const estimated = estimates.reduce((sum, part) => sum + part.tokens, 0)

  const rows: DetailedContextUsageCategory[] =
    estimated > 0
      ? estimates.map((part) => ({
          name: part.name,
          tokens: Math.round((part.tokens / estimated) * used),
          color: part.name,
          kind: 'used' as const,
        }))
      : [{ name: 'Used', tokens: used, color: 'used', kind: 'used' as const }]
  rows.sort((a, b) => b.tokens - a.tokens)

  const threshold = num(context.autoCompactThresholdPercent)
  return {
    categories: [...rows, { name: 'Free space', tokens: Math.max(0, total - used), color: 'free', kind: 'free' }],
    totalTokens: used,
    maxTokens: total,
    rawMaxTokens: total,
    percentage: (used / total) * 100,
    model: typeof info.model === 'string' ? info.model : modelId,
    memoryFiles: [],
    isAutoCompactEnabled: threshold > 0,
    ...(threshold > 0 ? { autoCompactThreshold: threshold } : {}),
    apiUsage: null,
  }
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
  retryState: grokRetryState,
  async contextUsage(request, { sessionId, modelId }) {
    return parseGrokContextUsage(await request('_x.ai/session/info', { sessionId }), modelId)
  },
  modelProbe: 'initialize',
  // Worth the extra newSession (~1.3s): it puts Grok's 46 commands — 32 of them
  // skills — in the `/` menu before the first message instead of after it.
  probeCommands: true,
  extractModels: extractGrokModels,
  parseUsage: parseGrokUsage,
  parseContextTokens: parseGrokContextTokens,
  classifyCommand: classifyGrokCommand,
}

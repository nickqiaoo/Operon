import { homedir } from 'node:os'
import type { RuntimeContext } from '../../context.js'
import { createRuntimeLogger } from '../../logger.js'
import { ACP_PROTOCOL_VERSION, AcpConnection } from '../acp/connection.js'
import { hasRunningAcpConnection, runningAcpConnection } from '../acp/connection-registry.js'
import { withTimeout } from '../acp/discovery.js'
import type { AcpAccountUsage, AcpQuotaBucket } from '../antigravity/usage.js'
import { GROK_CONFIG as config } from './config.js'

/**
 * Grok account quota, from the agent's own `x.ai/billing` (checked on 1.0.106).
 *
 * An ACP request rather than a turn, so it spends nothing, and it needs no
 * session: while a conversation holds a Grok process the request rides on it;
 * otherwise a short-lived process answers it (~1.7s with the handshake).
 *
 * Same freshness rule as Antigravity: beyond the first reading it is only
 * re-read while Grok is running — with nobody spending quota from operon, the
 * last reading stands.
 */

const logger = createRuntimeLogger('grok-usage')

/** How long a reading is served while the agent is running and could be spending. */
const FRESH_MS = 2 * 60_000
const REQUEST_TIMEOUT_MS = 15_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** `USAGE_PERIOD_TYPE_WEEKLY` → the bucket label the UI already knows how to name. */
function periodLabel(type: unknown): string {
  switch (type) {
    case 'USAGE_PERIOD_TYPE_WEEKLY':
      return 'Weekly limit remaining'
    case 'USAGE_PERIOD_TYPE_DAILY':
      return 'Daily'
    case 'USAGE_PERIOD_TYPE_MONTHLY':
      return 'Monthly limit'
    default:
      return 'Usage limit'
  }
}

/** Billing amounts come wrapped (`{ val: 0 }`). */
function amount(value: unknown): number | undefined {
  const raw = isRecord(value) ? value.val : value
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

const clampPercent = (value: number) => Math.max(0, Math.min(100, value))

/**
 * `x.ai/billing` → buckets; null when it is not a report we can read.
 *
 * ```json
 * { "config": { "creditUsagePercent": 100,
 *     "currentPeriod": { "type": "USAGE_PERIOD_TYPE_WEEKLY", "start": "…", "end": "…" },
 *     "onDemandCap": { "val": 0 }, "onDemandUsed": { "val": 0 }, "prepaidBalance": { "val": 0 } },
 *   "subscription_tier": "SuperGrok Lite" }
 * ```
 */
export function parseGrokBilling(response: unknown): Omit<AcpAccountUsage, 'fetchedAt'> | null {
  if (!isRecord(response) || !isRecord(response.config)) return null
  const billing = response.config
  const buckets: AcpQuotaBucket[] = []

  const plan = typeof response.subscription_tier === 'string' ? response.subscription_tier.trim() : ''
  const period = isRecord(billing.currentPeriod) ? billing.currentPeriod : undefined
  const end = typeof period?.end === 'string' ? Date.parse(period.end) : NaN
  // Grok omits the percentage while /usage shows 0%, even after a small request.
  const used =
    billing.creditUsagePercent === undefined && plan && period?.type && end > 0 ? 0 : billing.creditUsagePercent
  if (typeof used === 'number' && Number.isFinite(used)) {
    buckets.push({
      group: 'Grok',
      label: periodLabel(period?.type),
      remainingPercent: clampPercent(100 - used),
      ...(Number.isFinite(end) && end > 0 ? { resetsAt: end } : {}),
    })
  }

  // Pay-as-you-go spending past the plan, when the account allows any.
  const cap = amount(billing.onDemandCap)
  if (cap !== undefined && cap > 0) {
    const spent = amount(billing.onDemandUsed) ?? 0
    buckets.push({ group: 'Grok', label: 'On-demand', remainingPercent: clampPercent(100 - (spent / cap) * 100) })
  }

  return {
    buckets,
    ...(plan ? { plan } : {}),
  }
}

export function createGrokUsage(ctx: RuntimeContext) {
  let cached: AcpAccountUsage | null = null
  let attemptedAt = 0
  let inFlight: Promise<AcpAccountUsage | null> | null = null

  /** Ask a running Grok, or start one just for this. */
  async function requestBilling(): Promise<unknown> {
    const running = runningAcpConnection(config.providerId)
    if (running) {
      return withTimeout(running.agent.request<unknown>('_x.ai/billing', {}), REQUEST_TIMEOUT_MS, 'grok billing')
    }
    const command = ctx.resolveBinary(config.cliId) ?? config.fallbackCommand
    if (!command) return undefined
    const connection = new AcpConnection({
      providerId: config.providerId,
      command,
      args: config.agentArgs,
      // Billing is the account's; no project's config has a say in it.
      cwd: homedir(),
      env: config.patchEnv ? await config.patchEnv(ctx.env()) : ctx.env(),
      callbacks: {},
    })
    try {
      await withTimeout(
        connection.agent.request('initialize', {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }),
        REQUEST_TIMEOUT_MS,
        'grok initialize',
      )
      return await withTimeout(
        connection.agent.request<unknown>('_x.ai/billing', {}),
        REQUEST_TIMEOUT_MS,
        'grok billing',
      )
    } finally {
      void connection.dispose()
    }
  }

  async function refresh(): Promise<AcpAccountUsage | null> {
    try {
      const response = await requestBilling()
      if (response === undefined) return cached
      const report = parseGrokBilling(response)
      if (!report) logger.warn('x.ai/billing answered with a report that could not be read')
      // Keep the last reading over an unreadable one; an empty report clears it.
      else cached = report.buckets.length > 0 ? { ...report, fetchedAt: Date.now() } : null
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      // Signed out: there is no account to show a quota for.
      if (/auth|sign.?in|login/i.test(detail)) cached = null
      else logger.warn(`x.ai/billing failed: ${detail}`)
    }
    return cached
  }

  return {
    /** The last reading when fresh, otherwise a new one; null when there is none. `force` always re-reads. */
    async read(options?: { force?: boolean }): Promise<AcpAccountUsage | null> {
      if (inFlight) return inFlight
      const fresh = Date.now() - attemptedAt < FRESH_MS || !hasRunningAcpConnection(config.providerId)
      if (!options?.force && attemptedAt > 0 && fresh) return cached
      attemptedAt = Date.now()
      const read = refresh()
      inFlight = read
      try {
        return await read
      } finally {
        if (inFlight === read) inFlight = null
      }
    },
  }
}

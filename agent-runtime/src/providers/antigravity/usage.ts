import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { RuntimeContext } from '../../context.js'
import { createRuntimeLogger } from '../../logger.js'
import { hasRunningAcpConnection } from '../acp/connection-registry.js'
import { ANTIGRAVITY_CONFIG as config } from './config.js'

/**
 * Antigravity account quota, from the CLI's own `agy usage --json`.
 *
 * Not over ACP: the protocol has no quota method, and `agy acp` hands `/usage`
 * to the model as an ordinary prompt — a full turn that spends the very quota
 * it was asked about. The subcommand runs no turn and, signed out, fails
 * instead of opening a login page.
 *
 * Each read starts a process. While idle, reuse the last report until a
 * quota window resets, even if no conversation holds the agent.
 */

/** One quota bucket, as the CLI reports it (e.g. "Weekly Limit Remaining" of "Gemini Models"). */
export interface AcpQuotaBucket {
  /** The model group the bucket belongs to. */
  group: string
  /** The agent's own name for the window. */
  label: string
  /** 0-100; absent when the agent reports no fraction. */
  remainingPercent?: number
  /** Epoch ms. */
  resetsAt?: number
  disabled?: boolean
}

export interface AcpAccountUsage {
  buckets: AcpQuotaBucket[]
  /** The plan the buckets come from, as the agent names it ('SuperGrok Lite'). */
  plan?: string
  /** Epoch ms of the read. */
  fetchedAt: number
}

const execFileAsync = promisify(execFile)
const logger = createRuntimeLogger('antigravity-usage')

/** How long a reading is served while the agent is running and could be spending. */
const FRESH_MS = 2 * 60_000
const FAILURE_BACKOFF_MS = 5_000
const COMMAND_TIMEOUT_MS = 30_000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * The report's tab-separated text half, as "group\tbucket" → percent. Only a
 * fallback: the JSON half drops `remaining_fraction` when it is empty, which
 * would hide exactly the bucket that has run out.
 */
function percentsFromText(text: unknown): Map<string, number> {
  const percents = new Map<string, number>()
  if (typeof text !== 'string') return percents
  for (const line of text.split('\n')) {
    const [group, bucket, percent] = line.split('\t')
    const value = /^(\d+(?:\.\d+)?)%$/.exec(percent?.trim() ?? '')?.[1]
    if (value) percents.set(`${group}\t${bucket}`, Number(value))
  }
  return percents
}

/** `agy usage --json` output → buckets; null when it is not a report we can read. */
export function parseAntigravityUsage(output: string): AcpQuotaBucket[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !isRecord(parsed.command) || !isRecord(parsed.command.data)) return null
  const { groups } = parsed.command.data
  if (!Array.isArray(groups)) return null

  const textPercents = percentsFromText(parsed.response)
  return groups.filter(isRecord).flatMap((group) => {
    const groupName = typeof group.name === 'string' ? group.name : ''
    const buckets: unknown[] = Array.isArray(group.buckets) ? group.buckets : []
    return buckets.filter(isRecord).flatMap((bucket): AcpQuotaBucket[] => {
      if (typeof bucket.name !== 'string') return []
      const percent =
        typeof bucket.remaining_fraction === 'number'
          ? bucket.remaining_fraction * 100
          : textPercents.get(`${groupName}\t${bucket.name}`)
      // An untouched window has no reset yet and reports the Unix epoch.
      const resetsAt = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : 0
      return [
        {
          group: groupName,
          label: bucket.name,
          ...(percent !== undefined ? { remainingPercent: Math.max(0, Math.min(100, percent)) } : {}),
          ...(resetsAt > 0 ? { resetsAt } : {}),
          ...(bucket.disabled === true ? { disabled: true } : {}),
        },
      ]
    })
  })
}

export type AntigravityUsageReader = ReturnType<typeof createAntigravityUsage>

export function createAntigravityUsage(ctx: RuntimeContext) {
  let cached: AcpAccountUsage | null = null
  let attemptedAt = 0
  let retryAt = 0
  let inFlight: Promise<AcpAccountUsage | null> | null = null
  /** Bumped by `clear`, so a read started for the previous account cannot land. */
  let account = 0

  async function refresh(): Promise<AcpAccountUsage | null> {
    const startedFor = account
    retryAt = 0
    try {
      const command = ctx.resolveBinary(config.cliId)
      if (!command) {
        cached = null
        return null
      }
      const { stdout } = await execFileAsync(command, ['usage', '--json'], {
        env: config.patchEnv ? await config.patchEnv(ctx.env()) : ctx.env(),
        timeout: COMMAND_TIMEOUT_MS,
      })
      if (startedFor !== account) return cached
      const buckets = parseAntigravityUsage(stdout)
      if (!buckets) throw new Error('Unreadable usage report')
      cached = buckets.length > 0 ? { buckets, fetchedAt: Date.now() } : null
    } catch (error) {
      if (startedFor !== account) return cached
      const detail = error instanceof Error ? error.message : String(error)
      if (/sign in/i.test(detail)) {
        cached = null
      } else {
        logger.warn(`agy usage failed: ${detail}`)
        // A cold-start failure isn't a signed-out account. Allow the rail's
        // retry even when no chat is holding an Antigravity process.
        retryAt = Date.now() + FAILURE_BACKOFF_MS
        if (!cached) throw new Error('Antigravity usage temporarily unavailable')
      }
    }
    return cached
  }

  return {
    /** The last reading when fresh, otherwise a new one; null when there is none. `force` always re-reads. */
    async read(options?: { force?: boolean }): Promise<AcpAccountUsage | null> {
      if (inFlight) return inFlight
      const now = Date.now()
      if (!options?.force && retryAt > now) {
        if (!cached) throw new Error('Antigravity usage temporarily unavailable')
        return cached
      }
      if (!options?.force && !retryAt && attemptedAt > 0) {
        if (now - attemptedAt < FRESH_MS) return cached
        const resetDue = cached?.buckets.some(({ resetsAt }) => resetsAt !== undefined && resetsAt <= now)
        if (!resetDue && !hasRunningAcpConnection(config.providerId)) return cached
      }
      attemptedAt = now
      const read = refresh()
      inFlight = read
      try {
        return await read
      } finally {
        if (inFlight === read) inFlight = null
      }
    },
    /** Forget the account: it signed out, or another one signed in. */
    clear(): void {
      account += 1
      cached = null
      attemptedAt = 0
      retryAt = 0
      inFlight = null
    },
  }
}

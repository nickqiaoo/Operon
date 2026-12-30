import { useEffect } from 'react'
import { useQueries, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { subscribeEvents } from '@/lib/event-stream'
import { aiUsageKeys, orderAntigravityUsage, usageQueries } from '@/lib/chat-queries'
import type {
  AcpAccountUsage,
  ClaudeRateLimits,
  CodexRateLimits,
  RateLimitSnapshot,
} from '@/components/editor/utils/chatMetadata'

/** One provider's two headline windows, already normalized to 0-100. */
export interface ProviderUsage {
  providerId: string
  /** The short window (5 hours on both providers today). */
  shortPercent?: number
  /** The long window (weekly on both). */
  longPercent?: number
  /** When each window resets, epoch ms. */
  shortResetsAt?: number
  longResetsAt?: number
  /** Plan name as the provider reports it ('max', 'plus', …). */
  plan?: string
  /** Codex credits on top of the plan, when the account has any. */
  credits?: { unlimited: boolean; balance?: string }
  /**
   * Rows for the details popover, when the provider's budgets don't fit the
   * two headline windows (Antigravity: one weekly budget per model group).
   * Replaces the 5-hour / weekly rows there; the ring still shows the windows.
   */
  details?: Array<{ group: string; windowLabel?: string; usedPercent?: number; resetsAt?: number; disabled?: boolean }>
}

/**
 * Both sources already report 0-100: Codex's `usedPercent` is a percentage, and
 * the runtime brings Claude's pushed 0-1 fractions onto the poll's 0-100 scale.
 * Don't guess a fraction from the size: `<= 1` turned Codex's 1% into 100%.
 */
const toPercent = (value: number | undefined): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.max(0, Math.min(100, value))
}

/** Providers report epoch seconds or milliseconds; anything past 2001 in ms is ms. */
const toEpochMs = (value: number | null | undefined): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value > 1_000_000_000_000 ? value : value * 1000
}

const claudeUsage = (limits: ClaudeRateLimits | null): ProviderUsage | null => {
  const short = limits?.windows?.five_hour
  const long = limits?.windows?.seven_day
  const shortPercent = toPercent(short?.utilization)
  const longPercent = toPercent(long?.utilization)
  if (shortPercent === undefined && longPercent === undefined) return null
  return {
    providerId: 'claude-code',
    shortPercent,
    longPercent,
    shortResetsAt: toEpochMs(short?.resetsAt),
    longResetsAt: toEpochMs(long?.resetsAt),
    plan: limits?.subscriptionType || undefined,
  }
}

/** A day, in minutes — the line between "short window" and "weekly". */
const SHORT_WINDOW_MAX_MINS = 24 * 60

/**
 * Codex reports one bucket per pool. The plan bucket (`codex`) is the one that
 * owns both headline windows — primary is its 5-hour, secondary its weekly —
 * so it is preferred outright. Falling back to scanning every bucket would mix
 * the reserve pool's weekly in with the plan's, which are different budgets
 * that happen to share a duration.
 */
const codexUsage = (limits: CodexRateLimits | null): ProviderUsage | null => {
  const plan: RateLimitSnapshot | undefined =
    limits?.rateLimitsByLimitId?.codex ??
    (limits?.rateLimits?.limitId === 'codex' ? limits.rateLimits : undefined) ??
    (limits?.rateLimits?.limitId == null ? (limits?.rateLimits ?? undefined) : undefined)
  if (!plan) return null

  const windows = [plan.primary, plan.secondary].filter((window) => window != null)
  const short = windows.find(
    (window) => (window.windowDurationMins ?? 0) > 0 && window.windowDurationMins! <= SHORT_WINDOW_MAX_MINS,
  )
  const long = windows.find((window) => (window.windowDurationMins ?? 0) > SHORT_WINDOW_MAX_MINS)

  const shortPercent = toPercent(short?.usedPercent)
  const longPercent = toPercent(long?.usedPercent)
  if (shortPercent === undefined && longPercent === undefined) return null
  const credits = plan.credits
  return {
    providerId: 'codex',
    shortPercent,
    longPercent,
    shortResetsAt: toEpochMs(short?.resetsAt),
    longResetsAt: toEpochMs(long?.resetsAt),
    plan: plan.planType ?? undefined,
    credits:
      credits && (credits.unlimited || credits.hasCredits)
        ? { unlimited: credits.unlimited, balance: credits.balance ?? undefined }
        : undefined,
  }
}

/** The weekly arc tracks Gemini. The popover still lists every model group. */
export const antigravityUsage = (usage: AcpAccountUsage | null): ProviderUsage | null =>
  acpQuotaUsage('antigravity', usage)

const acpQuotaUsage = (providerId: string, usage: AcpAccountUsage | null): ProviderUsage | null => {
  if (!usage) return null
  const buckets = usage.buckets.filter((bucket) => !bucket.disabled && bucket.remainingPercent !== undefined)
  const isShort = (label: string) => /hour|day|daily/i.test(label) && !/week/i.test(label)
  const tightest = (short: boolean) =>
    buckets
      .filter((bucket) => isShort(bucket.label) === short)
      .reduce<(typeof buckets)[number] | undefined>(
        (worst, bucket) => (!worst || bucket.remainingPercent! < worst.remainingPercent! ? bucket : worst),
        undefined,
      )
  const short = tightest(true)
  const long =
    providerId === 'antigravity'
      ? buckets.find((bucket) => bucket.group.toLowerCase() === 'gemini models' && /week/i.test(bucket.label))
      : tightest(false)
  // Same rule as the others: no percentage, no ring.
  if (!short && !long) return null
  const groups = new Map<string, number>()
  for (const bucket of usage.buckets) groups.set(bucket.group, (groups.get(bucket.group) ?? 0) + 1)
  return {
    providerId,
    shortPercent: short ? toPercent(100 - short.remainingPercent!) : undefined,
    longPercent: long ? toPercent(100 - long.remainingPercent!) : undefined,
    shortResetsAt: short?.resetsAt,
    longResetsAt: long?.resetsAt,
    details: usage.buckets.map((bucket) => ({
      // A group with one budget is named by the group alone; more, and each says which.
      group: bucket.group,
      windowLabel: (groups.get(bucket.group) ?? 0) > 1 ? bucket.label : undefined,
      usedPercent: bucket.remainingPercent === undefined ? undefined : toPercent(100 - bucket.remainingPercent),
      resetsAt: bucket.resetsAt,
      disabled: bucket.disabled,
    })),
  }
}

/**
 * Grok reports one budget for the whole plan (weekly on SuperGrok today, but
 * the period is the account's), plus on-demand spending when the account has
 * any. Each is one popover row named by its window — "Weekly limit", not the
 * group "Grok" the ring's logo already says — under the plan header.
 */
export const grokUsage = (usage: AcpAccountUsage | null): ProviderUsage | null => {
  const base = acpQuotaUsage('grok', usage)
  if (!base || !usage) return null
  return {
    ...base,
    plan: usage.plan,
    details: base.details?.map((row, index) => ({
      ...row,
      group: usage.buckets[index]?.label ?? row.group,
      windowLabel: undefined,
    })),
  }
}

export type UsageMachine = { nodeId?: string; label: string }
export type UsageGroup = ProviderUsage & { machines: string[] }

const LOCAL_ONLY: UsageMachine[] = [{ label: 'This machine' }]

/** Keep one complete snapshot per known subscription. Equal balances or reset
 * times don't imply the same account. Unknown identities stay machine-scoped. */
function groupUsage<T extends { quotaKey?: string; fetchedAt?: number }>(
  machines: UsageMachine[],
  queries: UseQueryResult<T | null>[],
  normalize: (reading: T) => ProviderUsage | null,
): UsageGroup[] {
  const groups = new Map<string, { usage: ProviderUsage; at: number; machines: string[] }>()
  queries.forEach(({ data, dataUpdatedAt }, index) => {
    if (!data) return
    const usage = normalize(data)
    if (!usage) return
    const key = data.quotaKey ? 'account:' + data.quotaKey : 'machine:' + index
    const at = data.fetchedAt ?? dataUpdatedAt
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { usage, at, machines: [machines[index].label] })
    } else {
      group.machines.push(machines[index].label)
      if (at > group.at) {
        group.usage = usage
        group.at = at
      }
    }
  })
  return Array.from(groups.values(), ({ usage, machines }) => ({ ...usage, machines }))
}

/** Only the first read gets a spinner, never a later retry after a failed poll. */
const firstLoad = (query: { isLoading: boolean; isFetched: boolean }) => query.isLoading && !query.isFetched

/** `enabled` false keeps the last readings but stops polling (a page kept mounted while hidden). */
export function useAccountUsage(machines: UsageMachine[] = LOCAL_ONLY, selected?: string | null, enabled = true) {
  // First available account drives the ring. Prefer the machine in view, then local.
  const ordered = [...machines].sort((a, b) => Number(b.nodeId === selected) - Number(a.nodeId === selected))
  const claude = useQueries({ queries: ordered.map((m) => ({ ...usageQueries.claude(m.nodeId), enabled })) })
  const codex = useQueries({ queries: ordered.map((m) => ({ ...usageQueries.codex(m.nodeId), enabled })) })
  const antigravity = useQueries({ queries: ordered.map((m) => ({ ...usageQueries.antigravity(m.nodeId), enabled })) })
  const grok = useQueries({ queries: ordered.map((m) => ({ ...usageQueries.grok(m.nodeId), enabled })) })

  useCodexSelection()
  return {
    providers: [
      ...groupUsage(ordered, claude, claudeUsage),
      ...groupUsage(ordered, codex, codexUsage),
      ...groupUsage(ordered, antigravity, (data) => antigravityUsage(orderAntigravityUsage(data))),
      ...groupUsage(ordered, grok, grokUsage),
    ],
    loading: {
      'claude-code': claude.some(firstLoad),
      codex: codex.some(firstLoad),
      antigravity: antigravity.some(firstLoad),
      grok: grok.some(firstLoad),
    },
  }
}

/**
 * Reads every quota on screen again now, for a pull to refresh. Not awaited by
 * callers: a CLI can take seconds to answer, and the old numbers stay up meanwhile.
 */
export function refreshAccountUsage(client: QueryClient) {
  // The keys end in the machine; dropping it covers all of them.
  for (const key of [aiUsageKeys.claude(), aiUsageKeys.codex(), aiUsageKeys.antigravity(), aiUsageKeys.grok()]) {
    void client.refetchQueries({ queryKey: key.slice(0, -1), type: 'active' })
  }
}

/** A workspace switch invalidates only the machine that changed. */
export function useCodexSelection(nodeId?: string, enabled = true) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    let lastRevision: string | undefined
    const sub = subscribeEvents<string>(
      'codex-selection',
      {
        onEvent(revision) {
          if (revision === lastRevision) return
          lastRevision = revision
          void client.resetQueries({ queryKey: aiUsageKeys.codex(nodeId), exact: true })
          if (!nodeId) void client.invalidateQueries({ queryKey: ['settings', 'codex-accounts'] })
        },
      },
      nodeId,
    )
    return () => sub.close()
  }, [client, nodeId, enabled])
}

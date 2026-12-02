import type { AcpQuotaBucket } from '../acp/index.js'

/**
 * Antigravity's `/usage` reply → quota buckets.
 *
 * The ACP server answers `/usage` itself (no model turn, no tokens) with a
 * Markdown report. Its quota half, as of agy_acp_server 1.5.2:
 *
 *     ### Quota Limits
 *     - **Gemini Models**
 *       *(Models within this group: Gemini 4 Hydrogen)*
 *       - **Weekly Limit Remaining:** 74% remaining (resets Dec 08, 2026, 06:31 UTC)
 *
 * A bucket line may instead read `Disabled[: why]`, `N units remaining` or
 * `Available`, and the section may hold a single status line in place of
 * groups ("Not applicable for current authentication method.", "No quota
 * limits reported.", "Unable to retrieve quota status (…)", "data not
 * available yet"). This is a report for people, not an API — if the format
 * moves, this is the one place to follow it.
 */

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
}

/** "Dec 08, 2026, 06:31 UTC" (the agent's own format), or the raw ISO stamp it falls back to. */
export function parseResetTime(text: string): number | undefined {
  const match = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) UTC$/.exec(text.trim())
  if (match) {
    const month = MONTHS[match[1]]
    if (month === undefined) return undefined
    return Date.UTC(Number(match[3]), month, Number(match[2]), Number(match[4]), Number(match[5]))
  }
  const iso = Date.parse(text.trim())
  return Number.isFinite(iso) ? iso : undefined
}

const GROUP_LINE = /^- \*\*(.+?)\*\*\s*$/
const BUCKET_LINE = /^\s+- \*\*(.+?):\*\*\s*(.*)$/
/** Status lines that mean "there is nothing to show", as opposed to "could not read". */
const NO_QUOTA_LINE = /^- (Not applicable for current authentication method|No quota limits reported)/

export function parseAntigravityUsage(reply: string): AcpQuotaBucket[] | null {
  const lines = reply.split(/\r?\n/)
  const start = lines.findIndex((line) => /^###\s+Quota Limits\s*$/.test(line))
  if (start < 0) return null

  const buckets: AcpQuotaBucket[] = []
  let group: string | undefined
  let noQuota = false
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break
    if (NO_QUOTA_LINE.test(line)) {
      noQuota = true
      continue
    }
    const groupMatch = GROUP_LINE.exec(line)
    if (groupMatch) {
      group = groupMatch[1].trim()
      continue
    }
    const bucketMatch = BUCKET_LINE.exec(line)
    if (!bucketMatch || !group) continue
    const label = bucketMatch[1].trim()
    const status = bucketMatch[2].trim()
    if (/^Disabled\b/.test(status)) {
      buckets.push({ group, label, disabled: true })
      continue
    }
    const percent = /(\d+(?:\.\d+)?)% remaining/.exec(status)
    const reset = /\(resets (.+)\)\s*$/.exec(status)
    buckets.push({
      group,
      label,
      ...(percent ? { remainingPercent: Math.max(0, Math.min(100, Number(percent[1]))) } : {}),
      ...(reset ? { resetsAt: parseResetTime(reset[1]) } : {}),
    })
  }
  if (buckets.length > 0) return buckets
  return noQuota ? [] : null
}

import { describe, expect, it } from 'vitest'
import { orderAntigravityUsage } from '@/lib/chat-queries'
import { antigravityUsage, grokUsage } from './useAccountUsage'

describe('antigravityUsage', () => {
  it('keeps the Gemini weekly budget and reset on the ring even when Claude has less left', () => {
    const usage = antigravityUsage({
      fetchedAt: 1,
      buckets: [
        { group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 73, resetsAt: 100 },
        { group: 'Claude and GPT models', label: 'Weekly Limit Remaining', remainingPercent: 40, resetsAt: 200 },
      ],
    })
    expect(usage).toMatchObject({ providerId: 'antigravity', longPercent: 27, longResetsAt: 100 })
    expect(usage?.shortPercent).toBeUndefined()
    expect(usage?.details).toEqual([
      { group: 'Gemini Models', usedPercent: 27, resetsAt: 100, disabled: undefined },
      { group: 'Claude and GPT models', usedPercent: 60, resetsAt: 200, disabled: undefined },
    ])
  })

  it('does not substitute Claude for a disabled Gemini weekly limit', () => {
    const usage = antigravityUsage({
      fetchedAt: 1,
      buckets: [
        { group: 'Claude and GPT models', label: 'Weekly Limit Remaining', remainingPercent: 75 },
        { group: 'Gemini Models', label: 'Weekly Limit Remaining', disabled: true },
        { group: 'Gemini Models', label: 'Five Hour Limit Remaining', remainingPercent: 99 },
      ],
    })
    expect(usage?.shortPercent).toBe(1)
    expect(usage?.longPercent).toBeUndefined()
    expect(usage?.details).toHaveLength(3)
  })

  it('shows the five-hour window first within each model group', () => {
    const weekly = 'Weekly Limit Remaining'
    const short = 'Five Hour Limit Remaining'
    const buckets = [
      { group: 'Gemini Models', label: weekly, remainingPercent: 96 },
      { group: 'Claude and GPT models', label: weekly, remainingPercent: 100 },
      { group: 'Gemini Models', label: short, remainingPercent: 92 },
      { group: 'Claude and GPT models', label: short, remainingPercent: 100 },
    ]
    const ordered = orderAntigravityUsage({ fetchedAt: 1, buckets })
    const expected = [buckets[2], buckets[0], buckets[3], buckets[1]]
    expect(ordered?.buckets).toEqual(expected)
    expect(antigravityUsage(ordered)?.details?.map((row) => [row.group, row.windowLabel])).toEqual(
      expected.map((bucket) => [bucket.group, bucket.label]),
    )
  })

  it('has no ring without a percentage', () => {
    expect(antigravityUsage(null)).toBeNull()
    expect(antigravityUsage({ fetchedAt: 1, buckets: [{ group: 'G', label: 'Daily', disabled: true }] })).toBeNull()
  })
})

describe('grokUsage', () => {
  it('shows the plan budget as the long arc, one row per window under the plan', () => {
    const resetsAt = Date.parse('2026-12-12T02:47:36Z')
    const usage = grokUsage({
      plan: 'SuperGrok Lite',
      fetchedAt: 1,
      buckets: [
        { group: 'Grok', label: 'Weekly limit remaining', remainingPercent: 0, resetsAt },
        { group: 'Grok', label: 'On-demand', remainingPercent: 75 },
      ],
    })
    expect(usage).toMatchObject({
      providerId: 'grok',
      plan: 'SuperGrok Lite',
      longPercent: 100,
      longResetsAt: resetsAt,
    })
    expect(usage?.shortPercent).toBeUndefined()
    expect(usage?.details?.map((row) => [row.group, row.windowLabel, row.usedPercent])).toEqual([
      ['Weekly limit remaining', undefined, 100],
      ['On-demand', undefined, 25],
    ])
  })

  it('has nothing to show without a reading', () => {
    expect(grokUsage(null)).toBeNull()
    expect(grokUsage({ fetchedAt: 1, buckets: [] })).toBeNull()
  })
})

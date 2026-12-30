import { describe, expect, it } from 'vitest'
import { parseGrokBilling } from './usage.js'

describe('parseGrokBilling', () => {
  // `x.ai/billing` as grok 1.0.106 answered it, for an account that spent its week.
  const billing = {
    config: {
      creditUsagePercent: 100,
      currentPeriod: {
        type: 'USAGE_PERIOD_TYPE_WEEKLY',
        start: '2026-12-05T02:47:36.075407+00:00',
        end: '2026-12-12T02:47:36.075407+00:00',
      },
      onDemandCap: { val: 0 },
      onDemandUsed: { val: 0 },
      prepaidBalance: { val: 0 },
      isUnifiedBillingUser: true,
    },
    subscription_tier: 'SuperGrok Lite',
  }

  it('reads the plan budget as a weekly bucket with its reset and the tier', () => {
    expect(parseGrokBilling(billing)).toEqual({
      plan: 'SuperGrok Lite',
      buckets: [
        {
          group: 'Grok',
          label: 'Weekly limit remaining',
          remainingPercent: 0,
          resetsAt: Date.parse('2026-12-12T02:47:36.075Z'),
        },
      ],
    })
  })

  it('shows a full weekly budget when Grok omits zero usage', () => {
    const config = {
      currentPeriod: billing.config.currentPeriod,
      onDemandCap: { val: 0 },
      onDemandUsed: { val: 0 },
    }
    const report = parseGrokBilling({ ...billing, config })
    expect(report?.buckets).toEqual([
      {
        group: 'Grok',
        label: 'Weekly limit remaining',
        remainingPercent: 100,
        resetsAt: Date.parse(config.currentPeriod.end),
      },
    ])
    expect(parseGrokBilling({ ...billing, config: { ...config, creditUsagePercent: 0 } })).toEqual(report)
  })

  it('does not infer zero from an incomplete plan or a malformed percentage', () => {
    const { currentPeriod } = billing.config
    expect(parseGrokBilling({ config: { currentPeriod } })?.buckets).toEqual([])
    expect(parseGrokBilling({ ...billing, config: {} })?.buckets).toEqual([])
    expect(parseGrokBilling({ ...billing, config: { currentPeriod, creditUsagePercent: null } })?.buckets).toEqual([])
  })

  it('adds the on-demand budget only when the account has one', () => {
    const report = parseGrokBilling({
      ...billing,
      config: { ...billing.config, creditUsagePercent: 25, onDemandCap: { val: 2000 }, onDemandUsed: { val: 500 } },
    })
    expect(report?.buckets.map((bucket) => [bucket.label, bucket.remainingPercent])).toEqual([
      ['Weekly limit remaining', 75],
      ['On-demand', 75],
    ])
  })

  it('has no buckets without a usage figure, and rejects what is not a report', () => {
    expect(parseGrokBilling({ config: {} })?.buckets).toEqual([])
    expect(parseGrokBilling({ error: 'nope' })).toBeNull()
    expect(parseGrokBilling(null)).toBeNull()
  })
})

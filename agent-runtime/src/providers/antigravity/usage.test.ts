import { describe, expect, it } from 'vitest'
import { parseAntigravityUsage, parseResetTime } from './usage.js'

describe('parseAntigravityUsage', () => {
  it('reads the reply agy_acp_server 1.5.2 actually sends', () => {
    // Captured from a live `/usage` on 2026-12-02.
    const reply =
      '### Session Usage\n- **Session total:** 44,591 tokens (prompt: 44,354, completion: 126, thinking: 111, cached: 25,247)\n\n' +
      '### Quota Limits\n- **Gemini Models**\n  *(Models within this group: Gemini 4 Hydrogen)*\n' +
      '  - **Weekly Limit Remaining:** 73% remaining (resets Dec 08, 2026, 06:31 UTC)'
    expect(parseAntigravityUsage(reply)).toEqual([
      {
        group: 'Gemini Models',
        label: 'Weekly Limit Remaining',
        remainingPercent: 73,
        resetsAt: Date.UTC(2026, 11, 8, 6, 31),
      },
    ])
  })

  it('keeps every group and the odd bucket shapes', () => {
    const reply = [
      '### Quota Limits',
      '- **Gemini Models**',
      '  - **Weekly Limit Remaining:** 91% remaining (resets Oct 02, 2026, 08:22 UTC)',
      '- **Claude and GPT models**',
      '  - **Weekly Limit Remaining:** 100% remaining',
      '  - **Daily:** Disabled: not on this plan',
      '  - **Credits:** 1,200 units remaining',
    ].join('\n')
    expect(parseAntigravityUsage(reply)).toEqual([
      { group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 91, resetsAt: Date.UTC(2026, 9, 2, 8, 22) },
      { group: 'Claude and GPT models', label: 'Weekly Limit Remaining', remainingPercent: 100 },
      { group: 'Claude and GPT models', label: 'Daily', disabled: true },
      { group: 'Claude and GPT models', label: 'Credits' },
    ])
  })

  it('says "no quota" for auth methods that have none, and "unreadable" otherwise', () => {
    expect(parseAntigravityUsage('### Quota Limits\n- Not applicable for current authentication method.')).toEqual([])
    expect(parseAntigravityUsage('### Quota Limits\n- No quota limits reported.')).toEqual([])
    expect(parseAntigravityUsage('### Quota Limits\n- Unable to retrieve quota status (timeout)')).toBeNull()
    expect(parseAntigravityUsage('### Quota Limits\n- data not available yet')).toBeNull()
    expect(parseAntigravityUsage('something else entirely')).toBeNull()
  })

  it('ignores BAIC banners that share the group line shape', () => {
    const reply = '### Quota Limits\n- **Alert:** 90% of budget used\n- **Gemini Models**\n  - **Weekly Limit Remaining:** 10% remaining'
    expect(parseAntigravityUsage(reply)).toEqual([{ group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 10 }])
  })
})

describe('parseResetTime', () => {
  it('reads the agent format as UTC and falls back to ISO', () => {
    expect(parseResetTime('Dec 08, 2026, 06:31 UTC')).toBe(Date.UTC(2026, 11, 8, 6, 31))
    expect(parseResetTime('2026-10-02T08:22:00Z')).toBe(Date.UTC(2026, 9, 2, 8, 22))
    expect(parseResetTime('soon')).toBeUndefined()
  })
})

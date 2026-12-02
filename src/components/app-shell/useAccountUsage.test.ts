import { describe, expect, it } from 'vitest';
import { orderAntigravityUsage } from '@/lib/chat-queries';
import { antigravityUsage } from './useAccountUsage';

describe('antigravityUsage', () => {
  it('puts the tightest weekly budget on the ring and lists every group', () => {
    const usage = antigravityUsage({
      fetchedAt: 1,
      buckets: [
        { group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 73, resetsAt: 100 },
        { group: 'Claude and GPT models', label: 'Weekly Limit Remaining', remainingPercent: 40, resetsAt: 200 },
      ],
    });
    expect(usage).toMatchObject({ providerId: 'antigravity', longPercent: 60, longResetsAt: 200 });
    expect(usage?.shortPercent).toBeUndefined();
    expect(usage?.details).toEqual([
      { group: 'Gemini Models', usedPercent: 27, resetsAt: 100, disabled: undefined },
      { group: 'Claude and GPT models', usedPercent: 60, resetsAt: 200, disabled: undefined },
    ]);
  });

  it('shows the five-hour window first within each model group', () => {
    const weekly = 'Weekly Limit Remaining';
    const short = 'Five Hour Limit Remaining';
    const buckets = [
      { group: 'Gemini Models', label: weekly, remainingPercent: 96 },
      { group: 'Claude and GPT models', label: weekly, remainingPercent: 100 },
      { group: 'Gemini Models', label: short, remainingPercent: 92 },
      { group: 'Claude and GPT models', label: short, remainingPercent: 100 },
    ];
    const ordered = orderAntigravityUsage({ fetchedAt: 1, buckets });
    const expected = [buckets[2], buckets[0], buckets[3], buckets[1]];
    expect(ordered?.buckets).toEqual(expected);
    expect(antigravityUsage(ordered)?.details?.map(row => [row.group, row.windowLabel]))
      .toEqual(expected.map(bucket => [bucket.group, bucket.label]));
  });

  it('has no ring without a percentage', () => {
    expect(antigravityUsage(null)).toBeNull();
    expect(antigravityUsage({ fetchedAt: 1, buckets: [{ group: 'G', label: 'Daily', disabled: true }] })).toBeNull();
  });
});

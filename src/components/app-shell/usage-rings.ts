import { useIntl } from 'react-intl';
import { formatAcpQuotaLabel } from '@/i18n/acp-quota';
import { CLOCK_24H } from '@/lib/format';
import { machineDisplayName } from '@/lib/machine-device';
import { useAccountUsage, type UsageGroup, type UsageMachine } from './useAccountUsage';

/**
 * The ring's two arcs, in degrees clockwise from 12 o'clock (drawn by
 * `UsageRing`). The top one is wide enough (104°) that a fifth spent is a
 * visible bite.
 */
export const TOP_ARC = { from: -52, to: 52 };
export const BOTTOM_ARC = { from: 80, to: 280 };

export const PROVIDER_NAME: Record<string, string> = {
  'claude-code': 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  grok: 'Grok',
};

/** 'max_20x' → 'Max 20x'. Providers report the plan as a lower-case slug. */
const planLabel = (plan: string) => {
  const words = plan.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const percentLeft = (used: number) => Math.round(Math.max(0, 100 - used));

const startOfDay = (ms: number) => {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

/**
 * "at 14:30" today, "tomorrow 09:00", otherwise "Nov 27, 10:00" — the 5-hour
 * window almost always lands on the first, the week on the last.
 */
function useResetLabel() {
  const intl = useIntl();
  return (resetsAt: number | undefined): string | null => {
    if (!resetsAt) return null;
    const time = intl.formatDate(resetsAt, { hour: '2-digit', minute: '2-digit', ...CLOCK_24H });
    const days = Math.round((startOfDay(resetsAt) - startOfDay(Date.now())) / 86_400_000);
    if (days <= 0) {
      return intl.formatMessage({ id: 'usageRail.resetsToday', defaultMessage: 'Resets at {time}' }, { time });
    }
    if (days === 1) {
      return intl.formatMessage({ id: 'usageRail.resetsTomorrow', defaultMessage: 'Resets tomorrow {time}' }, { time });
    }
    const date = intl.formatDate(resetsAt, { month: 'short', day: 'numeric' });
    return intl.formatMessage({ id: 'usageRail.resetsOn', defaultMessage: 'Resets {date}, {time}' }, { date, time });
  };
}

/** One line of the details: a window (or credits), what is left of it, when it resets. */
export interface UsageRow {
  label: string;
  value: string;
  hint?: string | null;
}

/** What the details say about one account, for the desktop popover and the phone's sheet. */
export function useUsageDetails(usage: UsageGroup): { header: string; machines: string; rows: UsageRow[] } {
  const intl = useIntl();
  const resetLabel = useResetLabel();
  const provider = PROVIDER_NAME[usage.providerId] ?? usage.providerId;
  const leftLabel = (used: number) =>
    intl.formatMessage({ id: 'usageRail.percentLeft', defaultMessage: '{percent}% left' }, { percent: percentLeft(used) });

  const rows: UsageRow[] = [];
  if (usage.details) {
    for (const row of usage.details) {
      const group = formatAcpQuotaLabel(intl, row.group, 'rail');
      rows.push({
        label: row.windowLabel ? `${group} · ${formatAcpQuotaLabel(intl, row.windowLabel, 'rail')}` : group,
        value: row.disabled
          ? intl.formatMessage({ id: 'usageRail.disabled', defaultMessage: 'Disabled' })
          : row.usedPercent === undefined
            ? intl.formatMessage({ id: 'usageRail.available', defaultMessage: 'Available' })
            : leftLabel(row.usedPercent),
        hint: resetLabel(row.resetsAt),
      });
    }
  } else {
    if (usage.shortPercent !== undefined) {
      rows.push({
        label: intl.formatMessage({ id: 'usageRail.shortTitle', defaultMessage: '5-hour limit' }),
        value: leftLabel(usage.shortPercent),
        hint: resetLabel(usage.shortResetsAt),
      });
    }
    if (usage.longPercent !== undefined) {
      rows.push({
        label: intl.formatMessage({ id: 'usageRail.longTitle', defaultMessage: 'Weekly limit' }),
        value: leftLabel(usage.longPercent),
        hint: resetLabel(usage.longResetsAt),
      });
    }
  }
  if (usage.credits) {
    rows.push({
      label: intl.formatMessage({ id: 'usageRail.credits', defaultMessage: 'Credits' }),
      value: usage.credits.unlimited
        ? intl.formatMessage({ id: 'usageRail.unlimited', defaultMessage: 'Unlimited' })
        : (usage.credits.balance ?? '—'),
    });
  }
  return {
    header: usage.plan
      ? intl.formatMessage(
          { id: 'usageRail.planHeader', defaultMessage: '{provider} · {plan} plan' },
          { provider, plan: planLabel(usage.plan) },
        )
      : provider,
    machines: usage.machines.map(machineDisplayName).join(' · '),
    rows,
  };
}

const RAIL_ORDER = ['claude-code', 'codex', 'antigravity', 'grok'] as const;

/**
 * The providers to show, in order. One still on its first read has no `groups`
 * yet (a spinner holds its place); one with nothing to report is left out.
 */
export function useUsageSlots(machines?: UsageMachine[], selected?: string | null, enabled = true) {
  const { providers, loading } = useAccountUsage(machines, selected, enabled);
  return RAIL_ORDER.flatMap((id) => {
    const groups = providers.filter((provider) => provider.providerId === id);
    return groups.length || loading[id] ? [{ id, groups }] : [];
  });
}

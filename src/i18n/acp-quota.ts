import type { IntlShape } from 'react-intl';

export function formatAcpQuotaLabel(intl: IntlShape, label: string, surface: 'panel' | 'rail'): string {
  switch (label.toLowerCase()) {
    case 'gemini models':
      return intl.formatMessage({ id: 'editor.acpQuota.gemini', defaultMessage: 'Gemini Models' });
    case 'claude and gpt models':
      return intl.formatMessage({ id: 'editor.acpQuota.claudeGpt', defaultMessage: 'Claude and GPT models' });
    case 'weekly limit remaining':
      return surface === 'rail'
        ? intl.formatMessage({ id: 'usageRail.longTitle', defaultMessage: 'Weekly limit' })
        : intl.formatMessage({ id: 'editor.codex.weekly', defaultMessage: 'Weekly' });
    case 'five hour limit remaining':
      return surface === 'rail'
        ? intl.formatMessage({ id: 'usageRail.shortTitle', defaultMessage: '5-hour limit' })
        : intl.formatMessage({ id: 'editor.codex.hours', defaultMessage: '{count} hours' }, { count: 5 });
    case 'daily':
      return intl.formatMessage({ id: 'editor.acpQuota.daily', defaultMessage: 'Daily' });
    case 'monthly limit':
      return intl.formatMessage({ id: 'editor.acpQuota.monthly', defaultMessage: 'Monthly limit' });
    case 'usage limit':
      return intl.formatMessage({ id: 'editor.acpQuota.usageLimit', defaultMessage: 'Usage limit' });
    case 'on-demand':
      return intl.formatMessage({ id: 'editor.acpQuota.onDemand', defaultMessage: 'On-demand' });
    case 'credits':
      return intl.formatMessage({ id: 'usageRail.credits', defaultMessage: 'Credits' });
    default:
      return label;
  }
}

import { FormattedMessage } from 'react-intl'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'
import type { ActivityStatus } from './types'
import { ACTIVITY_STATUS_MESSAGES } from './assistant-i18n'

const STATUS_TONES: Record<ActivityStatus, StatusTone> = {
  running: 'neutral',
  waiting: 'warn',
  done: 'ok',
  partial: 'warn',
  failed: 'error',
  stopped: 'neutral',
}

export function ActivityStatusBadge({ status }: { status: ActivityStatus }) {
  return (
    <StatusBadge tone={STATUS_TONES[status]}>
      <FormattedMessage {...ACTIVITY_STATUS_MESSAGES[status]} />
    </StatusBadge>
  )
}

export function formatClock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function isSameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b)
}

export { parseIdentity } from '@shared/assistant'

import { useIntl } from 'react-intl'
import type { DiffScope } from './types'
import { EMPTY_HINT, EMPTY_TITLE } from './constants'
import { EmptyState } from '@/components/ui/empty-state'

export function ReviewEmptyState({ scope }: { scope: DiffScope }) {
  const intl = useIntl()
  return (
    <EmptyState
      className="h-full"
      title={intl.formatMessage(EMPTY_TITLE[scope])}
      description={intl.formatMessage(EMPTY_HINT[scope])}
    />
  )
}

// ---------------------------------------------------------------------------

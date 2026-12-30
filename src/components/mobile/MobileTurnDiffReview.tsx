import { useIntl } from 'react-intl'
import { useTurnFileDiffs } from '@/lib/chat-queries'
import { MobileDiffBrowser } from './MobileDiffBrowser'

const NO_FILES: never[] = []

interface MobileTurnDiffReviewProps {
  chatId: number
  rootPath: string
  messageUid: string
  onClose?: () => void
}

export function MobileTurnDiffReview({ chatId, rootPath, messageUid, onClose }: MobileTurnDiffReviewProps) {
  const intl = useIntl()
  const { data, isPending, isFetching, isError, refetch } = useTurnFileDiffs(chatId, rootPath, messageUid)

  return (
    <MobileDiffBrowser
      title={intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' })}
      files={data?.files ?? NO_FILES}
      viewMode="stacked"
      loading={isPending}
      refreshing={isFetching}
      error={isError ? "Couldn't load review." : null}
      emptyTitle={intl.formatMessage({ id: 'review.empty.lastTurn.title', defaultMessage: 'No changes this turn' })}
      emptyDescription={intl.formatMessage({
        id: 'mobile.changes.turnEmptyDesc',
        defaultMessage: "This turn didn't modify any files.",
      })}
      loadingLabel={intl.formatMessage({ id: 'editor.chat.loadingReview', defaultMessage: 'Loading review…' })}
      onRefresh={() => void refetch()}
      onClose={onClose}
      className="h-[70vh]"
    />
  )
}

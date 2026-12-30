import { useCallback, useEffect, useState } from 'react'
import { useIntl } from 'react-intl'
import { MobileDiffBrowser, type MobileDiffFileBase } from './MobileDiffBrowser'
import { api } from '@/lib/api'

interface TurnDiffFile extends MobileDiffFileBase {
  diff: string
}

interface MobileTurnDiffReviewProps {
  chatId: number
  rootPath: string
  messageUid: string
  onClose?: () => void
}

export function MobileTurnDiffReview({ chatId, rootPath, messageUid, onClose }: MobileTurnDiffReviewProps) {
  const intl = useIntl()
  const [files, setFiles] = useState<TurnDiffFile[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await api.aiGetTurnFileDiffs(chatId, rootPath, messageUid)
      setFiles(result.files)
    } catch {
      setFiles([])
      setError("Couldn't load review.")
    } finally {
      setLoading(false)
    }
  }, [chatId, messageUid, rootPath])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const loadDiff = useCallback(async (file: TurnDiffFile) => file.diff, [])

  return (
    <MobileDiffBrowser
      title={intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' })}
      files={files}
      loadDiff={loadDiff}
      viewMode="stacked"
      loading={loading}
      refreshing={loading}
      error={error}
      emptyTitle={intl.formatMessage({ id: 'review.empty.lastTurn.title', defaultMessage: 'No changes this turn' })}
      emptyDescription={intl.formatMessage({
        id: 'mobile.changes.turnEmptyDesc',
        defaultMessage: "This turn didn't modify any files.",
      })}
      loadingLabel={intl.formatMessage({ id: 'editor.chat.loadingReview', defaultMessage: 'Loading review…' })}
      onRefresh={() => void refresh()}
      onClose={onClose}
      className="h-[70vh]"
    />
  )
}

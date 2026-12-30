import { useQuery } from '@tanstack/react-query'
import type { SnapshotSource } from '@/components/app-shell/tabs/types'
import { apiOn } from '@/lib/chat-api-context'
import { Loading, LoadFailed } from '@/components/ui/load-state'
import { useMemo } from 'react'
import { getSingularPatch } from '@pierre/diffs'
import { ReviewSurface } from '@/components/app-shell/content/ReviewTab'
import { DiffToolbarControls } from '@/components/app-shell/content/review/ReviewToolbar'
import { DiffStats } from '@/components/app-shell/content/review/DiffStats'
import { countDiffMetrics, normalizePatch } from '@/components/app-shell/content/review/diff-utils'
import type { FileChange, ReviewRefs } from '@/components/app-shell/content/review/types'
import { FormattedMessage } from 'react-intl'

// Both sources are immutable patches. Never expand them from live workspace files.
const snapshot: ReviewRefs = { scope: 'lastTurn' }
type Delivery = { patch: string } | { files: { path: string; diff: string }[] }

function reviewFiles(source: Delivery): FileChange[] {
  const entries =
    'files' in source ? source.files : source.patch.split(/\n(?=diff --git )/).map((diff) => ({ path: '', diff }))
  return entries
    .filter((f) => f.diff.trim())
    .map(({ path, diff }) => {
      const patch = getSingularPatch(normalizePatch(path, diff))
      const status = patch.type === 'new' ? 'A' : patch.type === 'deleted' ? 'D' : patch.prevName ? 'R' : 'M'
      return { path: path || patch.name, status, diff, ...countDiffMetrics(diff) }
    })
}

export default function DeliveryDiff({
  source,
  refreshing,
  refresh,
}: {
  source: Delivery
  refreshing: boolean
  refresh: () => void
}) {
  const files = useMemo(() => {
    try {
      return reviewFiles(source)
    } catch {
      return null
    }
  }, [source])
  if (!files) {
    const raw = 'patch' in source ? source.patch : source.files.map((f) => normalizePatch(f.path, f.diff)).join('\n')
    return <pre className="overflow-auto whitespace-pre-wrap break-all p-3 text-xs">{raw}</pre>
  }
  if (!files.length)
    return (
      <p className="p-3 text-xs text-muted-foreground">
        <FormattedMessage id="project.delivery.noTextChanges" defaultMessage="No text changes." />
      </p>
    )
  return (
    <ReviewSurface
      loadedFiles={files}
      refs={snapshot}
      rootPath=""
      isRefreshing={refreshing}
      onRefresh={refresh}
      renderToolbar={(controls, totals) => (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 py-1 text-xs">
          <DiffStats additions={totals.additions} deletions={totals.deletions} />
          <DiffToolbarControls {...controls} className="ml-auto" />
        </div>
      )}
    />
  )
}

export function SnapshotReview({ source }: { source: SnapshotSource }) {
  const { nodeId, chatId, linkId } = source
  const query = useQuery({
    queryKey: ['delivery-review', source],
    queryFn: async (): Promise<Delivery> => {
      const api = apiOn(nodeId)
      if ('messageUid' in source) return api.threadChanges(chatId, linkId, source.messageUid)
      const { url, head, base } = source
      const result = await api.threadPull(chatId, linkId, { action: 'diff', url, head, base })
      return { patch: result.diff ?? '' }
    },
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  })
  if (query.isPending) return <Loading />
  if (query.isError)
    return (
      <div className="p-3 text-sm">
        <FormattedMessage
          id="project.delivery.changesUnavailable"
          defaultMessage="Changes unavailable. Reopen the latest version."
        />
        <LoadFailed retry={query.refetch} />
      </div>
    )
  return (
    <DeliveryDiff
      key={'url' in source ? source.url + source.head + source.base : source.messageUid}
      source={query.data}
      refreshing={query.isFetching}
      refresh={() => void query.refetch()}
    />
  )
}

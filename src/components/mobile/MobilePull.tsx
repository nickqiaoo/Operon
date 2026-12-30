import { useCallback, useEffect, useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Check, ExternalLink, MessageSquare } from 'lucide-react'
import { toast } from 'sonner'
import { parsePullUrl, type PullFile, type PullFiles } from '@shared/code-review'
import { DiffStats, diffStatsText } from '@/components/app-shell/content/review/DiffStats'
import { mergeBlockMessages } from '@/components/code-review/merge-messages'
import type { FileCards } from '@/components/code-review/diff-model'
import { GithubLink } from '@/components/code-review/PullChanges'
import { PullFacts } from '@/components/code-review/PullFacts'
import { PullText } from '@/components/code-review/PullOverviewPane'
import { MergeDialog, SubmitReviewDialog } from '@/components/code-review/ReviewDialogs'
import { messageOf, usePullCards, usePullReview } from '@/components/code-review/use-pull-review'
import { Button } from '@/components/ui/button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { usePageBack } from '@/hooks/useAndroidBackButton'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { basename } from '@/lib/workspace-files'
import { useCodeReviewStore } from '@/stores/code-review-store'
import {
  MobilePageBar,
  NATIVE_FOOTER_SPACE,
  useFloatingHeaderOffset,
  useNativeFloatingControls,
  type MobileHeaderFooter,
  type MobileHeaderSegments,
} from './MobileHeader'
import { MobilePullFile } from './MobilePullFile'
import { PullToRefresh } from './PullToRefresh'

type View = 'overview' | 'changes'

/** What its top bar calls a pull request: there before it is loaded. */
export function pullName(url: string): { number: string; repo: string } {
  const ref = parsePullUrl(url)
  return ref ? { number: `#${ref.number}`, repo: `${ref.owner}/${ref.repo}` } : { number: url, repo: '' }
}

/** One pull request, and over it one of its files. Mounted per URL, so nothing of one shows on the next. */
export function MobilePull({
  url,
  active,
  keyboardOpen,
  onBack,
}: {
  url: string
  active: boolean
  keyboardOpen: boolean
  onBack: () => void
}) {
  const intl = useIntl()
  const offset = useFloatingHeaderOffset()
  const nativeFloating = useNativeFloatingControls()
  const [view, setView] = useState<View>('overview')
  // Stays once opened: coming back finds the same scroll.
  const [seenChanges, setSeenChanges] = useState(false)
  const [dialog, setDialog] = useState<'submit' | 'merge' | null>(null)
  const { pull, pr, files, threads, report, write, pending, sendable, head, block, canSubmit, filesError, refresh } =
    usePullReview(url, { active, changes: seenChanges })
  const changes = usePullCards({ url, changes: files.data, threads, report, write })
  const [path, setPath] = useState<string | null>(null)
  const file = path === null ? undefined : changes.byPath.get(path)
  const closeFile = useCallback(() => setPath(null), [])
  const previewing = usePageBack(!!file, closeFile)
  const shown = !file || previewing

  // The page ends at the keyboard; what is being typed in moves up with it.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!keyboardOpen) return
    const field = document.activeElement
    if (field && root.current?.contains(field)) field.scrollIntoView({ block: 'center' })
  }, [keyboardOpen])

  const { number, repo } = pullName(url)
  const showActions = !keyboardOpen && !!pr && (canSubmit || pr.state === 'OPEN')
  const selectView = (next: View) => {
    setView(next)
    if (next === 'changes') setSeenChanges(true)
  }

  // Native iOS Liquid Glass controls: segmented switch below the nav bar and
  // floating bottom action pills over the scrolling page.
  const nativeSegments: MobileHeaderSegments | undefined =
    nativeFloating && pr
      ? {
          selected: view,
          onSelect: (id) => {
            if (id === 'overview' || id === 'changes') selectView(id)
          },
          items: [
            { id: 'overview', label: intl.formatMessage({ id: 'codeReview.overview', defaultMessage: 'Overview' }) },
            {
              id: 'changes',
              label: intl.formatMessage({ id: 'codeReview.changes', defaultMessage: 'Changes' }),
              ...diffStatsText(intl, pr),
            },
          ],
        }
      : undefined

  const nativeFooter: MobileHeaderFooter | undefined =
    nativeFloating && showActions && !dialog && pr
      ? {
          actions: [
            ...(canSubmit
              ? [
                  {
                    id: 'submit',
                    label: intl.formatMessage({ id: 'codeReview.submit', defaultMessage: 'Submit review' }),
                    badge: pending.length > 0 ? String(pending.length) : undefined,
                    onClick: () => setDialog('submit'),
                  },
                ]
              : []),
            ...(pr.state === 'OPEN'
              ? [
                  {
                    id: 'merge',
                    label: intl.formatMessage({ id: 'codeReview.merge', defaultMessage: 'Merge' }),
                    symbol: 'GitMerge',
                    muted: !!block,
                    onClick: () =>
                      block ? toast.info(intl.formatMessage(mergeBlockMessages[block])) : setDialog('merge'),
                  },
                ]
              : []),
          ],
        }
      : undefined

  const pad = nativeFloating
    ? {
        paddingTop: offset ? `calc(${offset} + 3.5rem)` : '3.5rem',
        paddingBottom: showActions ? NATIVE_FOOTER_SPACE : 'max(env(safe-area-inset-bottom), 1.5rem)',
      }
    : { paddingBottom: '1.5rem' }
  const indicatorTop = nativeFloating ? (offset ? `calc(${offset} + 3rem)` : '3rem') : undefined

  return (
    <div ref={root} className="h-full" style={{ paddingBottom: 'var(--keyboard-height, 0px)' }}>
      <div hidden={!shown} className="flex h-full min-h-0 flex-col">
        {active && shown && (
          <MobilePageBar
            navigation={{ title: number, subtitle: repo, onBack }}
            segments={nativeSegments}
            footer={nativeFooter}
            actions={[
              {
                id: 'github',
                label: intl.formatMessage({ id: 'project.pull.viewOnGitHub', defaultMessage: 'View on GitHub' }),
                icon: <ExternalLink />,
                symbol: 'safari',
                onClick: () => openExternalUrl(url),
              },
            ]}
          />
        )}
        {!pr ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
            {pull.isError ? (
              <>
                <LoadFailed retry={pull.refetch} />
                <p className="max-w-full break-words text-[13px] text-muted-foreground">{messageOf(pull.error)}</p>
              </>
            ) : (
              <Loading />
            )}
          </div>
        ) : (
          <>
            {!nativeFloating && (
              <div
                className="shrink-0 px-4 pb-2"
                style={{ paddingTop: offset ? `calc(${offset} + 0.75rem)` : '0.75rem' }}
              >
                <SegmentedControl<View>
                  className="w-full"
                  value={view}
                  aria-label={intl.formatMessage({ id: 'codeReview.view', defaultMessage: 'View' })}
                  onValueChange={selectView}
                  options={[
                    {
                      value: 'overview',
                      label: intl.formatMessage({ id: 'codeReview.overview', defaultMessage: 'Overview' }),
                    },
                    {
                      value: 'changes',
                      label: (
                        <span className="flex items-center gap-1.5">
                          <FormattedMessage id="codeReview.changes" defaultMessage="Changes" />
                          <DiffStats compact additions={pr.additions} deletions={pr.deletions} />
                        </span>
                      ),
                    },
                  ]}
                />
              </div>
            )}
            <div hidden={view !== 'overview'} className="flex min-h-0 flex-1 flex-col">
              <PullToRefresh
                onRefresh={refresh}
                indicatorTop={indicatorTop}
                className={cn('overflow-x-hidden px-4', !nativeFloating && 'pt-3')}
                style={pad}
              >
                <PullText
                  pr={pr}
                  write={write}
                  facts={
                    <div className="pb-5">
                      <PullFacts card pr={pr} write={write} />
                    </div>
                  }
                />
              </PullToRefresh>
            </div>
            {seenChanges && (
              <div hidden={view !== 'changes'} className="flex min-h-0 flex-1 flex-col">
                <PullToRefresh onRefresh={refresh} indicatorTop={indicatorTop} className="px-2" style={pad}>
                  {files.data ? (
                    <FileList url={url} data={files.data} cards={changes.cards} seen={changes.seen} onOpen={setPath} />
                  ) : filesError ? (
                    <div className="px-4 text-center">
                      <LoadFailed retry={files.refetch} />
                      <p className="break-words text-[13px] text-muted-foreground">{filesError}</p>
                    </div>
                  ) : (
                    <Loading />
                  )}
                </PullToRefresh>
              </div>
            )}
            {!nativeFloating && showActions && (
              <div
                className="flex shrink-0 gap-2 border-t border-border/40 px-4 pt-2"
                style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.5rem)' }}
              >
                {canSubmit && (
                  <Button variant="secondary" className="h-11 flex-1 gap-1.5" onClick={() => setDialog('submit')}>
                    <FormattedMessage id="codeReview.submit" defaultMessage="Submit review" />
                    {pending.length > 0 && <span className="tabular-nums text-muted-foreground">{pending.length}</span>}
                  </Button>
                )}
                {/* Where nothing can hover, only a tap can ask why not. */}
                {pr.state === 'OPEN' && (
                  <Button
                    variant="secondary"
                    aria-disabled={!!block}
                    className={cn('h-11 flex-1', block && 'text-muted-foreground')}
                    onClick={() =>
                      block ? toast.info(intl.formatMessage(mergeBlockMessages[block])) : setDialog('merge')
                    }
                  >
                    <FormattedMessage id="codeReview.merge" defaultMessage="Merge" />
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {file && files.data && (
        <div hidden={previewing} className="h-full">
          <MobilePullFile
            key={file.path}
            url={url}
            file={file}
            changes={files.data}
            review={changes}
            active={active && !previewing}
            keyboardOpen={keyboardOpen}
            onBack={closeFile}
            onOpen={setPath}
          />
        </div>
      )}
      {pr && (
        <SubmitReviewDialog
          open={dialog === 'submit'}
          pr={pr}
          head={head}
          comments={sendable}
          left={pending.length - sendable.length}
          write={write}
          onClose={() => setDialog(null)}
        />
      )}
      {pr && (
        <MergeDialog
          open={dialog === 'merge'}
          pr={pr}
          head={pr.headRefOid}
          write={write}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}

function FileList({
  url,
  data,
  cards,
  seen,
  onOpen,
}: {
  url: string
  data: PullFiles
  cards: ReadonlyMap<string, FileCards>
  seen: ReadonlySet<string>
  onOpen: (path: string) => void
}) {
  return (
    <>
      <p className="flex items-center gap-3 px-3 py-2 text-[13px] text-muted-foreground">
        <span className="shrink-0 tabular-nums">
          <FormattedMessage
            id="codeReview.viewedCount"
            defaultMessage="{viewed}/{total} viewed"
            values={{ viewed: seen.size, total: data.files.length }}
          />
        </span>
        {data.truncated && (
          <span className="flex min-w-0 items-center gap-1.5 text-status-warn">
            <span className="truncate">
              <FormattedMessage id="codeReview.truncated" defaultMessage="Only the first 3,000 files" />
            </span>
            <GithubLink url={`${url}/files`} />
          </span>
        )}
      </p>
      {data.files.map((file) => (
        <FileRow
          key={file.path}
          url={url}
          file={file}
          comments={commentCount(cards.get(file.path))}
          seen={seen.has(file.path)}
          onOpen={onOpen}
        />
      ))}
    </>
  )
}

/** What there is still to read in a file. */
function commentCount(cards: FileCards | undefined): number {
  if (!cards) return 0
  return [...cards.loose, ...[...cards.lines.values()].flat()].filter(
    (card) => card.kind !== 'thread' || !card.thread.isResolved,
  ).length
}

function FileRow({
  url,
  file,
  comments,
  seen,
  onOpen,
}: {
  url: string
  file: PullFile
  comments: number
  seen: boolean
  onOpen: (path: string) => void
}) {
  const intl = useIntl()
  const name = basename(file.path)
  const folder = file.path.slice(0, -name.length - 1)
  return (
    <div className="flex items-center [contain-intrinsic-size:auto_56px] [content-visibility:auto]">
      <button
        type="button"
        onClick={() => onOpen(file.path)}
        className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-left active:bg-row-hover"
      >
        <span className="w-3 shrink-0 text-center font-mono text-[13px] text-muted-foreground">{file.status}</span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block truncate text-[15px]',
              seen ? 'text-muted-foreground' : 'font-medium text-foreground/90',
            )}
          >
            {name}
          </span>
          {folder && <span className="block truncate text-[13px] text-muted-foreground">{folder}</span>}
        </span>
        {comments > 0 && (
          <span
            className="flex shrink-0 items-center gap-1 text-[13px] tabular-nums text-muted-foreground"
            aria-label={intl.formatMessage(
              { id: 'codeReview.file.comments', defaultMessage: '{count, plural, one {# comment} other {# comments}}' },
              { count: comments },
            )}
          >
            <MessageSquare aria-hidden className="size-3.5" />
            {comments}
          </span>
        )}
        {(file.additions > 0 || file.deletions > 0) && (
          <span className="shrink-0 text-[13px]">
            <DiffStats compact additions={file.additions} deletions={file.deletions} />
          </span>
        )}
      </button>
      <button
        type="button"
        aria-pressed={seen}
        aria-label={`${intl.formatMessage({ id: 'codeReview.viewed', defaultMessage: 'Viewed' })}: ${file.path}`}
        onClick={() => useCodeReviewStore.getState().setViewed(url, file.path, seen ? null : file.sha)}
        className="grid size-11 shrink-0 place-items-center rounded-full active:bg-row-hover"
      >
        <span
          className={cn(
            'grid size-5 place-items-center rounded-full border',
            seen ? 'border-transparent bg-foreground text-background' : 'border-foreground/25',
          )}
        >
          {seen && <Check className="size-3.5" strokeWidth={2.5} />}
        </span>
      </button>
    </div>
  )
}

import { useCallback, useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useTransform } from 'motion/react'
import { ChevronLeft, Copy, Ellipsis, ExternalLink, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import type { ReviewFinding } from '@shared/code-review'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { DiffStats } from '@/components/app-shell/content/review/DiffStats'
import type { ReviewJump } from '@/components/app-shell/content/review/review-extras'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { mergeBlockMessages } from './merge-messages'
import { useSidebarOpenness, useWiderThan } from './parts'
import { PullChanges } from './PullChanges'
import { FACTS_WIDTH, PullOverviewPane } from './PullOverviewPane'
import { ReviewAssistant } from './ReviewAssistant'
import { MergeDialog, SubmitReviewDialog } from './ReviewDialogs'
import { messageOf, usePullReview } from './use-pull-review'
import { useReviewAssistant } from './use-review-assistant'
import { useLatest } from '@/hooks/useLatest'

type View = 'overview' | 'changes'
const FLOATING = 'no-drag liquid-glass h-8 gap-1.5 rounded-full text-foreground/85'

/** One pull request. Mounted per URL, so nothing of one shows on the next. */
export function PullDetail({
  url,
  title: knownTitle,
  active,
  onBack,
}: {
  url: string
  /** What the list calls it, until it is loaded. */
  title?: string
  active: boolean
  /** Set where the list has no room beside it. */
  onBack?: () => void
}) {
  const intl = useIntl()
  const [view, setView] = useState<View>('overview')
  // Stays once opened: coming back finds the same scroll and the same files open.
  const [seenChanges, setSeenChanges] = useState(false)
  const [jump, setJump] = useState<ReviewJump>()
  const [dialog, setDialog] = useState<'submit' | 'merge' | null>(null)
  const {
    pull,
    pr,
    files,
    threads,
    report,
    write,
    pending,
    sendable,
    head,
    block,
    canSubmit,
    filesError,
    refreshing,
    ...review
  } = usePullReview(url, { active, changes: seenChanges })
  const title = pr?.title ?? knownTitle ?? url.replace('https://github.com/', '')
  const assistant = useReviewAssistant(url, title)
  const collapsed = useAppShellStore((s) => s.sidebarCollapsed)
  const panel = useCodeReviewStore((s) => s.assistant)

  const show = useCallback((next: View) => {
    setView(next)
    if (next === 'changes') setSeenChanges(true)
  }, [])
  const filesNowRef = useLatest(files.data)
  const openLine = useCallback(
    ({ path, side, line }: Pick<ReviewFinding, 'path' | 'side' | 'line'>): boolean => {
      // With no list yet the diff looks for it once it is there.
      if (filesNowRef.current && !filesNowRef.current.files.some((file) => file.path === path)) {
        toast.info(
          intl.formatMessage(
            { id: 'codeReview.notInDiff', defaultMessage: '{path} is not part of this pull request' },
            { path },
          ),
        )
        return false
      }
      show('changes')
      setJump({ path, side, line, nonce: Date.now() })
      return true
    },
    [filesNowRef, intl, show],
  )

  const refresh = () => void review.refresh()
  const askRef = useLatest(assistant.ask)
  const ask = useCallback((text: string) => void askRef.current(text), [askRef])
  const backLabel = intl.formatMessage({ id: 'codeReview.back', defaultMessage: 'All pull requests' })
  const moreLabel = intl.formatMessage({ id: 'codeReview.more', defaultMessage: 'More' })

  const root = useRef<HTMLDivElement>(null)
  const canDock = useWiderThan(root, 800)
  const state = panel === 'docked' && !canDock ? 'floating' : panel
  // With the sidebar open there are two columns at the left already; a third at the right crowds the text.
  const content = useRef<HTMLDivElement>(null)
  const roomy = useWiderThan(content, 700, true)
  const openness = useSidebarOpenness()
  const aside = useTransform(() => (roomy ? 1 - openness.get() : 0))
  // The switch goes from the left edge to the middle of the text, which has the facts at its right.
  const columns = useTransform(() => {
    const open = openness.get()
    // This share of the free room goes to its left: none of it when open, half when closed, evenly in between.
    return `${(1 - open) / (1 + open)}fr auto 1fr ${FACTS_WIDTH * aside.get()}px`
  })

  return (
    <div ref={root} className="relative flex min-h-0 min-w-0 flex-1">
      <div ref={content} className="relative flex min-w-0 flex-1 flex-col">
        {!pr ? (
          <Centered>
            {pull.isError ? (
              <div className="max-w-sm px-6 text-center">
                <LoadFailed retry={pull.refetch} />
                <p className="break-words text-xs text-muted-foreground">{messageOf(pull.error)}</p>
              </div>
            ) : (
              <Loading />
            )}
          </Centered>
        ) : (
          <>
            <div className={cn('flex min-h-0 flex-1 flex-col', view !== 'overview' && 'hidden')}>
              <PullOverviewPane pr={pr} write={write} column={collapsed && roomy} aside={aside} />
            </div>
            {seenChanges && (
              <div className={cn('flex min-h-0 flex-1 flex-col pt-10', view !== 'changes' && 'hidden')}>
                <PullChanges
                  url={url}
                  changes={files.data}
                  threads={threads}
                  report={report}
                  error={filesError}
                  refreshing={refreshing}
                  onRefresh={refresh}
                  write={write}
                  ask={ask}
                  jump={jump}
                />
              </div>
            )}
          </>
        )}
        {/* Over the page, which scrolls under it; after it, or its buttons would be part of what drags the window. */}
        <TitlebarRow
          clearSidebarToggle={!!onBack}
          defaultPadding="0.75rem"
          style={{ gridTemplateColumns: columns }}
          className="drag-region pointer-events-none absolute inset-x-0 top-0 z-20 grid h-10 items-center pr-3 [&>*]:pointer-events-auto"
        >
          <span className="flex">
            {onBack && (
              <Button
                variant="ghost"
                size="icon"
                className={cn(FLOATING, 'mr-2 w-8')}
                aria-label={backLabel}
                title={backLabel}
                onClick={onBack}
              >
                <ChevronLeft className="size-4" />
              </Button>
            )}
          </span>
          <span className="no-drag liquid-glass flex rounded-full">
            <SegmentedControl<View>
              className="bg-transparent [&>button]:rounded-full"
              value={view}
              onValueChange={show}
              aria-label={intl.formatMessage({ id: 'codeReview.view', defaultMessage: 'View' })}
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
                      {pr && <DiffStats compact additions={pr.additions} deletions={pr.deletions} />}
                    </span>
                  ),
                },
              ]}
            />
          </span>
          <div className="col-span-2 flex pl-2 shrink-0 justify-self-end items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(FLOATING, 'w-8')}
                  aria-label={moreLabel}
                  title={moreLabel}
                >
                  <Ellipsis className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem className="gap-2" onSelect={() => openExternalUrl(url)}>
                  <ExternalLink className="size-3.5" />
                  <FormattedMessage id="project.pull.viewOnGitHub" defaultMessage="View on GitHub" />
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="gap-2"
                  onSelect={() =>
                    void navigator.clipboard
                      .writeText(url)
                      .then(() =>
                        toast.success(
                          intl.formatMessage({ id: 'codeReview.linkCopied', defaultMessage: 'Link copied' }),
                        ),
                      )
                  }
                >
                  <Copy className="size-3.5" />
                  <FormattedMessage id="codeReview.copyLink" defaultMessage="Copy link" />
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2" onSelect={refresh}>
                  <RefreshCw className="size-3.5" />
                  <FormattedMessage id="common.refresh" defaultMessage="Refresh" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {canSubmit && (
              <Button variant="ghost" size="sm" className={FLOATING} onClick={() => setDialog('submit')}>
                <FormattedMessage id="codeReview.submit" defaultMessage="Submit review" />
                {pending.length > 0 && <span className="tabular-nums text-muted-foreground">{pending.length}</span>}
              </Button>
            )}
            {pr?.state === 'OPEN' && (
              // A disabled button has no tooltip of its own.
              <span title={block ? intl.formatMessage(mergeBlockMessages[block]) : undefined}>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(FLOATING, 'disabled:text-muted-foreground disabled:opacity-100')}
                  disabled={!!block}
                  onClick={() => setDialog('merge')}
                >
                  <FormattedMessage id="codeReview.merge" defaultMessage="Merge" />
                </Button>
              </span>
            )}
          </div>
        </TitlebarRow>
      </div>
      <ReviewAssistant
        url={url}
        title={title}
        assistant={assistant}
        state={state}
        visible={active}
        onOpenLine={openLine}
      />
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

const Centered = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center">{children}</div>
)

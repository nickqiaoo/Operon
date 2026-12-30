import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { TouchSafeVirtualizer } from '@/components/diff/TouchSafeVirtualizer'
import type { FileDiffOptions } from '@pierre/diffs'
import { PIERRE_HIGHLIGHTER, PIERRE_THEME } from '@shared/tool-rendering/pierre-theme'
import { PIERRE_PARSE_DIFF_OPTIONS } from '@shared/tool-rendering/diff'
import { cn } from '@/lib/utils'
import { confirmDialog } from '@/lib/confirm-dialog'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { gitKeys, resolveDefaultBase, useGitRepoInvalidation, usePrForBranch, usePrRepoStatus } from '@/lib/git-queries'
import { turnDiffKeys, useLatestChangedTurnUid } from '@/lib/chat-queries'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useThemeStore } from '@/stores/theme-store'
import { useReviewDisplayStore } from '@/stores/review-display-store'
import { resolveReviewTurnUid, useReviewTurnStore } from '@/stores/review-turn-store'
import type { CommentMeta } from '@/components/editor/comments/useLineComments'
import { PANEL_ANIMATION_DURATION, SIDE_FILE_TREE_DEFAULT_WIDTH, clampSideFileTreeWidth } from '../constants'
import { ResizeHandle } from '../ResizeHandle'
import { CommitDialog } from './CommitDialog'
import { CreatePrDialog } from './CreatePrDialog'
import { usePrCreation } from './use-pr-creation'
import type { BulkAction, DiffScope, FileAction, FileChange, ReviewRefs } from './review/types'
import {
  DIFF_SCROLLBAR_CSS,
  LARGE_DIFF_CHANGED_BYTE_THRESHOLD,
  LARGE_DIFF_CHANGED_LINE_THRESHOLD,
  LARGE_DIFF_FILE_COUNT_THRESHOLD,
} from './review/constants'
import { sortFileChangesInTreeOrder } from './review/diff-utils'
import { loadReview } from './review/load-review'
import { ReviewToolbar, type DiffToolbarControlsProps, type ReviewToolbarProps } from './review/ReviewToolbar'
import { ChangedFilesTree } from './review/ChangedFilesTree'
import { CappedDiff, FileSection } from './review/FileSection'
import { BulkActionPill, RevertAllConfirmDialog } from './review/BulkActionPill'
import { ReviewEmptyState } from './review/ReviewEmptyState'
import { ReviewExtrasContext, lineOffset, type ReviewExtras, type ReviewJump } from './review/review-extras'
import { Button } from '@/components/ui/button'
import { useResettableState } from '@/hooks/useResettableState'

interface ReviewTabProps {
  tabId: string
  rootPath: string
  initialScope?: DiffScope
  workspaceId?: number
}

function withCollapsed(paths: Set<string>, path: string, collapsed: boolean): Set<string> {
  const next = new Set(paths)
  if (collapsed) next.add(path)
  else next.delete(path)
  return next
}

export function ReviewTab({ tabId, rootPath, initialScope = 'unstaged', workspaceId }: ReviewTabProps) {
  const nodeId = useChatNodeId()
  const api = useChatApi()
  const intl = useIntl()
  const [scope, setScope, resetScope] = useResettableState<DiffScope>(initialScope)
  // Set by the chat panel's "Review" action: which chat's latest turn to show.
  const turnTarget = useReviewTurnStore((s) => s.byRoot[rootPath])
  const turnChatId = turnTarget?.chatId ?? null
  const latestTurnUid = useLatestChangedTurnUid(turnChatId ?? undefined, rootPath)
  const turnMessageUid = resolveReviewTurnUid(turnTarget, latestTurnUid)
  // Switch to the Last-turn scope each time the Review button is pressed: a press makes a new target.
  const [shownTarget, setShownTarget] = useState<typeof turnTarget>()
  if (shownTarget !== turnTarget) {
    setShownTarget(turnTarget)
    if (turnTarget) resetScope('lastTurn')
  }
  // Range-scope selections: base branch for `branch`, commit sha for `commit`.
  const [baseBranch, setBaseBranch] = useState<string | null>(null)
  const [commitSha, setCommitSha] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  // Live updates: subscribe this repo to the git-repo-watcher and invalidate
  // its `['git', root]` queries whenever the working tree / git internals
  // change on disk — external `git commit`s, fetches and outside edits all
  // refresh the diff without polling.
  useGitRepoInvalidation(rootPath)

  // Resolve the default base branch the first time the branch scope is opened.
  useEffect(() => {
    if (scope !== 'branch' || baseBranch != null) return
    let cancelled = false
    void resolveDefaultBase(rootPath, api).then((base) => {
      if (!cancelled) setBaseBranch(base)
    })
    return () => {
      cancelled = true
    }
  }, [scope, baseBranch, rootPath, api])

  // Default the commit scope to the latest commit on HEAD.
  useEffect(() => {
    if (scope !== 'commit' || commitSha != null) return
    let cancelled = false
    void api.gitCommits(rootPath, 1).then((commits) => {
      if (!cancelled && commits[0]) setCommitSha(commits[0].sha)
    })
    return () => {
      cancelled = true
    }
  }, [scope, commitSha, rootPath, api])

  // Range scopes need their selection resolved before the query can run.
  const variant =
    scope === 'branch'
      ? (baseBranch ?? '')
      : scope === 'commit'
        ? (commitSha ?? '')
        : scope === 'lastTurn'
          ? `${turnChatId ?? ''}:${turnMessageUid ?? ''}:${turnTarget?.linkId ?? ''}`
          : ''
  const queryEnabled =
    scope === 'unstaged' ||
    scope === 'staged' ||
    (scope === 'branch' && baseBranch != null) ||
    (scope === 'commit' && commitSha != null) ||
    (scope === 'lastTurn' && turnChatId != null)

  const reviewQuery = useQuery({
    queryKey: onNode(gitKeys.review(rootPath, scope, variant), nodeId),
    queryFn: () =>
      loadReview(
        rootPath,
        scope,
        {
          baseBranch,
          commitSha,
          turnChatId,
          turnMessageUid,
          linkId: turnTarget?.linkId,
        },
        api,
      ),
    enabled: queryEnabled,
    staleTime: 5_000,
  })

  // `data` is kept across refetches of the same key, so watcher-driven reloads
  // swap the diff in place (no flash); only a scope/repo switch shows loading.
  const branch = reviewQuery.data?.branch ?? null
  const refs = useMemo(() => reviewQuery.data?.refs ?? { scope }, [reviewQuery.data?.refs, scope])
  const error =
    reviewQuery.error == null
      ? null
      : reviewQuery.error instanceof Error
        ? reviewQuery.error.message
        : intl.formatMessage({
            id: 'review.failedToLoad',
            defaultMessage: 'Failed to load changes',
          })

  const queryClient = useQueryClient()
  const [confirmRevertAll, setConfirmRevertAll] = useState(false)
  const [commitDialogOpen, setCommitDialogOpen] = useState(false)
  const [prDialogOpen, setPrDialogOpen] = useState(false)

  // Why "Create Pull Request" is unavailable, checked in the order Codex checks
  // it (localConversationPage.createPullRequest* in its bundle): loading first
  // so a pending query is never reported as a missing remote, then the repo,
  // then the credential, then the branch facts. Null = it can run.
  const { data: prRepo, isPending: prRepoLoading } = usePrRepoStatus(rootPath)
  const prBlockedReason = useMemo(() => {
    // Literal formatMessage calls, not a `t()` wrapper: formatjs only extracts
    // object literals, and a wrapper would silently leave these untranslated.
    if (prRepoLoading || !prRepo) {
      return intl.formatMessage({
        id: 'review.pr.pushStatusLoading',
        defaultMessage: 'Loading push status…',
      })
    }
    if (!prRepo.isRepo) {
      return intl.formatMessage({
        id: 'review.pr.noRepo',
        defaultMessage: 'No git repository found',
      })
    }
    if (!prRepo.owner || !prRepo.repo) {
      return intl.formatMessage({
        id: 'review.pr.noGithubRemote',
        defaultMessage: 'No GitHub remote',
      })
    }
    // gh is the only way a PR gets created — including the browser hand-off,
    // which still has to push the branch first.
    if (!prRepo.ghInstalled) {
      return intl.formatMessage({
        id: 'review.pr.installGh',
        defaultMessage: 'Install GitHub CLI (gh) to create PRs',
      })
    }
    if (!prRepo.ghAuthenticated) {
      return intl.formatMessage({
        id: 'review.pr.authGh',
        defaultMessage: 'Authenticate GitHub CLI: run `gh auth login`',
      })
    }
    if (!prRepo.currentBranch) {
      return intl.formatMessage({
        id: 'review.pr.branchMissing',
        defaultMessage: 'Branch information unavailable',
      })
    }
    if (!prRepo.defaultBranch) {
      return intl.formatMessage({
        id: 'review.pr.defaultBranchMissing',
        defaultMessage: 'Default branch information unavailable',
      })
    }
    if (prRepo.currentBranch === prRepo.defaultBranch) {
      return intl.formatMessage({
        id: 'review.pr.switchBranch',
        defaultMessage: 'Checkout a feature branch before creating a PR',
      })
    }
    return null
  }, [prRepo, prRepoLoading, intl])

  const pendingChangeCount = prRepo?.isRepo ? prRepo.stagedCount + prRepo.unstagedCount + prRepo.untrackedCount : 0
  // A branch with no upstream still has something to push (itself), so "clean"
  // is not enough on its own to say there is nothing to do.
  const hasSomethingToPush = (prRepo?.ahead ?? 0) > 0 || prRepo?.hasUpstream === false
  const commitBlockedReason =
    prRepo?.isRepo && pendingChangeCount === 0 && !hasSomethingToPush
      ? intl.formatMessage({
          id: 'review.commit.nothingToDo',
          defaultMessage: 'No changes to commit or push',
        })
      : null

  // Codex's rule: the button offers what the repo is actually waiting for.
  // Nothing to commit and nothing unpushed means the next useful step is the PR.
  const primaryGitAction =
    commitBlockedReason != null && prBlockedReason == null ? ('pr' as const) : ('commit' as const)

  // Note that a missing `gh` is deliberately NOT a blocker: the dialog still
  // offers "Open PR in browser", which needs no credentials at all.

  // Once a PR exists for this branch, "Create PR" would just be rejected as a
  // duplicate — the button links to it instead.
  const { data: branchPr } = usePrForBranch(
    rootPath,
    prRepo?.currentBranch ?? null,
    !!prRepo?.ghAuthenticated && prBlockedReason == null,
  )

  const prRun = usePrCreation(rootPath)

  // Stage/unstage/revert run through the existing porcelain endpoints; the
  // watcher also fires on the resulting index/working-tree change, but we
  // invalidate eagerly so the diff updates the instant the request resolves.
  const refreshGit = useCallback(
    () => queryClient.invalidateQueries({ queryKey: gitKeys.all(rootPath) }),
    [queryClient, rootPath],
  )

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true)
    await Promise.all([
      refreshGit(),
      // Last turn is resolved from the chat's turn list, not from git.
      turnChatId == null
        ? undefined
        : queryClient.invalidateQueries({ queryKey: turnDiffKeys.detail(turnChatId, rootPath) }),
    ]).finally(() => setIsRefreshing(false))
  }, [queryClient, refreshGit, rootPath, turnChatId])

  const reviewFiles = reviewQuery.data?.files
  const runFileAction = useCallback(
    async (path: string, action: FileAction) => {
      if (action === 'revert') {
        const untracked = reviewFiles?.find((file) => file.path === path)?.status === '?'
        if (
          !(await confirmDialog({
            title: intl.formatMessage(
              { id: 'review.revertFile.title', defaultMessage: 'Revert “{name}”?' },
              { name: path.slice(path.lastIndexOf('/') + 1) },
            ),
            description: untracked
              ? intl.formatMessage({
                  id: 'review.revertFile.untrackedDesc',
                  defaultMessage: 'Git has no earlier version of this file, so it moves to the trash.',
                })
              : intl.formatMessage({
                  id: 'review.revertFile.desc',
                  defaultMessage: "This discards the file's unstaged changes. This can't be undone.",
                }),
            confirmLabel: intl.formatMessage({ id: 'review.revertFile', defaultMessage: 'Revert file' }),
            destructive: true,
          }))
        )
          return
      }
      const send = action === 'stage' ? api.gitStage : action === 'unstage' ? api.gitUnstage : api.gitRestore
      const done = await send(rootPath, path)
        .then(refreshGit)
        .then(
          () => true,
          () => false,
        )
      if (!done) {
        toast.error(
          action === 'stage'
            ? intl.formatMessage(
                {
                  id: 'review.toast.stageFailed',
                  defaultMessage: 'Failed to stage {path}',
                },
                { path },
              )
            : action === 'unstage'
              ? intl.formatMessage(
                  {
                    id: 'review.toast.unstageFailed',
                    defaultMessage: 'Failed to unstage {path}',
                  },
                  { path },
                )
              : intl.formatMessage(
                  {
                    id: 'review.toast.revertFailed',
                    defaultMessage: 'Failed to revert {path}',
                  },
                  { path },
                ),
        )
        return
      }
      toast.success(
        action === 'stage'
          ? intl.formatMessage({ id: 'review.toast.staged', defaultMessage: 'Staged {path}' }, { path })
          : action === 'unstage'
            ? intl.formatMessage(
                {
                  id: 'review.toast.unstaged',
                  defaultMessage: 'Unstaged {path}',
                },
                { path },
              )
            : intl.formatMessage(
                {
                  id: 'review.toast.reverted',
                  defaultMessage: 'Reverted {path}',
                },
                { path },
              ),
      )
    },
    [api, intl, refreshGit, reviewFiles, rootPath],
  )

  const runBulkAction = async (action: BulkAction) => {
    const send =
      action === 'stage-all' ? api.gitStageAll : action === 'unstage-all' ? api.gitUnstageAll : api.gitRestoreAll
    const done = await send(rootPath)
      .then(refreshGit)
      .then(
        () => true,
        () => false,
      )
    if (!done) {
      toast.error(intl.formatMessage({ id: 'review.toast.actionFailed', defaultMessage: 'Action failed' }))
      return
    }
    toast.success(
      action === 'stage-all'
        ? intl.formatMessage({ id: 'review.toast.stagedAll', defaultMessage: 'Staged all changes' })
        : action === 'unstage-all'
          ? intl.formatMessage({ id: 'review.toast.unstagedAll', defaultMessage: 'Unstaged all changes' })
          : intl.formatMessage({ id: 'review.toast.revertedAll', defaultMessage: 'Reverted all changes' }),
    )
  }

  return (
    <ReviewSurface
      tabId={tabId}
      rootPath={rootPath}
      workspaceId={workspaceId}
      loadedFiles={reviewQuery.data?.files ?? null}
      refs={refs}
      error={error}
      onFileAction={runFileAction}
      isRefreshing={isRefreshing || reviewQuery.isFetching}
      onRefresh={handleRefresh}
      renderToolbar={(controls, totals) => (
        <>
          <ReviewToolbar
            {...controls}
            scope={scope}
            onScopeChange={setScope}
            showLastTurn={turnChatId != null}
            branch={branch}
            totals={totals}
            onCommit={() => setCommitDialogOpen(true)}
            onCreatePr={() => setPrDialogOpen(true)}
            prBlockedReason={prBlockedReason}
            commitBlockedReason={commitBlockedReason}
            primaryAction={primaryGitAction}
            existingPr={branchPr?.pr ?? null}
            prPhase={prRun.phase}
            onStopPr={prRun.cancel}
            rootPath={rootPath}
            baseBranch={baseBranch}
            onBaseBranchChange={setBaseBranch}
            commitSha={commitSha}
            onCommitShaChange={setCommitSha}
          />
          <RevertAllConfirmDialog
            open={confirmRevertAll}
            onOpenChange={setConfirmRevertAll}
            onConfirm={() => {
              setConfirmRevertAll(false)
              void runBulkAction('revert-all')
            }}
          />
          <CommitDialog
            open={commitDialogOpen}
            onOpenChange={setCommitDialogOpen}
            rootPath={rootPath}
            branch={branch?.current ?? null}
            fileCount={controls.files.length}
            additions={totals.additions}
            deletions={totals.deletions}
          />
          {prRepo?.isRepo && (
            <CreatePrDialog
              thread={scope === 'lastTurn' && !!turnTarget?.linkId}
              open={prDialogOpen}
              onOpenChange={setPrDialogOpen}
              status={prRepo}
              // Working-tree count, not the current diff scope: the dialog commits
              // what is uncommitted, whatever the review is currently showing.
              fileCount={pendingChangeCount}
              onStart={(input) =>
                void prRun.start(
                  scope === 'lastTurn' && turnTarget?.linkId && turnMessageUid
                    ? {
                        ...input,
                        thread: { linkId: turnTarget.linkId, chatId: turnTarget.chatId, messageUid: turnMessageUid },
                      }
                    : input,
                )
              }
            />
          )}
        </>
      )}
    >
      {(scope === 'unstaged' || scope === 'staged') && (
        <BulkActionPill
          scope={scope}
          onStageAll={() => runBulkAction('stage-all')}
          onUnstageAll={() => runBulkAction('unstage-all')}
          onRevertAll={() => setConfirmRevertAll(true)}
        />
      )}
    </ReviewSurface>
  )
}

/** `renderToolbar`, called from a component of its own: its handlers reach into the surface's refs. */
const ToolbarSlot = ({
  render,
  toolbar,
  totals,
  pager,
}: {
  render: ReviewSurfaceProps['renderToolbar']
  toolbar: DiffToolbarControlsProps
  totals: ReviewToolbarProps['totals']
  pager: ReactNode
}) => render(toolbar, totals, pager)

interface ReviewSurfaceProps {
  tabId?: string
  rootPath: string
  workspaceId?: number
  loadedFiles: FileChange[] | null
  refs: ReviewRefs
  error?: string | null
  isRefreshing: boolean
  onRefresh: () => void
  onFileAction?: (path: string, action: FileAction) => void
  renderToolbar: (
    controls: DiffToolbarControlsProps,
    totals: ReviewToolbarProps['totals'],
    pager: ReactNode,
  ) => ReactNode
  children?: ReactNode
  /** The host's own cards, gutter button and file contents, in place of the workspace's. */
  extras?: ReviewExtras
  jump?: ReviewJump
}

// The workspace and saved deliveries share display state and navigation. Only
// the workspace supplies Git actions, live queries and working-tree controls.
export function ReviewSurface({
  tabId,
  rootPath,
  workspaceId,
  loadedFiles,
  refs,
  error,
  onFileAction,
  isRefreshing,
  onRefresh,
  renderToolbar,
  children,
  extras,
  jump,
}: ReviewSurfaceProps) {
  const { scope } = refs
  const intl = useIntl()
  const wordWrap = useReviewDisplayStore((s) => s.wordWrap)
  const wordDiff = useReviewDisplayStore((s) => s.wordDiff)
  const toggleWordWrap = useReviewDisplayStore((s) => s.toggleWordWrap)
  const toggleWordDiff = useReviewDisplayStore((s) => s.toggleWordDiff)
  const [viewMode, setViewMode] = useState<'unified' | 'split'>('unified')
  // Last-turn diffs come from the sidecar repo (not the project git), so the
  // expand-unchanged loader (which reads project git refs) can't resolve them.
  const loadFullFilesEnabled = scope !== 'lastTurn'
  const [activePath, setActivePath, resetActivePath] = useResettableState<string | null>(null)
  const [collapsedFilePaths, setCollapsedFilePaths, resetCollapsedFilePaths] = useResettableState<Set<string>>(
    () => new Set(),
  )
  const [fileTreeWidth, setFileTreeWidth] = useState(SIDE_FILE_TREE_DEFAULT_WIDTH)
  const diffScrollRef = useRef<HTMLDivElement | null>(null)
  const fileTreeRef = useRef<HTMLElement | null>(null)
  const pendingScrollPathRef = useRef<string | null>(null)

  // Null until the user says: then open where a diff shows one file at a time.
  const [localTree, setLocalTree, resetLocalTree] = useResettableState<boolean | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 530))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const treeVisible = useAppShellStore((s) => !!tabId && !s.workspaceTreeHidden[tabId])
  const toggleWorkspaceTree = useAppShellStore((s) => s.toggleWorkspaceTree)

  const theme = useThemeStore((s) => s.theme)
  const themeType = useMemo(() => {
    if (theme === 'system') return 'system' as const
    return theme === 'dark' ? ('dark' as const) : ('light' as const)
  }, [theme])

  const diffOptions = useMemo<FileDiffOptions<CommentMeta, undefined>>(
    () => ({
      diffStyle: viewMode,
      diffIndicators: 'bars' as const,
      lineDiffType: wordDiff ? 'word' : 'none',
      overflow: wordWrap ? 'wrap' : 'scroll',
      hunkSeparators: 'line-info' as const,
      // Pierre's built-in file header would duplicate the path we already
      // render in FileSection's <header>. Codex's review tab also disables
      // it (the path lives in the section header, not inside the diff card).
      disableFileHeader: true,
      disableBackground: false,
      themeType,
      theme: PIERRE_THEME,
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      parseDiffOptions: PIERRE_PARSE_DIFF_OPTIONS,
      unsafeCSS: DIFF_SCROLLBAR_CSS,
    }),
    [themeType, viewMode, wordDiff, wordWrap],
  )

  const files = useMemo(() => (loadedFiles == null ? null : sortFileChangesInTreeOrder(loadedFiles)), [loadedFiles])
  // File tree can only appear when there are changed files to list.
  const hasChangedFiles = files != null && files.length > 0
  // Keep the panel in the DOM whenever there are files so open/close is a pure
  // width transition (no mount/unmount pop at the end of the slide).
  // Disable width transition while the user is dragging the resize handle.
  const [isResizingTree, setIsResizingTree] = useState(false)

  const totals = useMemo(() => {
    if (files == null) {
      return {
        additions: 0,
        deletions: 0,
        changedBytes: 0,
        changedLines: 0,
      }
    }
    let additions = 0
    let deletions = 0
    let changedBytes = 0
    for (const f of files) {
      // Codex keeps untracked files visible in the review, but its summary
      // totals come from git numstat and therefore exclude those files.
      if (scope !== 'unstaged' || f.status !== '?') {
        additions += f.additions
        deletions += f.deletions
      }
      changedBytes += f.changedBytes
    }
    return {
      additions,
      deletions,
      changedBytes,
      changedLines: additions + deletions,
    }
  }, [files, scope])

  const isCapped =
    files != null &&
    (files.length > LARGE_DIFF_FILE_COUNT_THRESHOLD ||
      totals.changedLines > LARGE_DIFF_CHANGED_LINE_THRESHOLD ||
      totals.changedBytes > LARGE_DIFF_CHANGED_BYTE_THRESHOLD)

  const isTreeVisible = narrow || !tabId ? (localTree ?? (!narrow && !!extras && isCapped)) : treeVisible
  const treeOpen = isTreeVisible && hasChangedFiles

  const reviewSection = (path: string) => {
    const escapedPath =
      typeof CSS !== 'undefined' && CSS.escape != null
        ? CSS.escape(path)
        : path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return diffScrollRef.current?.querySelector<HTMLElement>(`[data-review-path="${escapedPath}"]`)
  }
  const scrollToReviewPath = (path: string) => reviewSection(path)?.scrollIntoView({ block: 'start', behavior: 'auto' })

  const handleSelectPath = (path: string | null) => {
    if (narrow && path) setLocalTree(false)
    pendingScrollPathRef.current = path
    if (path != null && path === activePath && !isCapped) {
      window.requestAnimationFrame(() => {
        scrollToReviewPath(path)
        pendingScrollPathRef.current = null
      })
      return
    }
    setActivePath(path)
  }

  const setFileCollapsed = useCallback(
    (path: string, collapsed: boolean) => setCollapsedFilePaths((prev) => withCollapsed(prev, path, collapsed)),
    [setCollapsedFilePaths],
  )

  const expandAllDiffs = () => setCollapsedFilePaths(new Set())

  const collapseAllDiffs = () => {
    setCollapsedFilePaths(new Set((files ?? []).map((file) => file.path)))
  }

  const areAllDiffsCollapsed =
    files != null && files.length > 0 && files.every((file) => collapsedFilePaths.has(file.path))

  const toggleAllDiffs = () => {
    if (areAllDiffsCollapsed) {
      expandAllDiffs()
    } else {
      collapseAllDiffs()
    }
  }

  // Default the active path to the first file once we have data; keep the
  // user's selection valid across reloads.
  const validPath = files?.some((f) => f.path === activePath) ? activePath : (files?.[0]?.path ?? null)
  if (validPath !== activePath) resetActivePath(validPath)

  // A file that is gone from the list is not collapsed if it comes back.
  const [prunedFor, setPrunedFor] = useState(files)
  if (prunedFor !== files) {
    setPrunedFor(files)
    const validPaths = new Set(files?.map((file) => file.path))
    resetCollapsedFilePaths((prev) => {
      const next = new Set([...prev].filter((path) => validPaths.has(path)))
      return next.size === prev.size ? prev : next
    })
  }

  const scrollToPending = useEffectEvent(scrollToReviewPath)
  useEffect(() => {
    if (files == null) return
    const pendingPath = pendingScrollPathRef.current
    if (pendingPath == null || pendingPath !== activePath) return
    if (!files.some((file) => file.path === pendingPath)) return

    const frame = window.requestAnimationFrame(() => {
      if (isCapped) {
        const scrollContainer = diffScrollRef.current?.querySelector<HTMLElement>('.code-scrollbar')
        if (scrollContainer != null) scrollContainer.scrollTop = 0
      } else {
        scrollToPending(pendingPath)
      }
      pendingScrollPathRef.current = null
    })

    return () => window.cancelAnimationFrame(frame)
  }, [activePath, files, isCapped])

  const folded = extras?.folded
  const [wasFolded, setWasFolded] = useState<ReadonlySet<string>>(() => new Set())
  const loaded = files != null
  if (folded && loaded && wasFolded !== folded) {
    setWasFolded(folded)
    for (const path of folded)
      if (!wasFolded.has(path)) resetCollapsedFilePaths((prev) => withCollapsed(prev, path, true))
    for (const path of wasFolded)
      if (!folded.has(path)) resetCollapsedFilePaths((prev) => withCollapsed(prev, path, false))
  }

  // Once per request: later changes to the files must not take the reader back there.
  const jumpNonce = loaded ? jump?.nonce : undefined
  const [jumpedTo, setJumpedTo] = useState<number>()
  if (jumpedTo !== jumpNonce) {
    setJumpedTo(jumpNonce)
    const file = files?.find((f) => f.path === jump?.path)
    if (jump && file) {
      resetActivePath(file.path)
      resetCollapsedFilePaths((prev) => withCollapsed(prev, file.path, false))
      if (narrow) resetLocalTree(false)
    }
  }
  // The line is only drawn once it is near the screen, so go to about where it
  // is first, then to the card on it as soon as there is one.
  const goToJump = useEffectEvent(() => {
    const file = files?.find((f) => f.path === jump?.path)
    if (!jump || !file) return
    let frame = 0
    let tries = 0
    let near = false
    let centred = 0
    const step = () => {
      const section = reviewSection(file.path)
      const scroller = diffScrollRef.current?.querySelector<HTMLElement>('.code-scrollbar')
      const card = section?.querySelector<HTMLElement>(`[data-review-line="${jump.side}:${jump.line ?? 0}"]`)
      if (card) {
        card.scrollIntoView({ block: 'center' })
        // Its neighbours are still being measured; a few more frames settle it.
        centred += 1
        if (centred > 6) return
      } else if (section && scroller && !near) {
        near = true
        section.scrollIntoView({ block: 'start' })
        if (jump.line)
          scroller.scrollTop += Math.max(0, lineOffset(file.diff, jump.side, jump.line) - scroller.clientHeight / 2)
      }
      tries += 1
      if (tries < 60) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  })
  useEffect(() => {
    if (jumpNonce !== undefined) return goToJump()
  }, [jumpNonce])

  const fileIndex = files?.findIndex((f) => f.path === activePath) ?? -1

  // Codex layout: one full-width review header (buttons always live here), then
  // a content row of [diff | sliding file-tree]. The tree never hosts chrome —
  // dual-hosting is what made the button strip flash on open/close.
  // One file at a time: which one, and the ones beside it.
  const pager = isCapped && (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <span className="tabular-nums">
        <FormattedMessage
          id="review.filePosition"
          defaultMessage="{index} of {count}"
          values={{ index: fileIndex + 1, count: files.length }}
        />
      </span>
      {([-1, 1] as const).map((step) => {
        const label =
          step < 0
            ? intl.formatMessage({ id: 'review.previousFile', defaultMessage: 'Previous file' })
            : intl.formatMessage({ id: 'review.nextFile', defaultMessage: 'Next file' })
        const target = files[fileIndex + step]
        return (
          <Button
            key={step}
            variant="ghost"
            size="icon"
            className="size-6 rounded-md"
            aria-label={label}
            title={label}
            disabled={!target}
            onClick={() => target && handleSelectPath(target.path)}
          >
            {step < 0 ? <ChevronLeft className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </Button>
        )
      })}
    </span>
  )
  return (
    <ReviewExtrasContext value={extras ?? null}>
      <div ref={container} className="flex h-full min-h-0 flex-col">
        {/* Around the toolbar only: WebKit restyles everything inside a container
          on each width change, and the diffs are most of this page. */}
        <div className="@container shrink-0">
          <ToolbarSlot
            render={renderToolbar}
            toolbar={{
              files: files ?? [],
              activePath,
              onSelectPath: handleSelectPath,
              wordWrap,
              onToggleWordWrap: toggleWordWrap,
              wordDiff,
              onToggleWordDiff: toggleWordDiff,
              isRefreshing,
              onRefresh,
              viewMode,
              onViewModeChange: setViewMode,
              isTreeVisible: treeOpen,
              onToggleTree: () => (tabId && !narrow ? toggleWorkspaceTree(tabId) : setLocalTree(!treeOpen)),
              areAllDiffsCollapsed,
              onToggleAllDiffs: toggleAllDiffs,
            }}
            totals={totals}
            pager={pager}
          />
        </div>
        {isCapped && !extras && (
          <div className="flex h-8 shrink-0 items-center gap-1 px-3 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              <FormattedMessage id="review.oneFileAtATime" defaultMessage="Large diff: one file at a time" />
            </span>
            {pager}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1">
          <div ref={diffScrollRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {error != null ? (
              <div className="flex h-full items-center justify-center px-4 text-xs text-destructive">{error}</div>
            ) : files == null ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                <FormattedMessage id="review.loadingChanges" defaultMessage="Loading changes…" />
              </div>
            ) : files.length === 0 ? (
              <ReviewEmptyState scope={scope} />
            ) : isCapped ? (
              <div className="code-scrollbar min-h-0 flex-1 overflow-auto">
                <CappedDiff
                  workspaceId={workspaceId}
                  files={files}
                  activePath={activePath}
                  diffOptions={diffOptions}
                  rootPath={rootPath}
                  scope={scope}
                  refs={refs}
                  collapsedFilePaths={collapsedFilePaths}
                  onFileCollapsedChange={setFileCollapsed}
                  onFileAction={onFileAction}
                  loadFullFilesEnabled={loadFullFilesEnabled}
                />
              </div>
            ) : (
              // Pierre's Virtualizer (touch-safe wrapper) is the scroll container: each <FileDiff>
              // inside auto-detects it (via VirtualizerContext) and only renders
              // the on-screen window of a file, drawing an equal-height
              // placeholder for the rest. Keeps scrolling smooth with many files.
              <TouchSafeVirtualizer
                className="code-scrollbar min-h-0 flex-1 overflow-auto"
                contentClassName="space-y-1 pb-2 pt-0"
              >
                {files.map((file) => (
                  <FileSection
                    workspaceId={workspaceId}
                    key={`${file.status}:${file.path}`}
                    file={file}
                    diffOptions={diffOptions}
                    rootPath={rootPath}
                    scope={scope}
                    refs={refs}
                    collapsed={collapsedFilePaths.has(file.path)}
                    onCollapsedChange={setFileCollapsed}
                    onFileAction={onFileAction}
                    loadFullFilesEnabled={loadFullFilesEnabled}
                  />
                ))}
              </TouchSafeVirtualizer>
            )}
            {error == null && hasChangedFiles && children}
          </div>

          {/*
          Codex file-tree panel: width 0 ↔ target only. Contains search + paths
          — never the action chrome (that stays on the shared review header).
        */}
          {hasChangedFiles && files != null && (
            <aside
              ref={fileTreeRef}
              className={cn(
                'h-full min-h-0 min-w-0 shrink-0 overflow-hidden border-l border-border/50',
                narrow ? 'absolute right-0 z-10 max-w-full shadow-drawer' : 'relative',
                !isResizingTree && 'transition-[width] ease-[cubic-bezier(0.32,0.72,0,1)] will-change-[width]',
                !treeOpen && 'pointer-events-none',
              )}
              style={{
                width: treeOpen ? fileTreeWidth : 0,
                transitionDuration: isResizingTree ? '0ms' : `${PANEL_ANIMATION_DURATION * 1000}ms`,
              }}
              aria-hidden={!treeOpen}
            >
              <div
                className="absolute top-0 bottom-0 right-0 flex min-w-0 flex-col bg-background"
                style={{ width: fileTreeWidth, minWidth: fileTreeWidth }}
              >
                <ChangedFilesTree
                  files={files}
                  activePath={activePath}
                  onSelectPath={handleSelectPath}
                  className="h-full"
                />
              </div>
              {treeOpen && !narrow && (
                <ResizeHandle
                  edge="left"
                  defaultSize={SIDE_FILE_TREE_DEFAULT_WIDTH}
                  getSizeFromPointer={({ x }) => {
                    const right = fileTreeRef.current?.getBoundingClientRect().right ?? window.innerWidth
                    return right - x
                  }}
                  setSize={(next) => setFileTreeWidth(clampSideFileTreeWidth(next))}
                  onResizingChange={setIsResizingTree}
                />
              )}
            </aside>
          )}
        </div>
      </div>
    </ReviewExtrasContext>
  )
}

import { memo, useCallback, useContext, useMemo } from 'react'
import { useIntl } from 'react-intl'
import { useQueryClient } from '@tanstack/react-query'
import { FileDiff } from '@pierre/diffs/react'
import {
  DEFAULT_VIRTUAL_FILE_METRICS,
  getSingularPatch,
  type DiffLineAnnotation,
  type FileDiffLoadedChangedFiles,
  type FileDiffOptions,
  type SelectedLineRange,
} from '@pierre/diffs'
import { ChevronDown, Minus, Plus, Undo2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api as localApi, type Api } from '@/lib/api'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { gitKeys } from '@/lib/git-queries'
import { usePanelComposerScope } from '@/stores/composer-scope'
import { useLineComments, type CommentMeta } from '@/components/editor/comments/useLineComments'
import type { DiffScope, FileAction, FileChange, ReviewRefs } from './types'
import {
  FULL_FILE_CHANGED_BYTE_THRESHOLD,
  FULL_FILE_CHANGED_LINE_THRESHOLD,
  FULL_FILE_MAX_CHANGED_LINE_BYTE_THRESHOLD,
} from './constants'
import { joinPath, normalizePatch } from './diff-utils'
import { DiffStats } from './DiffStats'
import { ReviewExtrasContext } from './review-extras'

export interface CappedDiffProps {
  workspaceId?: number
  files: FileChange[]
  activePath: string | null
  diffOptions: FileDiffOptions<CommentMeta, undefined>
  rootPath: string
  scope: DiffScope
  refs: ReviewRefs
  collapsedFilePaths: Set<string>
  onFileCollapsedChange: (path: string, collapsed: boolean) => void
  onFileAction?: (path: string, action: FileAction) => void
  loadFullFilesEnabled: boolean
}

export function CappedDiff({
  workspaceId,
  files,
  activePath,
  diffOptions,
  rootPath,
  scope,
  refs,
  collapsedFilePaths,
  onFileCollapsedChange,
  onFileAction,
  loadFullFilesEnabled,
}: CappedDiffProps) {
  const file = files.find((f) => f.path === activePath) ?? files[0]
  if (file == null) return null
  return (
    <div className="pb-2 pt-0">
      <FileSection
        workspaceId={workspaceId}
        file={file}
        diffOptions={diffOptions}
        rootPath={rootPath}
        scope={scope}
        refs={refs}
        collapsed={collapsedFilePaths.has(file.path)}
        onCollapsedChange={onFileCollapsedChange}
        onFileAction={onFileAction}
        loadFullFilesEnabled={loadFullFilesEnabled}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------

/**
 * Floating bottom-center pill — codex's "Stage all / Revert all" review action
 * bar. On the staged scope it collapses to a single "Unstage all".
 */

const NO_ANNOTATIONS: DiffLineAnnotation<CommentMeta>[] = []

export interface FileSectionProps {
  workspaceId?: number
  file: FileChange
  diffOptions: FileDiffOptions<CommentMeta, undefined>
  rootPath: string
  scope: DiffScope
  refs: ReviewRefs
  collapsed: boolean
  onCollapsedChange: (path: string, collapsed: boolean) => void
  onFileAction?: (path: string, action: FileAction) => void
  loadFullFilesEnabled: boolean
}

export const FileSection = memo(function FileSection({
  workspaceId: scopedWorkspaceId,
  file,
  diffOptions,
  rootPath,
  scope,
  refs,
  collapsed,
  onCollapsedChange,
  onFileAction,
  loadFullFilesEnabled,
}: FileSectionProps) {
  const intl = useIntl()
  const patch = useMemo(() => normalizePatch(file.path, file.diff), [file])
  const patchDiff = useMemo(() => getSingularPatch(patch), [patch])
  // Match globals.css and DIFF_SCROLLBAR_CSS: virtual placeholders must have
  // the same row, spacing and separator heights as the rendered diff.
  const diffMetrics = useMemo(
    () => ({
      ...DEFAULT_VIRTUAL_FILE_METRICS,
      lineHeight: 18,
      spacing: 4,
      ...(diffOptions.diffStyle === 'unified' ? { hunkSeparatorHeight: 28 } : {}),
    }),
    [diffOptions.diffStyle],
  )
  const panelScope = usePanelComposerScope()
  const workspaceId = scopedWorkspaceId ?? panelScope
  const { entries, renderCard, selectedLines, onGutterUtilityClick } = useLineComments({
    workspaceId,
    path: file.path,
    mode: 'diff',
  })
  const extras = useContext(ReviewExtrasContext)
  const ownAnnotations = useMemo<DiffLineAnnotation<CommentMeta>[]>(
    () =>
      entries.map((entry) => ({
        side: entry.side === 'left' ? 'deletions' : 'additions',
        lineNumber: entry.line,
        metadata: entry.meta,
      })),
    [entries],
  )
  const lineAnnotations = extras ? (extras.annotations.get(file.path) ?? NO_ANNOTATIONS) : ownAnnotations
  const onAddComment = extras?.onAddComment
  const addExtraComment = useCallback(
    (range: SelectedLineRange) => onAddComment?.(file.path, range),
    [onAddComment, file.path],
  )
  const onGutterClick = onAddComment ? addExtraComment : onGutterUtilityClick
  // The diff renders straight from the git patch. Its unchanged regions still
  // get expand controls: Pierre calls `loadDiffFiles` the first time one is
  // clicked, shows its own loading / error state on that separator, and fills
  // in the rest of the file. Nothing is fetched for files nobody expands.
  const fullFileTooLarge =
    file.additions + file.deletions > FULL_FILE_CHANGED_LINE_THRESHOLD ||
    file.changedBytes > FULL_FILE_CHANGED_BYTE_THRESHOLD ||
    file.maxChangedLineBytes > FULL_FILE_MAX_CHANGED_LINE_BYTE_THRESHOLD
  const loadWorkspaceFiles = useLoadReviewFiles(file, rootPath, refs)
  const loadFile = extras?.loadFile
  const loadExtraFiles = useMemo(() => loadFile && (() => loadFile(file)), [loadFile, file])
  const loadDiffFiles = loadExtraFiles ?? loadWorkspaceFiles
  const canLoadFullFiles = (loadFullFilesEnabled || !!loadExtraFiles) && !fullFileTooLarge

  const commentDiffOptions = useMemo<FileDiffOptions<CommentMeta, undefined>>(
    () => ({
      ...diffOptions,
      // Keep Pierre's VirtualizedFileDiff instance mounted and let it update
      // its own layout/cache when the custom file header is collapsed.
      collapsed,
      enableGutterUtility: true,
      lineHoverHighlight: 'line' as const,
      onGutterUtilityClick: onGutterClick,
      loadDiffFiles: canLoadFullFiles ? loadDiffFiles : undefined,
    }),
    [collapsed, diffOptions, onGutterClick, canLoadFullFiles, loadDiffFiles],
  )

  // Stage/unstage/revert only apply to working-tree scopes; range scopes
  // (branch/commit) are a read-only review of history.
  const showFileActions = scope === 'unstaged' || scope === 'staged'

  return (
    <section
      className="group/file-diff flex flex-col overflow-hidden rounded-lg bg-[var(--code-bg)]"
      data-review-path={file.path}
    >
      <header className="flex h-6 items-center gap-2 px-2 text-xs">
        <button
          type="button"
          onClick={() => onCollapsedChange(file.path, !collapsed)}
          aria-label={
            collapsed
              ? intl.formatMessage({ id: 'review.expandDiff', defaultMessage: 'Expand diff' })
              : intl.formatMessage({ id: 'review.collapseDiff', defaultMessage: 'Collapse diff' })
          }
          className="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn('h-3 w-3 transition-transform', collapsed && '-rotate-90')} />
        </button>
        <div className="min-w-0 flex-1 truncate font-medium">{file.path}</div>
        {showFileActions && onFileAction && (
          <FileActionButtons scope={scope} onAction={(action) => onFileAction(file.path, action)} />
        )}
        <DiffStats additions={file.additions} deletions={file.deletions} />
        {extras?.headerAction?.(file)}
      </header>
      {!collapsed && extras?.note?.(file)}
      <div className="text-sm">
        <FileDiff
          fileDiff={patchDiff}
          metrics={diffMetrics}
          className="pierre-diff-file-view"
          options={commentDiffOptions}
          lineAnnotations={lineAnnotations}
          selectedLines={selectedLines}
          renderAnnotation={(annotation) =>
            extras
              ? annotation.metadata && extras.render(file.path, annotation.metadata.commentId)
              : renderCard(annotation.metadata)
          }
        />
      </div>
    </section>
  )
})

/**
 * Hover-revealed per-file controls in the diff header (codex's file-level
 * revert/stage). Unstaged scope shows revert + stage; staged scope shows
 * unstage. Kept out of the tab order until the row is hovered/focused.
 */
export function FileActionButtons({ scope, onAction }: { scope: DiffScope; onAction: (action: FileAction) => void }) {
  const intl = useIntl()
  const isStaged = scope === 'staged'
  const unstageLabel = intl.formatMessage({
    id: 'review.unstageFile',
    defaultMessage: 'Unstage file',
  })
  const revertLabel = intl.formatMessage({
    id: 'review.revertFile',
    defaultMessage: 'Revert file',
  })
  const stageLabel = intl.formatMessage({
    id: 'review.stageFile',
    defaultMessage: 'Stage file',
  })
  const fire = (action: FileAction) => (event: React.MouseEvent) => {
    event.stopPropagation()
    onAction(action)
  }
  const buttonClass =
    'flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground'

  return (
    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/file-diff:opacity-100">
      {isStaged ? (
        <button
          type="button"
          onClick={fire('unstage')}
          aria-label={unstageLabel}
          title={unstageLabel}
          className={buttonClass}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
      ) : (
        <>
          <button
            type="button"
            onClick={fire('revert')}
            aria-label={revertLabel}
            title={revertLabel}
            className={buttonClass}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={fire('stage')}
            aria-label={stageLabel}
            title={stageLabel}
            className={buttonClass}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </>
      )}
    </div>
  )
}

/**
 * Read the old + new contents of a changed file, for Pierre to fill in the
 * unchanged regions of its patch diff when one is expanded.
 *
 * Refs we read (by scope):
 *   staged   → old = HEAD,       new = INDEX (`git show :path`)
 *   unstaged → old = INDEX,      new = working tree (readFile from disk)
 *   branch   → old = merge-base, new = working tree
 *   commit   → old = parent sha, new = commit sha
 *
 * `git show` calls return "" when the path doesn't exist at that ref
 * (added/untracked files have no prior; deleted files have no current).
 */
export async function loadReviewFileContents(
  file: FileChange,
  rootPath: string,
  refs: ReviewRefs,
  /** The machine the repo lives on; this one by default. */
  api: Api = localApi,
): Promise<FileDiffLoadedChangedFiles> {
  const isUntracked = file.status === '?'
  const isDeleted = file.status === 'D'
  const isAdded = file.status === 'A' || isUntracked

  let oldRef: string
  let newRef: string | null // null = read from disk
  if (refs.scope === 'staged') {
    oldRef = 'HEAD'
    newRef = ''
  } else if (refs.scope === 'unstaged') {
    oldRef = ''
    newRef = null
  } else {
    // branch / commit — resolved refs come from loadReview.
    oldRef = refs.oldRef ?? ''
    newRef = refs.newRef ?? null
  }

  const [oldText, newText] = await Promise.all([
    isAdded ? Promise.resolve('') : api.gitShow(rootPath, oldRef, file.path).catch(() => ''),
    newRef == null
      ? isDeleted
        ? Promise.resolve('')
        : api.readFile(joinPath(rootPath, file.path)).catch(() => '')
      : api.gitShow(rootPath, newRef, file.path).catch(() => ''),
  ])
  return {
    oldFile: { name: file.path, contents: oldText },
    newFile: { name: file.path, contents: newText },
  }
}

/** `loadDiffFiles` for one review file, read through the query cache. */
function useLoadReviewFiles(file: FileChange, rootPath: string, refs: ReviewRefs) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const queryClient = useQueryClient()
  // The range refs are part of the key so switching base/commit refetches.
  // `file.status` too: added/deleted/staged pick different old/new refs.
  const variant = `${refs.oldRef ?? ''}:${refs.newRef ?? ''}`
  return useCallback(
    () =>
      queryClient.fetchQuery({
        queryKey: onNode([...gitKeys.fullFile(rootPath, refs.scope, file.path, variant), file.status], nodeId),
        queryFn: () => loadReviewFileContents(file, rootPath, refs, api),
        staleTime: 5_000,
      }),
    [queryClient, api, nodeId, rootPath, refs, variant, file],
  )
}

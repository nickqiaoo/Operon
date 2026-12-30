import { usePageBack } from '@/hooks/useAndroidBackButton'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Title as DialogTitle } from '@radix-ui/react-dialog'
import { ChevronDown, ChevronRight, FileDiff, ListCollapse, ListRestart, RefreshCw, X } from 'lucide-react'
import { PatchDiff } from '@pierre/diffs/react'
import { PIERRE_HSCROLL_CSS, PIERRE_PARSE_DIFF_OPTIONS } from '@shared/tool-rendering/diff'
import { PIERRE_HIGHLIGHTER, PIERRE_THEME } from '@shared/tool-rendering/pierre-theme'
import { cn } from '@/lib/utils'
import {
  fileNavigation,
  MobileHeader,
  MobilePageHeader,
  useFloatingHeaderOffset,
  type MobileHeaderAction,
} from './MobileHeader'
import { NativeFeaturesContext } from './useMobileTabs'
import { useThemeStore } from '@/stores/theme-store'

/**
 * Rendering every file's full PatchDiff at once freezes phones on big turns, and
 * a phone has no room for the desktop ReviewTab's file tree. So for large stacked
 * reviews we start files collapsed — the section headers (path + ± counts) become
 * the file list, and each diff renders only when its row is tapped. Mirrors the
 * desktop large-diff cap, minus the tree.
 */
const STACKED_COLLAPSE_ALL_FILE_COUNT = 8
const STACKED_COLLAPSE_FILE_LINE_THRESHOLD = 200

export interface MobileDiffFileBase {
  path: string
  status: string
  /** Line counts, when the caller already knows them; shown on the file's row. */
  additions?: number
  deletions?: number
}

interface MobileDiffBrowserProps<TFile extends MobileDiffFileBase> {
  title: ReactNode
  files: TFile[]
  loadDiff: (file: TFile) => Promise<string>
  viewMode?: 'list' | 'stacked'
  loading?: boolean
  refreshing?: boolean
  error?: string | null
  emptyTitle: ReactNode
  emptyDescription?: ReactNode
  loadingLabel?: ReactNode
  onRefresh?: () => void
  /** In a sheet: a close button at the end of the title row, so it lines up with the others. */
  onClose?: () => void
  autoSelectFirst?: boolean
  className?: string
  /**
   * Draw the list's top row yourself, given the browser's own actions (expand
   * all, refresh) to place in it — the Changes tab puts them in its MobileHeader.
   * Default: a title row.
   */
  renderHeader?: (actions: MobileHeaderAction[]) => ReactNode
  /**
   * List mode only: a row above the file list (the Changes tab's source picker).
   * It stays put through the loading / empty / error states, so the user can
   * always switch away from whatever they are looking at.
   */
  listHeader?: ReactNode
  /** The caller's own header actions, placed before the browser's (expand all, refresh). */
  extraActions?: MobileHeaderAction[]
  /** Top padding for the file view's back row, when nothing above it clears the status bar. */
  topInset?: string
  /** The list's top padding when a header floats over it (the iOS native bar); sticky file headers stop below it too. */
  contentOffset?: string
  /** The list's bottom padding when the tab bar floats over it (iOS); a file's diff stops above the bar. */
  contentBottom?: string
}

/**
 * Phone-sized changed-file browser shared by the Changes tab and chat turn
 * review sheet. It keeps the mobile interaction simple: list of files, then a
 * single-file unified diff rendered by Pierre's PatchDiff.
 */
export function MobileDiffBrowser<TFile extends MobileDiffFileBase>({
  title,
  files,
  loadDiff,
  viewMode = 'list',
  loading = false,
  refreshing = false,
  error = null,
  emptyTitle,
  emptyDescription,
  loadingLabel,
  onRefresh,
  onClose,
  autoSelectFirst = false,
  className,
  renderHeader,
  listHeader,
  extraActions,
  topInset,
  contentOffset = '0px',
  contentBottom = '0px',
}: MobileDiffBrowserProps<TFile>) {
  const intl = useIntl()
  const diffErrorMessage = intl.formatMessage({ id: 'mobile.changes.diffError', defaultMessage: "Couldn't load diff." })
  const insetReview = useContext(NativeFeaturesContext).insetSheets && !!onClose
  const floatingOffset = useFloatingHeaderOffset()
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [diff, setDiff] = useState('')
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [stackedDiffs, setStackedDiffs] = useState<
    Record<string, { diff: string; loading: boolean; error: string | null }>
  >({})
  const [collapsedFilePaths, setCollapsedFilePaths] = useState<Set<string>>(() => new Set())

  const theme = useThemeStore((s) => s.theme)
  const themeType = theme === 'system' ? 'system' : theme === 'dark' ? 'dark' : 'light'

  const diffOptions = useMemo<Record<string, unknown>>(
    () => ({
      diffStyle: 'unified' as const,
      diffIndicators: 'bars' as const,
      lineDiffType: 'none' as const,
      overflow: 'scroll' as const,
      hunkSeparators: 'line-info' as const,
      disableFileHeader: true,
      disableBackground: false,
      themeType,
      theme: PIERRE_THEME,
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      parseDiffOptions: PIERRE_PARSE_DIFF_OPTIONS,
      unsafeCSS: PIERRE_HSCROLL_CSS,
    }),
    [themeType],
  )

  // Change counts per loaded file, reused for the header ± badge and for the
  // large-diff decision (so we don't re-scan every diff string on each render).
  const metricsByPath = useMemo(() => {
    const map: Record<string, { additions: number; deletions: number }> = {}
    for (const path of Object.keys(stackedDiffs)) {
      const entry = stackedDiffs[path]
      if (entry?.diff) map[path] = countDiffMetrics(entry.diff)
    }
    return map
  }, [stackedDiffs])

  // A stacked review is "large" when it has many files, or any single file has a
  // heavy diff — either way we collapse by default and surface a hint.
  const stackedIsLarge =
    viewMode === 'stacked' &&
    (files.length >= STACKED_COLLAPSE_ALL_FILE_COUNT ||
      Object.values(metricsByPath).some((m) => m.additions + m.deletions >= STACKED_COLLAPSE_FILE_LINE_THRESHOLD))

  const selectedFile = selectedPath ? (files.find((file) => file.path === selectedPath) ?? null) : null
  const allStackedFilesCollapsed =
    viewMode === 'stacked' && files.length > 0 && files.every((file) => collapsedFilePaths.has(file.path))

  // Only the latest tap may write the diff: opening A then B quickly must not
  // let A's slower response land on B.
  const openSeq = useRef(0)
  const openFile = useCallback(
    async (file: TFile) => {
      const seq = ++openSeq.current
      setSelectedPath(file.path)
      setDiff('')
      setDiffError(null)
      setDiffLoading(true)
      try {
        const loaded = await loadDiff(file)
        if (seq === openSeq.current) setDiff(loaded)
      } catch {
        if (seq !== openSeq.current) return
        setDiff('')
        setDiffError(diffErrorMessage)
      } finally {
        if (seq === openSeq.current) setDiffLoading(false)
      }
    },
    [diffErrorMessage, loadDiff],
  )

  useEffect(() => {
    if (!selectedPath) return
    if (files.some((file) => file.path === selectedPath)) return
    setSelectedPath(null)
    setDiff('')
    setDiffError(null)
  }, [files, selectedPath])

  useEffect(() => {
    if (viewMode === 'stacked' || !autoSelectFirst || selectedPath || loading || files.length === 0) return
    void openFile(files[0])
  }, [autoSelectFirst, files, loading, openFile, selectedPath, viewMode])

  useEffect(() => {
    if (viewMode !== 'stacked') {
      setStackedDiffs({})
      return
    }
    if (loading) return

    const paths = new Set(files.map((file) => file.path))
    setStackedDiffs((prev) => {
      const next: Record<string, { diff: string; loading: boolean; error: string | null }> = {}
      for (const file of files) {
        next[file.path] = prev[file.path] ?? { diff: '', loading: true, error: null }
      }
      return next
    })

    let cancelled = false
    for (const file of files) {
      if (!paths.has(file.path)) continue
      void loadDiff(file)
        .then((loadedDiff) => {
          if (cancelled) return
          setStackedDiffs((prev) => ({
            ...prev,
            [file.path]: { diff: loadedDiff, loading: false, error: null },
          }))
          // Collapse heavy files in the same batch as their diff lands so the big
          // PatchDiff never renders expanded (that render is what freezes).
          const metrics = countDiffMetrics(loadedDiff)
          if (metrics.additions + metrics.deletions >= STACKED_COLLAPSE_FILE_LINE_THRESHOLD) {
            setCollapsedFilePaths((prev) => {
              if (prev.has(file.path)) return prev
              const next = new Set(prev)
              next.add(file.path)
              return next
            })
          }
        })
        .catch(() => {
          if (cancelled) return
          setStackedDiffs((prev) => ({
            ...prev,
            [file.path]: { diff: '', loading: false, error: diffErrorMessage },
          }))
        })
    }

    return () => {
      cancelled = true
    }
  }, [diffErrorMessage, files, loadDiff, loading, viewMode])

  useEffect(() => {
    if (viewMode !== 'stacked') {
      setCollapsedFilePaths((prev) => (prev.size === 0 ? prev : new Set()))
      return
    }

    const validPaths = new Set(files.map((file) => file.path))
    // Many-file turns: collapse everything up front so headers act as the file
    // list and no diff renders until tapped. (Single heavy files are collapsed
    // later, as their diff loads.)
    const collapseAll = files.length >= STACKED_COLLAPSE_ALL_FILE_COUNT
    setCollapsedFilePaths((prev) => {
      if (collapseAll) return validPaths
      const next = new Set<string>()
      for (const path of prev) {
        if (validPaths.has(path)) next.add(path)
      }
      return next.size === prev.size ? prev : next
    })
  }, [files, viewMode])

  const toggleStackedFile = useCallback((path: string) => {
    setCollapsedFilePaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  const toggleAllStackedFiles = useCallback(() => {
    setCollapsedFilePaths((prev) => {
      const allCollapsed = files.length > 0 && files.every((file) => prev.has(file.path))
      return allCollapsed ? new Set() : new Set(files.map((file) => file.path))
    })
  }, [files])

  const closeFile = () => {
    openSeq.current++
    setSelectedPath(null)
    setDiff('')
    setDiffError(null)
  }
  const previewList = usePageBack(viewMode !== 'stacked' && !!selectedFile, closeFile)
  let detail: ReactNode
  if (viewMode !== 'stacked' && selectedFile) {
    // Only the full-page browser owns the shell bar. Embedded reviews keep
    // their enclosing screen's navigation and handle Back within the pane.
    const fileOffset = renderHeader && floatingOffset
    detail = (
      <div hidden={previewList} className={cn('flex h-full min-h-0 flex-col', className)}>
        {fileOffset ? (
          !previewList && <MobileHeader navigation={fileNavigation(selectedFile.path, closeFile)} />
        ) : (
          <MobilePageHeader {...fileNavigation(selectedFile.path, closeFile)} inset={topInset} />
        )}
        <div
          className="pierre-hscroll min-h-0 flex-1 overflow-auto"
          style={{
            paddingTop: fileOffset && `calc(${fileOffset} + 8px)`,
            paddingBottom: `calc(max(${contentBottom}, var(--sheet-bottom, 0px)) + 8px)`,
          }}
        >
          {diffLoading ? (
            <p className="p-4 text-[13px] text-muted-foreground">
              <FormattedMessage id="review.loadingDiff" defaultMessage="Loading diff…" />
            </p>
          ) : diffError ? (
            <p className="p-4 text-[13px] text-destructive">{diffError}</p>
          ) : !diff.trim() ? (
            <p className="p-4 text-[13px] text-muted-foreground">
              <FormattedMessage id="review.noDiff" defaultMessage="No diff to show." />
            </p>
          ) : (
            <PatchDiff
              patch={normalizePatch(selectedFile.path, diff)}
              className="pierre-diff-file-view"
              options={diffOptions}
            />
          )}
        </div>
      </div>
    )
    if (!previewList) return detail
  }

  // Expand / collapse all and refresh, as data: the Changes tab hands them to its
  // MobileHeader (the native bar draws them as SF Symbols); otherwise they are
  // buttons in this browser's own title row.
  const headerActionSpecs: MobileHeaderAction[] = [...(extraActions ?? [])]
  if (viewMode === 'stacked' && files.length > 0) {
    headerActionSpecs.push({
      id: 'toggleAll',
      label: allStackedFilesCollapsed ? 'Expand all diffs' : 'Collapse all diffs',
      icon: allStackedFilesCollapsed ? <ListRestart className="size-3.5" /> : <ListCollapse className="size-3.5" />,
      symbol: allStackedFilesCollapsed ? 'arrow.up.left.and.arrow.down.right' : 'arrow.down.right.and.arrow.up.left',
      onClick: toggleAllStackedFiles,
    })
  }
  if (onRefresh) {
    headerActionSpecs.push({
      id: 'refresh',
      label: 'Refresh',
      icon: <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />,
      symbol: 'arrow.clockwise',
      onClick: onRefresh,
    })
  }
  if (onClose) {
    headerActionSpecs.push({
      id: 'close',
      label: 'Close',
      icon: <X className="size-4" />,
      symbol: 'xmark',
      onClick: onClose,
    })
  }
  const headerActions = headerActionSpecs.map((action) => (
    <button
      key={action.id}
      type="button"
      onClick={action.onClick}
      className={cn(
        'grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent-hover hover:text-foreground',
        insetReview && 'size-11 rounded-full text-foreground/80 [&>svg]:size-[18px]',
      )}
      aria-label={action.label}
      title={action.label}
    >
      {action.icon}
    </button>
  ))

  // Error / loading / empty, shared by both layouts below.
  const statusBody: ReactNode = error ? (
    <p className="text-[13px] text-destructive">{error}</p>
  ) : loading ? (
    <p className="text-[13px] text-muted-foreground">
      {loadingLabel ?? <FormattedMessage id="mobile.changes.loading" defaultMessage="Loading changes…" />}
    </p>
  ) : files.length === 0 ? (
    <>
      <FileDiff className="size-6 text-muted-foreground/70" />
      <p className="text-base font-medium text-foreground/85">{emptyTitle}</p>
      {emptyDescription ? <p className="text-[13px] text-muted-foreground">{emptyDescription}</p> : null}
    </>
  ) : null
  const header = viewMode === 'stacked' ? null : listHeader
  const Title = onClose ? DialogTitle : 'span'

  return (
    <>
      {detail}
      <div className={cn('flex h-full min-h-0 flex-col', className, insetReview && 'h-auto max-h-[70dvh]')}>
        {renderHeader ? (
          renderHeader(headerActionSpecs)
        ) : (
          <div
            className={cn(
              'flex h-11 shrink-0 items-center justify-between border-b border-border/50 px-4',
              insetReview && 'h-[52px] border-0 pl-5 pr-2.5',
            )}
          >
            <Title
              className={cn(
                'min-w-0 truncate text-base font-semibold text-foreground/90',
                insetReview && 'text-xl text-foreground',
              )}
            >
              {title}
            </Title>
            <div className={cn('flex shrink-0 items-center gap-1', insetReview && 'gap-0')}>{headerActions}</div>
          </div>
        )}

        {statusBody != null && !header ? (
          <div
            className={cn(
              'flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center',
              insetReview && 'min-h-32',
            )}
            style={{ paddingTop: contentOffset }}
          >
            {statusBody}
          </div>
        ) : viewMode === 'stacked' ? (
          <div
            className={cn('min-h-0 flex-1 overflow-y-auto px-2 py-2', insetReview && 'flex-auto px-4')}
            style={{
              paddingTop: insetReview ? 0 : `calc(${contentOffset} + 0.5rem)`,
              paddingBottom: insetReview ? 'var(--sheet-bottom, 1rem)' : `calc(${contentBottom} + 0.5rem)`,
            }}
          >
            {stackedIsLarge ? (
              <p className="px-1 pb-2 text-xs leading-snug text-muted-foreground">
                <FormattedMessage
                  id="mobile.diff.largeHint"
                  defaultMessage="Large diff — files are collapsed. Tap a file to view its changes."
                />
              </p>
            ) : null}
            <div className="space-y-3">
              {files.map((file) => {
                const loaded = stackedDiffs[file.path]
                const metrics = metricsByPath[file.path] ?? null
                const collapsed = collapsedFilePaths.has(file.path)
                return (
                  <section
                    key={file.path}
                    className="overflow-hidden rounded-xl border border-border/50 bg-background/70"
                  >
                    <button
                      type="button"
                      onClick={() => toggleStackedFile(file.path)}
                      className={cn(
                        'sticky top-0 z-10 flex w-full items-center gap-2 border-b border-border/40 bg-background/95 px-3 py-2 text-left backdrop-blur active:bg-accent-hover',
                        insetReview && 'min-h-11 aria-[expanded=false]:border-0',
                      )}
                      style={{ top: contentOffset }}
                      aria-expanded={!collapsed}
                      title={
                        collapsed
                          ? intl.formatMessage({ id: 'review.expandDiff', defaultMessage: 'Expand diff' })
                          : intl.formatMessage({ id: 'review.collapseDiff', defaultMessage: 'Collapse diff' })
                      }
                    >
                      {collapsed ? (
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                      ) : (
                        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground/70" />
                      )}
                      <span className="w-4 shrink-0 text-center font-mono text-[13px] text-muted-foreground">
                        {file.status?.trim()?.[0] ?? '-'}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-foreground/85">
                        {file.path}
                      </span>
                      {metrics ? (
                        <span className="shrink-0 text-[13px] tabular-nums">
                          <span className="text-diff-add">+{metrics.additions}</span>{' '}
                          <span className="text-diff-remove">-{metrics.deletions}</span>
                        </span>
                      ) : null}
                    </button>
                    {collapsed ? null : (loaded?.loading ?? true) ? (
                      <p className="p-4 text-[13px] text-muted-foreground">
                        <FormattedMessage id="review.loadingDiff" defaultMessage="Loading diff…" />
                      </p>
                    ) : loaded.error ? (
                      <p className="p-4 text-[13px] text-destructive">{loaded.error}</p>
                    ) : !loaded.diff.trim() ? (
                      <p className="p-4 text-[13px] text-muted-foreground">
                        <FormattedMessage id="review.noDiff" defaultMessage="No diff to show." />
                      </p>
                    ) : (
                      <div className="pierre-hscroll">
                        <PatchDiff
                          patch={normalizePatch(file.path, loaded.diff)}
                          className="pierre-diff-file-view"
                          options={diffOptions}
                        />
                      </div>
                    )}
                  </section>
                )
              })}
            </div>
          </div>
        ) : (
          <div
            className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2"
            style={{ paddingTop: `calc(${contentOffset} + 0.5rem)`, paddingBottom: `calc(${contentBottom} + 0.5rem)` }}
          >
            {header}
            {statusBody != null ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
                {statusBody}
              </div>
            ) : (
              files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => void openFile(file)}
                  className="flex w-full shrink-0 items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-row-hover"
                >
                  <span className="w-4 shrink-0 text-center font-mono text-[13px] text-muted-foreground">
                    {file.status?.trim()?.[0] ?? '-'}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-foreground/85">{file.path}</span>
                  {file.additions != null || file.deletions != null ? (
                    <span className="shrink-0 text-[13px] tabular-nums">
                      <span className="text-diff-add">+{file.additions ?? 0}</span>{' '}
                      <span className="text-diff-remove">-{file.deletions ?? 0}</span>
                    </span>
                  ) : null}
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </>
  )
}

/**
 * Codex-only patches can use a bare `@@` header. PatchDiff needs file headers.
 */
export function normalizePatch(path: string, diff: string): string {
  const trimmed = diff.trimStart()
  if (trimmed.length === 0 || trimmed.startsWith('diff ') || trimmed.startsWith('---')) {
    return diff
  }
  if (trimmed.startsWith('@@')) {
    return `--- a/${path}\n+++ b/${path}\n${diff}`
  }
  return diff
}

function countDiffMetrics(diff: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1
    }
  }
  return { additions, deletions }
}

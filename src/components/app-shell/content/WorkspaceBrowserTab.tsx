import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { ArrowLeft, ArrowRight, FileDiff, Folders, RefreshCw, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PANEL_ANIMATION_DURATION, SIDE_FILE_TREE_DEFAULT_WIDTH, clampSideFileTreeWidth } from '../constants'
import { OpenWithMenu } from '../OpenWithMenu'
import { ResizeHandle } from '../ResizeHandle'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useTabsStore } from '@/stores/tabs-store'
import type { PreviewLink } from '@/lib/markdown-preview-link'
import { basename } from '@/lib/workspace-files'
import { closePreviewFile, openPreviewFile, previewFilesOf } from '@/lib/workspace-preview-files'
import { FileAppIcon } from '@/components/mcp-apps/FileAppIcon'
import { FilePreviewPane } from '@/components/workspace-browser/FilePreviewPane'
import { WorkspaceFileTree, type WorkspaceFileTreeHandle } from '@/components/workspace-browser/WorkspaceFileTree'
import { useGitRepoInvalidation } from '@/lib/git-queries'
import { useChangedFiles, useDiffBase } from '@/components/workspace-browser/useFileBaseDiff'
import { useFilePreviewDiffStore } from '@/stores/file-preview-diff-store'
import type { LineStat } from '@/components/workspace-browser/tree-line-stats'
import { TOOLBAR_ICON_BUTTON, TOOLBAR_ICON_BUTTON_ON } from '@/components/ui/toolbar-styles'
import { PANEL_TAB_BUTTON_CLASS, PANEL_TAB_CLOSE_CLASS, PANEL_TAB_TITLE_CLASS, panelTabClass } from '../tabs/tab-styles'
import type { PanelId } from '../tabs/types'

interface WorkspaceBrowserTabProps {
  /** False while another tab is showing. */
  isActive?: boolean
  panelId: PanelId
  tabId: string
  rootPath: string
  selectedPath: string | null
  openPaths?: string[]
  recentPaths?: string[]
  gotoLine?: number
  gotoHeading?: string
  gotoNonce?: number
}

/**
 * Single tab combining file tree (right) and file preview (left), matching
 * Codex's design: one row of capsules across the top (left: file breadcrumb
 * and view / change controls; right: navigation, find, refresh, diff / tree
 * toggles and "Open"), the preview and
 * tree side by side below it. Selecting a file in the tree opens it in the preview strip
 * next to the files already open (evicting the least recently viewed past
 * `MAX_PREVIEW_FILES`) and makes it `payload.selectedPath`. The tree and
 * preview are shared with the mobile Files screen via {@link WorkspaceFileTree}
 * and {@link FilePreviewPane}.
 */
export function WorkspaceBrowserTab({
  isActive = true,
  panelId,
  tabId,
  rootPath,
  selectedPath,
  openPaths,
  recentPaths,
  gotoLine,
  gotoHeading,
  gotoNonce,
}: WorkspaceBrowserTabProps) {
  const intl = useIntl()
  const treeApiRef = useRef<WorkspaceFileTreeHandle | null>(null)
  const fileTreeRef = useRef<HTMLElement | null>(null)
  const isTreeVisible = useAppShellStore((s) => !s.workspaceTreeHidden[tabId])
  const toggleWorkspaceTree = useAppShellStore((s) => s.toggleWorkspaceTree)
  const updateTab = useTabsStore((s) => s.updateTab)
  const previewHistory = useAppShellStore((s) => s.workspacePreviewHistory[tabId])
  const pushPreviewHistory = useAppShellStore((s) => s.pushWorkspacePreviewHistory)
  const stepPreviewHistory = useAppShellStore((s) => s.stepWorkspacePreviewHistory)
  // Bumped by the refresh button to force FilePreviewPane to re-read the file.
  const [previewReloadNonce, setPreviewReloadNonce] = useState(0)
  const [fileTreeWidth, setFileTreeWidth] = useState(SIDE_FILE_TREE_DEFAULT_WIDTH)
  // No width transition while dragging the edge, or the tree lags the pointer.
  const [isResizingTree, setIsResizingTree] = useState(false)
  // Breadcrumb and view controls, filled by the active preview pane.
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null)
  // Find / outline buttons alongside the right-hand toolbar actions.
  const [toolbarEndSlot, setToolbarEndSlot] = useState<HTMLDivElement | null>(null)
  // Git badges in the tree, against the same base as the preview's diff. The
  // repo watcher keeps them (and the diffs) current as files change on disk.
  const git = useTabsStore((s) => !s.coordinator || s.coordinator.cwd !== rootPath || !!s.coordinator.git)
  useGitRepoInvalidation(git ? rootPath : null)
  const changedFiles = useChangedFiles(rootPath, git)
  const diffAvailable = useDiffBase(rootPath, git).available
  const diffEnabled = useFilePreviewDiffStore((s) => s.enabled)
  const setDiffEnabled = useFilePreviewDiffStore((s) => s.setEnabled)
  // `+28 -10` beside changed files, only while the preview shows the diff.
  const showLineStats = diffEnabled && diffAvailable
  const lineStats = useMemo(() => {
    if (!showLineStats || changedFiles == null) return null
    const stats = new Map<string, LineStat>()
    for (const file of changedFiles) {
      if (file.additions == null || file.deletions == null) continue
      stats.set(file.path, { additions: file.additions, deletions: file.deletions })
    }
    return stats
  }, [showLineStats, changedFiles])

  const historyIndex = previewHistory?.index ?? -1
  const historyLength = previewHistory?.entries.length ?? 0
  const canGoBack = historyIndex > 0
  const canGoForward = historyIndex >= 0 && historyIndex < historyLength - 1

  // Records every file the preview lands on, wherever the navigation came
  // from — the tree, a file citation in chat, `openWorkspaceFilePreview`. Going
  // back/forward moves the cursor first, so the push below sees the path it is
  // already parked on and does nothing.
  useEffect(() => {
    if (selectedPath == null) return
    pushPreviewHistory(tabId, selectedPath)
  }, [pushPreviewHistory, selectedPath, tabId])

  const files = previewFilesOf({ selectedPath, openPaths, recentPaths })

  const showFile = (target: string | PreviewLink) => {
    const absolutePath = typeof target === 'string' ? target : target.path
    updateTab(panelId, tabId, {
      title: basename(absolutePath),
      payload: {
        type: 'workspace-browser',
        rootPath,
        selectedPath: absolutePath,
        ...openPreviewFile(files, absolutePath),
        ...(typeof target !== 'string' && {
          gotoLine: target.line,
          gotoHeading: target.heading,
          gotoNonce: (gotoNonce ?? 0) + 1,
        }),
      },
    })
  }

  const closeFile = (absolutePath: string) => {
    const next = closePreviewFile(files, absolutePath, selectedPath)
    updateTab(panelId, tabId, {
      title: next.selectedPath != null ? basename(next.selectedPath) : basename(rootPath),
      payload: { type: 'workspace-browser', rootPath, ...next },
    })
  }

  const goHistory = (delta: number) => {
    const path = stepPreviewHistory(tabId, delta)
    if (path == null) return
    showFile(path)
  }

  const backButton = (
    <HistoryNavButton
      label={intl.formatMessage({
        id: 'workspaceBrowser.previousFile',
        defaultMessage: 'Previous file',
      })}
      disabled={!canGoBack}
      onClick={() => goHistory(-1)}
    >
      <ArrowLeft className="h-3.5 w-3.5" />
    </HistoryNavButton>
  )

  const forwardButton = (
    <HistoryNavButton
      label={intl.formatMessage({
        id: 'workspaceBrowser.nextFile',
        defaultMessage: 'Next file',
      })}
      disabled={!canGoForward}
      onClick={() => goHistory(1)}
    >
      <ArrowRight className="h-3.5 w-3.5" />
    </HistoryNavButton>
  )

  const refreshButton = (
    <button
      type="button"
      onClick={() => {
        treeApiRef.current?.refresh()
        setPreviewReloadNonce((n) => n + 1)
      }}
      aria-label={intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
      title={intl.formatMessage({
        id: 'workspaceBrowser.refreshTitle',
        defaultMessage: 'Refresh file tree and preview',
      })}
      className={TOOLBAR_ICON_BUTTON}
    >
      <RefreshCw className="h-3.5 w-3.5" />
    </button>
  )

  // Shows / hides the changed lines in the preview; the tree's badges stay.
  const diffLabel = diffEnabled
    ? intl.formatMessage({ id: 'filePreview.diff.hide', defaultMessage: 'Hide changes' })
    : intl.formatMessage({ id: 'filePreview.diff.show', defaultMessage: 'Show changes' })
  const diffToggle = diffAvailable ? (
    <button
      type="button"
      onClick={() => setDiffEnabled(!diffEnabled)}
      aria-label={diffLabel}
      aria-pressed={diffEnabled}
      title={diffLabel}
      className={cn(TOOLBAR_ICON_BUTTON, diffEnabled && TOOLBAR_ICON_BUTTON_ON)}
    >
      <FileDiff className="h-3.5 w-3.5" />
    </button>
  ) : null

  const toggleButton = (
    <button
      type="button"
      onClick={() => toggleWorkspaceTree(tabId)}
      aria-label={
        isTreeVisible
          ? intl.formatMessage({ id: 'review.hideFileTree', defaultMessage: 'Hide file tree' })
          : intl.formatMessage({ id: 'review.showFileTree', defaultMessage: 'Show file tree' })
      }
      aria-pressed={isTreeVisible}
      title={
        isTreeVisible
          ? intl.formatMessage({ id: 'review.hideFileTree', defaultMessage: 'Hide file tree' })
          : intl.formatMessage({ id: 'review.showFileTree', defaultMessage: 'Show file tree' })
      }
      // Match Codex: same `Folders` glyph in both states; the button is filled
      // while the pane is open and ghost (hover-only) while closed.
      className={cn(TOOLBAR_ICON_BUTTON, isTreeVisible && TOOLBAR_ICON_BUTTON_ON)}
    >
      <Folders className="h-3.5 w-3.5" />
    </button>
  )

  return (
    // data-find-scope: ⌘F in the tree searches the file on screen too.
    <div data-find-scope className="flex h-full min-h-0 flex-col">
      {/* @container: the toolbar drops labels / history arrows when the panel is
          narrow. Around the bars only, never the file: WebKit restyles everything
          inside a container on each width change, ~150ms a frame for a long
          document while the sidebar slides. z-20 keeps the outline menu over
          the file below. */}
      <div className="@container relative z-20 shrink-0">
        {files.openPaths.length > 1 && (
          <div className="flex shrink-0 items-center">
            <div className="flex shrink-0 gap-0.5 pl-2 @min-[640px]:hidden">
              {backButton}
              {forwardButton}
            </div>
            <PreviewFileStrip
              openPaths={files.openPaths}
              selectedPath={selectedPath}
              onSelect={showFile}
              onClose={closeFile}
            />
          </div>
        )}
        <div className="flex h-10 shrink-0 items-center gap-1.5 px-2">
          <div ref={setToolbarSlot} className="flex min-w-0 flex-1 items-center gap-1.5" />
          <div className="flex shrink-0 items-center gap-0.5">
            <div ref={setToolbarEndSlot} className="flex items-center gap-0.5 empty:hidden" />
            <div className="flex items-center gap-0.5 @max-[640px]:hidden">
              {backButton}
              {forwardButton}
            </div>
            {refreshButton}
            {diffToggle}
            {toggleButton}
            <div className="ml-1">
              <OpenWithMenu targetPath={selectedPath ?? rootPath} />
            </div>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {/* Every open file stays mounted so switching back keeps its scroll
            position, view mode and find state; only the selected one shows. */}
        <div className="relative min-w-0 flex-1">
          {files.openPaths.length === 0 || selectedPath == null ? (
            <FilePreviewPane
              selectedPath={null}
              toolbarSlot={toolbarSlot}
              toolbarEndSlot={toolbarEndSlot}
              className="absolute inset-0"
            />
          ) : (
            files.openPaths.map((path) => {
              const isSelected = path === selectedPath
              return (
                <FilePreviewPane
                  key={path}
                  selectedPath={path}
                  rootPath={rootPath}
                  active={isSelected}
                  onScreen={isSelected && isActive}
                  onOpenLink={showFile}
                  gotoLine={isSelected ? gotoLine : undefined}
                  gotoHeading={isSelected ? gotoHeading : undefined}
                  gotoNonce={isSelected ? gotoNonce : undefined}
                  reloadNonce={previewReloadNonce}
                  toolbarSlot={toolbarSlot}
                  toolbarEndSlot={toolbarEndSlot}
                  gitChanges
                  className={cn('absolute inset-0 bg-background', !isSelected && 'invisible')}
                />
              )
            })
          )}
        </div>
        {/* Width 0 ↔ target, like the review tab's tree: the preview narrows
            and widens with it instead of jumping. Kept mounted while closed so
            reopening finds its folders and scroll as they were. */}
        <aside
          ref={fileTreeRef}
          className={cn(
            'relative h-full min-h-0 min-w-0 shrink-0 overflow-hidden border-l border-border/50',
            !isResizingTree && 'transition-[width] ease-[cubic-bezier(0.32,0.72,0,1)] will-change-[width]',
            !isTreeVisible && 'pointer-events-none border-l-0',
          )}
          style={{
            width: isTreeVisible ? fileTreeWidth : 0,
            maxWidth: '50%',
            transitionDuration: isResizingTree ? '0ms' : `${PANEL_ANIMATION_DURATION * 1000}ms`,
          }}
          aria-hidden={!isTreeVisible}
          inert={!isTreeVisible}
        >
          {/* Pinned to the right edge at full width, so closing slides the
              tree out instead of squeezing its rows. */}
          <div
            className="absolute bottom-0 right-0 top-0 flex flex-col"
            style={{ width: fileTreeWidth, minWidth: fileTreeWidth }}
          >
            <WorkspaceFileTree
              rootPath={rootPath}
              selectedPath={selectedPath}
              onSelectFile={showFile}
              apiRef={treeApiRef}
              gitStatus={changedFiles}
              lineStats={lineStats}
              className="min-h-0 flex-1"
            />
          </div>
          {isTreeVisible && (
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
      </div>
    </div>
  )
}

/**
 * The files open in this tab's preview. Only shown once a second file is open —
 * with one file the preview header's breadcrumb already says what's on screen.
 */
function PreviewFileStrip({
  openPaths,
  selectedPath,
  onSelect,
  onClose,
}: {
  openPaths: string[]
  selectedPath: string | null
  onSelect: (path: string) => void
  onClose: (path: string) => void
}) {
  const intl = useIntl()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const names = openPaths.map((path) => basename(path))

  // Keep the selected file in view when it was opened off-screen.
  // Not `scrollIntoView`: that also walks every scrollable ancestor, forcing a
  // layout of all the mounted previews each step (~3s with two long markdown
  // files open). Only the strip itself needs to move.
  useEffect(() => {
    const strip = scrollRef.current
    const tab = strip?.querySelector<HTMLElement>('[data-selected="true"]')
    if (strip == null || tab == null) return
    // The strip is `relative`, so offsetLeft is measured from its padding edge.
    const left = tab.offsetLeft
    const right = left + tab.offsetWidth
    if (left < strip.scrollLeft) strip.scrollLeft = left
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth
  }, [selectedPath])

  return (
    <div
      ref={scrollRef}
      onWheel={(e) => {
        if (scrollRef.current != null && e.deltaX === 0) scrollRef.current.scrollLeft += e.deltaY
      }}
      className="relative flex h-10 min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2"
      style={{ scrollbarWidth: 'none' }}
    >
      {openPaths.map((path, index) => {
        const name = names[index]
        const isSelected = path === selectedPath
        // Two open `index.ts` need their folder to be told apart.
        const parent =
          names.indexOf(name) !== names.lastIndexOf(name)
            ? basename(path.slice(0, path.length - name.length - 1))
            : null
        return (
          <div
            key={path}
            data-selected={isSelected ? 'true' : undefined}
            title={path}
            onMouseDown={(e) => {
              // Middle click closes, like browser and editor tabs.
              if (e.button === 1) {
                e.preventDefault()
                onClose(path)
              }
            }}
            className={cn(panelTabClass(isSelected), 'relative')}
          >
            <button
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelect(path)}
              className={PANEL_TAB_BUTTON_CLASS}
            >
              <FileAppIcon name={name} className="h-3.5 w-3.5 shrink-0" />
              <span className={PANEL_TAB_TITLE_CLASS}>{name}</span>
              {parent != null && <span className="shrink-0 truncate text-muted-foreground">{parent}</span>}
            </button>
            <button
              type="button"
              aria-label={intl.formatMessage(
                { id: 'workspaceBrowser.closeFile', defaultMessage: 'Close {name}' },
                { name },
              )}
              onClick={() => onClose(path)}
              className={cn(PANEL_TAB_CLOSE_CLASS, 'relative z-10')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Back / forward arrow for the preview history. Matches the in-app browser's
 * NavButton so the two toolbars read the same, including the dimmed,
 * hover-inert disabled state at either end of the history.
 */
function HistoryNavButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={TOOLBAR_ICON_BUTTON}
    >
      {children}
    </button>
  )
}

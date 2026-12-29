import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useIntl, FormattedMessage } from "react-intl"
import { Loader2, Search, X } from "lucide-react"
import {
  FileTree as PierreFileTree,
  useFileTree,
  useFileTreeSelection,
} from "@pierre/trees/react"
import type { FileTree, FileTreeChildPage, GitStatusEntry } from "@pierre/trees"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { onNode, useChatApi, useChatNodeId } from "@/lib/chat-api-context"
import { cn } from "@/lib/utils"
import { useFileTreeSearchStore } from "@/stores/file-tree-search-store"
import { useFileTreeExpansionStore } from "@/stores/file-tree-expansion-store"
import {
  isDirectoryPath,
  readDirAsTreePaths,
  toAbsolutePath,
  toTreePath,
} from "@/lib/workspace-files"
import {
  WORKSPACE_DIR_STALE_MS,
  workspaceDirKeys,
} from "@/lib/workspace-dir-queries"
import { useResolvedMode } from "@/hooks/useResolvedMode"
import {
  LINE_STAT_CSS,
  TREE_ICONS,
  useLineStatRenderer,
  useRedrawOnLineStats,
  type LineStat,
} from "./tree-line-stats"

/**
 * Pierre rings whichever row has focus, so a mouse click leaves a dark frame on
 * the row. Keep the ring for keyboard navigation (`:focus-visible`) and drop it
 * when the row was focused by the pointer.
 */
/**
 * No rubber band at the ends, for every Pierre tree. While iOS bounces past
 * the last row, scrollTop runs beyond rows × rowHeight − viewport, and Pierre
 * writes it back to that maximum on every scroll event, so the bounce
 * animation and the clamp pull against each other and the list shakes. Same
 * fix as PullToRefresh's scroller. Not behind `(hover: none)`: an iPad that
 * has ever seen a pointer reports hover, and it bounces all the same.
 */
export const TREE_NO_BOUNCE_CSS = `
  [data-file-tree-virtualized-scroll='true'] {
    overscroll-behavior-y: none;
  }
`

const TREE_UNSAFE_CSS = `
  [data-type='item'][data-item-focused='true']:focus:not(:focus-visible)::before {
    outline-color: transparent;
  }

  /*
   * On touch screens :hover sticks to the row the finger landed on. The list is
   * virtualized, so while scrolling that row element is handed other names and
   * the tint appears to ride along under the finger, then snaps back on
   * release. Touch has no real hover, so drop the hover tint there.
   */
  @media (hover: none) {
    [data-type='item']:hover:not([data-item-selected='true']) {
      background-color: var(--trees-bg);
    }
  }
${TREE_NO_BOUNCE_CSS}
${LINE_STAT_CSS}
`

/**
 * Tighten the default Codex-tree layout and theme it from the app. Shared by
 * the directory tree and the search results tree so the two read as one.
 * Pierre's host element exposes these CSS variables; reducing them brings the
 * chevron up against the file name (default 16px outer inset + 8px level gap
 * leaves a wide empty band on the left, especially in a narrow side panel).
 */
function treeStyle(mode: string, touch = false): React.CSSProperties {
  return {
    height: "100%",
    // Pierre themes via light-dark() (follows the OS, not our `.dark`
    // class); pin color-scheme to our resolved mode so colors track the
    // app theme, then match the app surface instead of Pierre's #f8f8f8.
    colorScheme: mode,
    "--trees-bg-override": "var(--color-background)",
    "--trees-fg-override": "var(--color-foreground)",
    "--trees-selected-fg-override": "var(--color-foreground)",
    // Pierre outlines the focused row in its accent blue. The selected row
    // already reads from its background fill, so drop the ring on it and
    // let keyboard focus use our theme ring instead of pierre's blue.
    "--trees-selected-focused-border-color-override": "transparent",
    "--trees-focus-ring-color-override": "var(--color-ring)",
    "--trees-fg-muted-override": "var(--color-muted-foreground)",
    "--trees-padding-inline-override": touch ? "14px" : "6px",
    "--trees-level-gap-override": touch ? "10px" : "6px",
    "--trees-item-padding-x-override": "4px",
    "--trees-item-margin-x-override": "2px",
    ...(touch && {
      "--trees-font-size-override": "16px",
      "--trees-icon-width-override": "20px",
      "--trees-item-row-gap-override": "10px",
    }),
  } as React.CSSProperties
}

/** What floats over the list's top and bottom edges on a phone (CSS lengths). */
interface ContentInset {
  top: string
  bottom: string
}

/**
 * Keep `inset` free before the first row and after the last, inside the scroll
 * range, so rows scroll under the bars floating there.
 *
 * Padding alone doesn't work: Pierre takes the range to be rows − viewport and,
 * on every scroll event, writes a scrollTop beyond that back to it, so the list
 * shakes at the bottom and its last rows can't be reached. So this scroller
 * reports how far the rows have scrolled, leaving the padding out, which always
 * stays within Pierre's range. The browser's own scrolling doesn't go through
 * the property.
 */
function padScroller(scroller: HTMLElement, inset: ContentInset) {
  scroller.style.paddingBlock = `${inset.top} ${inset.bottom}`
  const native = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")
  const padding = () => {
    const style = getComputedStyle(scroller)
    return { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  }
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => {
      const { top, bottom } = padding()
      const end = scroller.scrollHeight - scroller.clientHeight - top - bottom
      return Math.max(0, Math.min(native?.get?.call(scroller) - top, end))
    },
    set: (value: number) => native?.set?.call(scroller, value > 0 ? value + padding().top : 0),
  })
  return () => {
    scroller.style.paddingBlock = ""
    Reflect.deleteProperty(scroller, "scrollTop")
  }
}

/** Pierre's tree in the app's theme; the directory tree and the search results share it. */
function ThemedTree({ model, touch, contentInset }: {
  model: FileTree
  touch: boolean
  contentInset?: ContentInset
}) {
  const mode = useResolvedMode()
  const top = contentInset?.top
  const bottom = contentInset?.bottom
  // Pierre fills its shadow root one render after its host mounts. Holding our
  // own node in state puts the effect below in that same render, after Pierre's.
  const [mounted, setMounted] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (mounted == null || top == null || bottom == null) return
    const scroller = model.getFileTreeContainer()?.shadowRoot
      ?.querySelector<HTMLElement>("[data-file-tree-virtualized-scroll]")
    return scroller ? padScroller(scroller, { top, bottom }) : undefined
  }, [mounted, model, top, bottom])
  return (
    <div ref={setMounted} className="h-full">
      <PierreFileTree model={model} style={treeStyle(mode, touch)} />
    </div>
  )
}

export interface WorkspaceFileTreeHandle {
  refresh: () => void
}

interface WorkspaceFileTreeProps {
  rootPath: string
  /** Absolute path to reveal, or null when no tab is open. Omit for a picker
   * that clears each selection so the same file can be opened again. */
  selectedPath?: string | null
  /** Called with the absolute path when a file (not a directory) is selected. */
  onSelectFile: (absolutePath: string) => void
  /** Lets a parent's refresh button drive the tree's in-place reload. */
  apiRef?: React.MutableRefObject<WorkspaceFileTreeHandle | null>
  /**
   * Git badges: M / A / U on changed files and a dot on every folder above
   * one, including folders not loaded yet. Absent = no badges (mobile).
   */
  gitStatus?: readonly GitStatusEntry[] | null
  /** Added / removed lines per changed file (tree path), shown at the end of its row. */
  lineStats?: ReadonlyMap<string, LineStat> | null
  /** Rows scroll under these edges and only start and end clear of them. */
  contentInset?: ContentInset
  /** On iOS the navigation bar owns the filter and the rows are touch targets. */
  navigationSearch?: boolean
  className?: string
}

/**
 * The directory tree half of the workspace browser, extracted so the desktop
 * {@link WorkspaceBrowserTab} and the mobile Files screen share one tree
 * implementation (lazy-load on expand, reconcile on refresh, Pierre theming).
 * Selection is surfaced via {@link onSelectFile}; the consumer decides what to
 * do with it (desktop opens a tab, mobile pushes a preview screen).
 */
export function WorkspaceFileTree({
  rootPath,
  selectedPath,
  onSelectFile,
  apiRef,
  gitStatus,
  lineStats,
  contentInset,
  navigationSearch = false,
  className,
}: WorkspaceFileTreeProps) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const [initialPaths, setInitialPaths] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const treeRef = useRef<WorkspaceFileTreeHandle | null>(null)
  const queryClient = useQueryClient()
  // Kept per workspace outside this component, like Codex: switching apps,
  // tabs or panes and coming back finds the filter as it was left.
  const query = useFileTreeSearchStore((s) => s.queryByRoot[rootPath] ?? "")
  const setQuery = useFileTreeSearchStore((s) => s.setQuery)
  const searching = query.trim() !== ""

  // The toolbar still works while search results or a failed root listing
  // are visible. Only a loaded directory tree can reconcile rows in place.
  useImperativeHandle(apiRef, () => ({
    refresh() {
      void queryClient.invalidateQueries({ queryKey: ["workspace-file-search", rootPath] })
      if (error != null) setAttempt(n => n + 1)
      else treeRef.current?.refresh()
    },
  }), [queryClient, rootPath, error])

  useEffect(() => {
    let cancelled = false
    setInitialPaths(null)
    setError(null)
    // Root listing goes through the query cache (treeDir "") like every other
    // directory, so the manual refresh can invalidate + re-read it too.
    queryClient
      .fetchQuery({
        queryKey: onNode(workspaceDirKeys.dir(rootPath, ""), nodeId),
        queryFn: () => readDirAsTreePaths(rootPath, rootPath, api),
        staleTime: WORKSPACE_DIR_STALE_MS,
      })
      .then((paths) => {
        // TreeInner reveals the selected file by loading its parents.
        if (!cancelled) setInitialPaths(paths)
      })
      .catch((err) => {
        if (cancelled) return
        console.error("WorkspaceFileTree: failed to load root", err)
        setError(err instanceof Error ? err.message : "Failed to load directory")
      })
    return () => {
      cancelled = true
    }
  }, [rootPath, queryClient, api, nodeId, attempt])

  const tree =
    error != null ? (
      <div className="flex h-full items-center justify-center px-4 text-xs text-destructive">{error}</div>
    ) : initialPaths == null ? (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground"><FormattedMessage id="common.loading" defaultMessage="Loading…" /></div>
    ) : (
      <TreeInner
        key={rootPath}
        rootPath={rootPath}
        initialPaths={initialPaths}
        touch={navigationSearch}
        selectedPath={selectedPath}
        onSelectFile={onSelectFile}
        apiRef={treeRef}
        gitStatus={gitStatus}
        lineStats={lineStats}
        contentInset={contentInset}
      />
    )

  return (
    <div className={cn("flex flex-col", className)}>
      {!navigationSearch && <FileFilterInput value={query} onChange={(value) => setQuery(rootPath, value)} />}
      <div className="relative min-h-0 flex-1">
        {/* Hidden, not unmounted, while a filter is up: clearing it brings the
            tree back with the folders that were open. */}
        <div className={cn("absolute inset-0", searching && "invisible")}>{tree}</div>
        {searching && (
          <div className="absolute inset-0">
            <SearchResults
              touch={navigationSearch}
              rootPath={rootPath}
              query={query.trim()}
              selectedPath={selectedPath}
              onSelectFile={onSelectFile}
              gitStatus={gitStatus}
              lineStats={lineStats}
              contentInset={contentInset}
            />
          </div>
        )}
      </div>
    </div>
  )
}

/** The filter box above a file tree; shared with the review tab's changed-files tree. */
export function FileFilterInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const intl = useIntl()
  const label = intl.formatMessage({ id: "workspaceBrowser.filterFiles", defaultMessage: "Filter files…" })
  return (
    <div className="shrink-0 px-2 pb-1.5 pt-1">
      <div className="flex h-8 items-center gap-1.5 rounded-lg border border-border/50 bg-muted/30 pl-2 pr-1 focus-within:border-border dark:border-border/35">
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && value !== "") {
              e.stopPropagation()
              onChange("")
            }
          }}
          placeholder={label}
          aria-label={label}
          spellCheck={false}
          autoComplete="off"
          // 16px on a phone, or iOS zooms the page in when it takes focus.
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/70 md:text-xs"
        />
        {value !== "" && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label={intl.formatMessage({ id: "workspaceBrowser.clearFilter", defaultMessage: "Clear filter" })}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}

/** Wait this long after the last keystroke before asking the server. */
const SEARCH_DEBOUNCE_MS = 120

/**
 * The filter's results: a fuzzy search over every file in the workspace (not
 * just the folders opened so far), shown as their own tree with every folder
 * open — Codex's layout. The previous results stay up while the next ones load.
 */
function SearchResults({
  touch,
  rootPath,
  query,
  selectedPath,
  onSelectFile,
  gitStatus,
  lineStats,
  contentInset,
}: {
  touch: boolean
  rootPath: string
  query: string
  selectedPath?: string | null
  onSelectFile: (absolutePath: string) => void
  gitStatus?: readonly GitStatusEntry[] | null
  lineStats?: ReadonlyMap<string, LineStat> | null
  contentInset?: ContentInset
}) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const [debounced, setDebounced] = useState(query)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query])
  const results = useQuery({
    queryKey: onNode(["workspace-file-search", rootPath, debounced], nodeId),
    queryFn: () => api.searchFiles(rootPath, debounced),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
    // A search is retyped, not retried: backing off and retrying a failed one
    // only kept the spinner up for seconds before the same failure.
    retry: false,
  })
  const files = results.data
  if (results.isError) {
    return (
      <SearchStatus top={contentInset?.top}>
        <FormattedSearchStatus kind="failed" />
      </SearchStatus>
    )
  }
  if (files == null) {
    return (
      <SearchStatus top={contentInset?.top}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <FormattedSearchStatus kind="searching" />
      </SearchStatus>
    )
  }
  if (files.length === 0) {
    return (
      <SearchStatus top={contentInset?.top}>
        <FormattedSearchStatus kind={results.isFetching ? "searching" : "empty"} />
      </SearchStatus>
    )
  }
  return (
    <ResultsTree
      touch={touch}
      // A new set of results is a new tree: Pierre reads its paths only once.
      key={files.join("\n")}
      rootPath={rootPath}
      files={files}
      selectedPath={selectedPath}
      onSelectFile={onSelectFile}
      gitStatus={gitStatus}
      lineStats={lineStats}
      contentInset={contentInset}
    />
  )
}

function SearchStatus({ top, children }: { top?: string; children: React.ReactNode }) {
  return (
    <div style={{ paddingTop: top }}>
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">{children}</div>
    </div>
  )
}

function FormattedSearchStatus({ kind }: { kind: "searching" | "empty" | "failed" }) {
  const intl = useIntl()
  return (
    <span className={kind === "failed" ? "text-destructive" : undefined}>
      {kind === "searching"
        ? intl.formatMessage({ id: "workspaceBrowser.searchingFiles", defaultMessage: "Searching files…" })
        : kind === "empty"
          ? intl.formatMessage({ id: "workspaceBrowser.noMatchingFiles", defaultMessage: "No matching files" })
          : intl.formatMessage({ id: "workspaceBrowser.searchFailed", defaultMessage: "Couldn't search files" })}
    </span>
  )
}

function ResultsTree({
  touch,
  rootPath,
  files,
  selectedPath,
  onSelectFile,
  gitStatus,
  lineStats,
  contentInset,
}: {
  touch: boolean
  rootPath: string
  files: string[]
  selectedPath?: string | null
  onSelectFile: (absolutePath: string) => void
  gitStatus?: readonly GitStatusEntry[] | null
  lineStats?: ReadonlyMap<string, LineStat> | null
  contentInset?: ContentInset
}) {
  const renderLineStats = useLineStatRenderer(lineStats)
  const selectedTreePath =
    selectedPath != null && selectedPath.startsWith(`${rootPath}/`) ? toTreePath(rootPath, selectedPath, false) : null
  const fileTreeOptions = useMemo(
    () => ({
      paths: files,
      itemHeight: touch ? 44 : undefined,
      initialExpansion: "open" as const,
      flattenEmptyDirectories: true,
      search: false,
      icons: TREE_ICONS,
      renderRowDecoration: renderLineStats,
      unsafeCSS: TREE_UNSAFE_CSS,
      initialSelectedPaths: selectedTreePath != null && files.includes(selectedTreePath) ? [selectedTreePath] : undefined,
    }),
    // Pierre reads options ONLY at first render; new results remount via `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  const { model } = useFileTree(fileTreeOptions)

  useEffect(() => {
    model.setGitStatus(gitStatus ?? undefined)
  }, [model, gitStatus])
  useRedrawOnLineStats(model, lineStats)

  // Only a row picked here opens a file; the initial selection is the file
  // already on screen.
  const selectedPaths = useFileTreeSelection(model)
  const keepSelection = selectedPath !== undefined
  const lastPickRef = useRef<string | null>(selectedTreePath)
  const onSelectFileRef = useRef(onSelectFile)
  onSelectFileRef.current = onSelectFile
  useEffect(() => {
    const treePath = selectedPaths[0]
    if (treePath == null || isDirectoryPath(treePath) || treePath === lastPickRef.current) return
    if (keepSelection) lastPickRef.current = treePath
    else model.getItem(treePath)?.deselect()
    onSelectFileRef.current(toAbsolutePath(rootPath, treePath))
  }, [selectedPaths, rootPath, model, keepSelection])

  return <ThemedTree model={model} touch={touch} contentInset={contentInset} />
}

interface TreeInnerProps {
  touch: boolean
  rootPath: string
  /** The root's listing, already loaded — caller guarantees non-null. */
  initialPaths: string[]
  selectedPath?: string | null
  onSelectFile: (absolutePath: string) => void
  apiRef?: React.MutableRefObject<WorkspaceFileTreeHandle | null>
  gitStatus?: readonly GitStatusEntry[] | null
  lineStats?: ReadonlyMap<string, LineStat> | null
  contentInset?: ContentInset
}

/** A directory listing as a Pierre child page: every folder in it is still unloaded. */
const childPage = (paths: readonly string[]): FileTreeChildPage => ({
  paths,
  unloadedDirectories: paths.filter(isDirectoryPath),
})

/** A folder's load state, or undefined when the path isn't a folder in the tree (Pierre throws then). */
const loadStateOf = (model: FileTree, path: string) => {
  const item = model.getItem(path)
  return item != null && item.isDirectory() ? model.getDirectoryLoadState(path) : undefined
}

/**
 * Resolve once `check` holds, re-checking on every model change. Resolves
 * false if `failed` turns true first or the signal aborts.
 */
function waitForTree(
  model: FileTree,
  check: () => boolean,
  failed: () => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (check()) return resolve(true)
    let unsubscribe = () => {}
    const finish = (value: boolean) => {
      unsubscribe()
      signal.removeEventListener("abort", onAbort)
      resolve(value)
    }
    const onAbort = () => finish(false)
    signal.addEventListener("abort", onAbort)
    unsubscribe = model.subscribe(() => {
      if (check()) finish(true)
      else if (failed()) finish(false)
    })
  })
}

/**
 * Pierre's useFileTree creates the model exactly once with the initial options.
 * So this stays unmounted until initialPaths are ready (the parent gates it),
 * otherwise the model starts with an empty path list and never recovers.
 *
 * Folders load on demand through Pierre's own loader (`loadOnExpand`), which
 * also draws each folder's loading / failed state.
 */
function TreeInner({
  touch,
  rootPath,
  initialPaths,
  selectedPath,
  onSelectFile,
  apiRef,
  gitStatus,
  lineStats,
  contentInset,
}: TreeInnerProps) {
  const intl = useIntl()
  const renderLineStats = useLineStatRenderer(lineStats)
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const queryClient = useQueryClient()

  /** Read a directory's immediate children through the query cache. */
  const loadDir = useCallback(
    (treeDir: string) => {
      const absoluteDir =
        treeDir === "" ? rootPath : toAbsolutePath(rootPath, treeDir)
      return queryClient.fetchQuery({
        queryKey: onNode(workspaceDirKeys.dir(rootPath, treeDir), nodeId),
        queryFn: () => readDirAsTreePaths(rootPath, absoluteDir, api),
        staleTime: WORKSPACE_DIR_STALE_MS,
      })
    },
    [queryClient, rootPath, api, nodeId]
  )

  /** Re-read a loaded folder and apply the listing in place (keeps what's open below it). */
  const modelRef = useRef<FileTree | null>(null)
  const refreshDir = useCallback(
    (treeDir: string) =>
      loadDir(treeDir)
        .then((children) => modelRef.current?.replaceChildren(treeDir === "" ? null : treeDir, childPage(children)))
        .catch((err) => console.error("WorkspaceFileTree: failed to refresh", treeDir, err)),
    [loadDir]
  )
  const refreshDirRef = useRef(refreshDir)
  refreshDirRef.current = refreshDir

  const setExpanded = useFileTreeExpansionStore((s) => s.setExpanded)

  const fileTreeOptions = useMemo(
    () => ({
      paths: initialPaths,
      itemHeight: touch ? 44 : undefined,
      unloadedDirectories: initialPaths.filter(isDirectoryPath),
      initialExpansion: "closed" as const,
      flattenEmptyDirectories: true,
      // Searching is ours (FileFilterInput): Pierre's only knows the folders
      // loaded so far.
      search: false,
      // Pierre only renders coloured glyphs in the `complete` set.
      icons: TREE_ICONS,
      renderRowDecoration: renderLineStats,
      unsafeCSS: TREE_UNSAFE_CSS,
      labels: {
        folderLoading: intl.formatMessage({ id: "workspaceBrowser.folderLoading", defaultMessage: "Loading…" }),
        folderLoadError: intl.formatMessage({ id: "workspaceBrowser.folderLoadError", defaultMessage: "Couldn't load folder" }),
      },
      onExpandedChange: (path: string, expanded: boolean) => {
        const model = modelRef.current
        if (model == null) return
        setExpanded(rootPath, model.getExpandedPaths())
        // Pierre loads a folder once. Reopening one that is already loaded
        // re-reads it (cache-cheap within the stale window), so outside edits
        // show up without the refresh button — as before.
        if (expanded && loadStateOf(model, path) === "loaded") {
          void refreshDirRef.current(path)
        }
      },
    }),
    // Pierre reads options ONLY at first render — these deps are intentionally
    // frozen. Remounting via the `key={rootPath}` on the parent handles
    // root changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const { model } = useFileTree(fileTreeOptions)
  modelRef.current = model

  // Badges update in place: the tree, its expansion and scroll stay put.
  useEffect(() => {
    model.setGitStatus(gitStatus ?? undefined)
  }, [model, gitStatus])
  useRedrawOnLineStats(model, lineStats)

  // Load a folder's children the first time it opens.
  useEffect(() => {
    const connection = model.loadOnExpand(async (directory) => childPage(await loadDir(directory)))
    return () => connection.dispose()
  }, [model, loadDir])

  // Reopen the folders that were open when this tree was last on screen.
  // Pierre loads any of them (and their parents) that it doesn't have yet.
  useEffect(() => {
    const saved = useFileTreeExpansionStore.getState().expandedByRoot[rootPath]
    if (saved != null && saved.length > 0) model.setExpandedPaths(saved)
  }, [model, rootPath])

  // Surface file selections to the consumer. Declared before the reveal effect
  // below, which writes it to keep its own selection from echoing back.
  const selectedPaths = useFileTreeSelection(model)
  const keepSelection = selectedPath !== undefined
  const lastSelectedRef = useRef(selectedPath)

  // Follow the file on screen, wherever it was picked — this tree, the preview's
  // file strip, back/forward, a citation in chat — and also on first mount
  // (reopening the pane creates a fresh tree). Open its parent folders, which
  // has Pierre load them, then select it and scroll to it once it exists.
  useEffect(() => {
    if (selectedPath == null || !selectedPath.startsWith(`${rootPath}/`)) return
    const treePath = toTreePath(rootPath, selectedPath, false)
    lastSelectedRef.current = selectedPath
    const abort = new AbortController()
    const reveal = async () => {
      const segments = treePath.split("/")
      for (let depth = 1; depth < segments.length; depth++) {
        const dir = `${segments.slice(0, depth).join("/")}/`
        const exists = await waitForTree(
          model,
          () => model.getItem(dir) != null,
          () => {
            const parent = depth === 1 ? null : `${segments.slice(0, depth - 1).join("/")}/`
            return parent != null && loadStateOf(model, parent) === "error"
          },
          abort.signal
        )
        if (!exists) return
        const item = model.getItem(dir)
        if (item != null && "expand" in item && !item.isExpanded()) item.expand()
      }
      const found = await waitForTree(
        model,
        () => model.getItem(treePath) != null,
        () => {
          const parent = `${segments.slice(0, -1).join("/")}/`
          return segments.length > 1 && loadStateOf(model, parent) === "error"
        },
        abort.signal
      )
      if (!found) return
      for (const path of model.getSelectedPaths()) {
        if (path !== treePath) model.getItem(path)?.deselect()
      }
      const target = model.getItem(treePath)
      if (target != null && !target.isSelected()) target.select()
      model.scrollToPath(treePath, { focus: false, offset: "nearest" })
    }
    void reveal().catch((err) => {
      if (!abort.signal.aborted) console.error("WorkspaceFileTree: failed to reveal", treePath, err)
    })
    return () => abort.abort()
  }, [model, rootPath, selectedPath])

  // Manual refresh: invalidate this root's directory cache, then re-read the
  // root + every open, loaded folder and apply each listing in place (keeps
  // expansion + selection). Not watcher-driven — matches codex's file tree.
  useEffect(() => {
    if (apiRef == null) return
    const refresh = () => {
      void queryClient
        .invalidateQueries({ queryKey: workspaceDirKeys.all(rootPath) })
        .then(() => {
          void refreshDir("")
          for (const dir of model.getExpandedPaths()) {
            if (loadStateOf(model, dir) === "loaded") void refreshDir(dir)
          }
        })
    }
    apiRef.current = { refresh }
    return () => {
      if (apiRef.current?.refresh === refresh) apiRef.current = null
    }
  }, [apiRef, queryClient, rootPath, model, refreshDir])

  // Report only when the tree's selection itself changes. Consumers pass a fresh
  // `onSelectFile` every render; re-running on that would re-report the tree's
  // stale selection right after the file changed elsewhere (strip, back/forward)
  // and bounce the preview between the old and new file until the reveal above
  // caught up — ~50 full re-layouts per switch.
  // Pierre also re-emits the *unchanged* selection while the reveal effect
  // moves it, so compare against the tree's own previous selection too:
  // only a row that differs from what the tree last had is a user pick.
  const onSelectFileRef = useRef(onSelectFile)
  onSelectFileRef.current = onSelectFile
  const lastTreeSelectionRef = useRef<string | null>(null)
  useEffect(() => {
    const treePath = selectedPaths[0]
    if (treePath == null) return
    const previousTreePath = lastTreeSelectionRef.current
    if (keepSelection) lastTreeSelectionRef.current = treePath
    if (treePath === previousTreePath || isDirectoryPath(treePath)) return
    const absolutePath = toAbsolutePath(rootPath, treePath)
    if (lastSelectedRef.current === absolutePath) return
    if (keepSelection) lastSelectedRef.current = absolutePath
    else model.getItem(treePath)?.deselect()
    onSelectFileRef.current(absolutePath)
  }, [selectedPaths, rootPath, model, keepSelection])

  return <ThemedTree model={model} touch={touch} contentInset={contentInset} />
}

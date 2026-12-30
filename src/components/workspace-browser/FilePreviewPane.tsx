import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useFileApp } from '@/lib/file-app'
import { appFileLocation } from '@/lib/mcp-app-queries'
import { subscribeAppFile } from '@/lib/mcp-app-file-events'
import { AppEntry } from '@/components/mcp-apps/AppEntry'
import { FileAppIcon } from '@/components/mcp-apps/FileAppIcon'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { FormattedMessage, useIntl } from 'react-intl'
import { useSelectedTextStore } from '@/stores/selected-text-store'
import { Code, Eye, FileSearch, Loader2 } from 'lucide-react'
import { CodeView, type CodeViewHandle, FileDiff, File as PierreFile } from '@pierre/diffs/react'
import {
  DEFAULT_VIRTUAL_FILE_METRICS,
  VirtualizedFile,
  VirtualizedFileDiff,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type FileDiffOptions,
  type LineAnnotation,
  type PostRenderPhase,
  type Virtualizer,
} from '@pierre/diffs'
import { TouchSafeVirtualizer } from '@/components/diff/TouchSafeVirtualizer'
import { Button } from '@/components/ui/button'
import {
  HOVER_CARD_CLOSE_DELAY_MS,
  HOVER_CARD_OPEN_DELAY_MS,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { MarkdownRenderer, type MarkdownRendererProps } from '@/components/ui/markdown-renderer'
import { resolvePreviewLink, type PreviewLink } from '@/lib/markdown-preview-link'
import { MarkdownToc, scrollToMarkdownHeading } from '@/components/ui/markdown-toc'
import { SelectionToolbar, type SelectionAction } from '@/components/ui/selection-toolbar'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { filePreviewKind, isMarkdownPath, readFileForPreview } from '@/lib/file-preview'
import { ApiError } from '@/lib/api-client'
import AssetPreview from './AssetPreview'
import { basename } from '@/lib/workspace-files'
import { usePanelComposerScope } from '@/stores/composer-scope'
import { useThemeStore } from '@/stores/theme-store'
import {
  createPierreDiffOptions,
  createPierreFileOptions,
  PIERRE_GUTTER_CSS,
  PIERRE_HSCROLL_CSS,
} from '@shared/tool-rendering/diff'
import { useLineComments, type CommentMeta } from '@/components/editor/comments/useLineComments'
import { useAuthedObjectUrl } from '@/hooks/useAuthedObjectUrl'
import { isMacPlatform } from '@/lib/shortcuts/accelerator'
import { cn } from '@/lib/utils'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { useFilePreviewDiffStore } from '@/stores/file-preview-diff-store'
import { ChangeNavigator, DiffBasePill } from './DiffControls'
import { FindBar } from './FindBar'
import { TOOLBAR_ICON_BUTTON, TOOLBAR_PILL } from '@/components/ui/toolbar-styles'
import { useFileBaseDiff } from './useFileBaseDiff'
import {
  FIND_HIGHLIGHT_CSS,
  fileFindRows,
  useTextFind,
  useVirtualFileFind,
  type FindOptions,
  type FindRow,
  type TextFindTarget,
} from './useTextFind'

export interface FilePreviewHeader {
  path: string
  markdown?: {
    mode: PreviewMode
    setMode: (mode: PreviewMode) => void
    content: string
    contentRef: RefObject<HTMLDivElement | null>
  }
}

interface FilePreviewPaneProps {
  selectedPath: string | null
  /** Workspace root. When present, the header shows paths relative to it. */
  rootPath?: string | null
  /** 1-based source line to scroll to and highlight. In rendered markdown, the block it became. */
  gotoLine?: number
  gotoHeading?: string
  onOpenLink?: (link: PreviewLink) => void
  /** Changes whenever a new jump is requested, even to the same location. */
  gotoNonce?: number
  /** Optional control rendered at the far-right of the header (e.g. the desktop
   * tree-toggle / refresh / open-in-editor buttons). */
  rightAccessory?: ReactNode
  /** Optional control rendered at the far-left of the header (e.g. a mobile
   * "back" button). */
  leftAccessory?: ReactNode
  /** Supply the host's navigation bar instead of the inline breadcrumb row. */
  renderHeader?: (header: FilePreviewHeader) => ReactNode
  /**
   * Where the desktop file browser wants this file's controls: a toolbar row
   * spanning the preview and the tree. Given, the controls render there as
   * capsules (only while `active`) instead of in the pane's own header bar.
   * Null while that row is mounting.
   */
  toolbarSlot?: HTMLElement | null
  /** The toolbar's right-hand slot (find, outline), next to the tab's own buttons. */
  toolbarEndSlot?: HTMLElement | null
  /** Mark lines changed against the git comparison base (desktop browser). */
  gitChanges?: boolean
  /** Changing this re-reads the file from disk (manual refresh). */
  reloadNonce?: number
  /**
   * False while this pane is mounted but hidden behind another open file. Only
   * the active pane answers ⌘F and paints find highlights.
   */
  active?: boolean
  /** Whether the pane can be seen. An app's view floats over the page, so it has to be told to hide. */
  onScreen?: boolean
  /**
   * Line comments and "Add to chat" — both feed the active workspace's chat.
   * Off where the file isn't a workspace's (the assistant's files).
   */
  workspaceTools?: boolean
  /**
   * What floats over the pane's edges on a phone: the native bar, the home
   * indicator (CSS lengths). Text scrolls under both and only starts and ends
   * clear of them; everything else (images, PDFs, apps) stays between them.
   */
  contentInset?: { top: string; bottom: string }
  className?: string
}

type PreviewMode = 'preview' | 'source'

/** A cited line lands this far down the preview, with some of what precedes it in view. */
const MARKDOWN_JUMP_ALIGN = 0.25

const LARGE_SOURCE_CHARS = 1024 * 1024
const LARGE_SOURCE_LINES = 10000

/**
 * File content preview — source files via pierre `<File>`, raster images via
 * `<img>`. Shared by the desktop {@link WorkspaceBrowserTab} and the mobile Files
 * screen so both render files identically; only the surrounding chrome differs.
 */
export function FilePreviewPane({
  selectedPath,
  rootPath,
  gotoLine,
  gotoHeading,
  onOpenLink,
  gotoNonce,
  rightAccessory,
  leftAccessory,
  renderHeader,
  toolbarSlot,
  toolbarEndSlot,
  gitChanges = false,
  reloadNonce,
  active = true,
  onScreen = true,
  workspaceTools = true,
  contentInset,
  className,
}: FilePreviewPaneProps) {
  const intl = useIntl()
  const api = useChatApi()
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const secureImageUrl = useAuthedObjectUrl(__APP_TARGET__ === 'web' ? imageUrl : null)
  const displayedImageUrl = __APP_TARGET__ === 'web' ? secureImageUrl : imageUrl
  const [viewMode, setViewMode] = useState<PreviewMode>('source')
  const contentRef = useRef<HTMLDivElement | null>(null)
  const markdownRef = useRef<HTMLDivElement | null>(null)
  // Container for the selection toolbar. Covers both view modes — the actions
  // themselves are what differ.
  const previewRef = useRef<HTMLDivElement | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findOptions, setFindOptions] = useState<FindOptions>({
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  })

  const kind = filePreviewKind(selectedPath ?? '')
  const isText = kind === 'text'
  const isRasterImage = kind === 'image'
  const [binaryPath, setBinaryPath] = useState<string | null>(null)
  const assetKind = binaryPath !== null && binaryPath === selectedPath ? 'unsupported' : kind
  const isMarkdown = useMemo(() => selectedPath != null && isMarkdownPath(selectedPath), [selectedPath])
  const displayPath = useMemo(
    () => (selectedPath != null ? getDisplayPath(rootPath, selectedPath) : null),
    [rootPath, selectedPath],
  )
  const commentPath = displayPath ?? selectedPath ?? ''
  const theme = useThemeStore((s) => s.theme)
  const themeType = theme === 'system' ? 'system' : theme === 'dark' ? 'dark' : 'light'
  const workspaceId = usePanelComposerScope()
  const nodeId = useChatNodeId()

  const fileWorkspace = useProjectStore((s) => {
    if (!selectedPath) return undefined
    const path = normalizePath(selectedPath)
    return projectsOn(s, nodeId)
      .flatMap((p) => p.workspaces)
      .filter((w) => path.startsWith(normalizePath(w.worktreePath).replace(/\/+$/, '') + '/'))
      .sort((a, b) => b.worktreePath.length - a.worktreePath.length)[0]
  })
  const match = useFileApp(selectedPath, nodeId)
  const [original, setOriginal] = useState<string>()
  const showsApp = !!match && original !== selectedPath
  // The app saves into the file, so its contents are read again on every write while they are on screen.
  const [diskNonce, setDiskNonce] = useState(0)
  const originalPath = match && !showsApp ? selectedPath : null
  const fileWorkspaceId = fileWorkspace?.id
  const fileWorkspaceRoot = fileWorkspace?.worktreePath
  useEffect(() => {
    if (!originalPath) return
    const workspace =
      fileWorkspaceId && fileWorkspaceRoot ? { id: fileWorkspaceId, root: fileWorkspaceRoot } : undefined
    const watch = subscribeAppFile(appFileLocation(originalPath, workspace), () => setDiskNonce((n) => n + 1))
    watch.ready.catch((err) => console.warn('FilePreviewPane: failed to watch', originalPath, err))
    return () => void watch.close()
  }, [originalPath, fileWorkspaceId, fileWorkspaceRoot])
  const diffEnabled = useFilePreviewDiffStore((s) => s.enabled)
  const setDiffBase = useFilePreviewDiffStore((s) => s.setBase)
  const { base: diffBase, diff } = useFileBaseDiff({
    rootPath,
    // getDisplayPath hands the absolute path back for a file outside the root.
    relativePath: displayPath != null && displayPath !== selectedPath ? displayPath : null,
    contents: content,
    enabled: gitChanges && diffEnabled && isText,
  })
  const diffChanges = diff.status === 'ready' ? diff.changes : null
  // Rendered markdown has no lines to mark; the comparison is a source-view thing.
  const diffApplies = diff.status !== 'off' && viewMode === 'source' && !showsApp
  const showingDiff = diffApplies && diff.status === 'ready' && diff.changes.length > 0
  const [activeChange, setActiveChange] = useState(-1)
  useEffect(() => setActiveChange(-1), [diff])

  const { entries, renderCard, selectedLines, onGutterUtilityClick } = useLineComments({
    workspaceId,
    path: commentPath,
    mode: showingDiff ? 'diff' : 'file',
  })
  const selectionActions = useMemo<SelectionAction[]>(
    () =>
      !workspaceTools
        ? []
        : [
            {
              key: 'add-to-chat',
              label: <FormattedMessage id="selection.addToChat" defaultMessage="Add to chat" />,
              onSelect: ({ text, range }) => {
                useSelectedTextStore.getState().add({
                  id: crypto.randomUUID(),
                  workspaceId,
                  nodeId,
                  path: commentPath,
                  location: lineRangeFromSelection(range),
                  text,
                  createdAt: Date.now(),
                })
              },
            },
          ],
    [commentPath, workspaceId, nodeId, workspaceTools],
  )
  const lineAnnotations = useMemo<LineAnnotation<CommentMeta>[]>(
    () => (!workspaceTools ? [] : entries.map((entry) => ({ lineNumber: entry.line, metadata: entry.meta }))),
    [entries, workspaceTools],
  )
  const diffLineAnnotations = useMemo<DiffLineAnnotation<CommentMeta>[]>(
    () =>
      !workspaceTools
        ? []
        : entries.map((entry) => ({
            side: entry.side === 'left' ? 'deletions' : 'additions',
            lineNumber: entry.line,
            metadata: entry.meta,
          })),
    [entries, workspaceTools],
  )
  // The source view is virtualized (only the rows on screen are in the DOM),
  // so a resize re-wraps a few dozen rows instead of the whole file: with every
  // row rendered, each frame of the left sidebar sliding re-laid-out ~16k nodes
  // of a 1,800-line diff. Pierre hands its instance to `onPostRender`; jumps go
  // through it, and find repaints after every pass since rows come and go.
  const sourceView = useRef<{ node: HTMLElement; instance: object } | null>(null)
  const virtualizerRef = useRef<Virtualizer | null>(null)
  const [sourceViewMounts, setSourceViewMounts] = useState(0)
  const paintFindRef = useRef<() => void>(() => {})
  const onSourcePostRender = useCallback((node: HTMLElement, instance: object, phase: PostRenderPhase) => {
    if (phase === 'unmount') {
      if (sourceView.current?.instance === instance) sourceView.current = null
      return
    }
    if (sourceView.current?.instance !== instance) {
      sourceView.current = { node, instance }
      setSourceViewMounts((n) => n + 1)
    }
    paintFindRef.current()
  }, [])

  // Phone: long lines stay whole and scroll sideways (see .pierre-hscroll).
  const isMobile = useIsMobileShell()
  const sourceMetrics = useMemo(() => ({ ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight: isMobile ? 20 : 17 }), [isMobile])
  const overflow = isMobile ? 'scroll' : 'wrap'
  const diffOptions = useMemo<FileDiffOptions<CommentMeta, undefined>>(
    () => ({
      ...createPierreDiffOptions(themeType, 'unified', overflow),
      disableFileHeader: true,
      // The whole file, changed lines marked in place — not hunks of context.
      expandUnchanged: true,
      enableGutterUtility: workspaceTools,
      lineHoverHighlight: 'line' as const,
      onGutterUtilityClick,
      onPostRender: onSourcePostRender,
      unsafeCSS: overflow === 'scroll' ? FIND_HIGHLIGHT_CSS + PIERRE_HSCROLL_CSS : FIND_HIGHLIGHT_CSS,
    }),
    [themeType, overflow, onGutterUtilityClick, workspaceTools, onSourcePostRender],
  )
  const fileOptions = useMemo(
    () => ({
      ...createPierreFileOptions(themeType, overflow),
      enableGutterUtility: workspaceTools,
      lineHoverHighlight: 'line' as const,
      onGutterUtilityClick,
      onPostRender: onSourcePostRender,
      // The source view lives in a shadow root, out of reach of the document's
      // `::highlight()` rules.
      unsafeCSS: overflow === 'scroll' ? FIND_HIGHLIGHT_CSS + PIERRE_HSCROLL_CSS : FIND_HIGHLIGHT_CSS,
    }),
    [themeType, overflow, onGutterUtilityClick, workspaceTools, onSourcePostRender],
  )
  const previewFile = useMemo(
    () => ({
      name: displayPath ?? (selectedPath != null ? basename(selectedPath) : ''),
      contents: content ?? '',
    }),
    [content, displayPath, selectedPath],
  )
  const showMarkdownToggle = isMarkdown && content != null && isText

  // Only source previews need the text endpoint.
  useEffect(() => {
    setBinaryPath(null)
    setError(null)
    if (!selectedPath || !isText) {
      setContent(null)
      return
    }
    let cancelled = false
    setContent(null)
    readFileForPreview(selectedPath, api)
      .then((c) => {
        if (cancelled) return
        setContent(c)
      })
      .catch((err) => {
        if (cancelled) return
        if (err instanceof ApiError && err.status === 415) {
          setBinaryPath(selectedPath)
          return
        }
        console.error('FilePreviewPane: failed to read', selectedPath, err)
        setError(err instanceof Error ? err.message : 'Failed to read file')
      })
    return () => {
      cancelled = true
    }
    // reloadNonce re-reads the file when the refresh button is clicked.
  }, [selectedPath, isText, reloadNonce, diskNonce, api])

  // Load image URL.
  useEffect(() => {
    if (!isRasterImage || selectedPath == null) {
      setImageUrl(null)
      return
    }
    let cancelled = false
    setImageUrl(null)
    api
      .getFileUrl(selectedPath)
      .then((url) => {
        if (!cancelled) setImageUrl(url)
      })
      .catch((err) => {
        if (cancelled) return
        console.error('FilePreviewPane: failed to resolve image', err)
        setError('Unable to load image')
      })
    return () => {
      cancelled = true
    }
  }, [isRasterImage, selectedPath, reloadNonce, diskNonce, api])

  useEffect(() => {
    setViewMode(selectedPath != null && isText && isMarkdown ? 'preview' : 'source')
  }, [selectedPath, isText, isMarkdown])

  // Line jumps work in both views, so they keep the one the user is in. Only
  // the rendered document has headings to jump to.
  useEffect(() => {
    if (isMarkdown && gotoHeading) setViewMode('preview')
  }, [gotoHeading, gotoNonce, isMarkdown])

  // A new object for each request, also for the same place again.
  const jump = useMemo(
    () => ({ heading: gotoHeading, line: gotoLine, nonce: gotoNonce }),
    [gotoHeading, gotoLine, gotoNonce],
  )
  const revealInMarkdown = useCallback<NonNullable<MarkdownRendererProps['onContentReady']>>(
    (locateLine) => {
      const container = markdownRef.current
      const viewport = container?.parentElement
      if (!container || !viewport) return
      if (jump.heading) {
        if (!scrollToMarkdownHeading(container, viewport, jump.heading)) toast.error('Section not found')
        return
      }
      const target = jump.line != null ? locateLine(jump.line) : null
      if (!target) return
      const { element, ratio } = target
      const rect = element.getBoundingClientRect()
      const top = rect.top - viewport.getBoundingClientRect().top + viewport.scrollTop + rect.height * ratio
      viewport.scrollTo({ top: Math.max(0, top - viewport.clientHeight * MARKDOWN_JUMP_ALIGN), behavior: 'instant' })
      flashJumpTarget(element)
    },
    [jump],
  )

  // A slow stat on a remote node must not override a later navigation.
  const linkRequest = useRef(0)
  useEffect(() => {
    return () => {
      linkRequest.current += 1
    }
  }, [active, selectedPath, api])

  const openLocalLink = (href: string) => {
    if (!selectedPath || !rootPath || !onOpenLink) return false
    const link = resolvePreviewLink(href, selectedPath, rootPath)
    if (!link) return false
    const request = ++linkRequest.current
    if (link.path === selectedPath) {
      onOpenLink(link)
      return true
    }
    void api
      .stat(link.path)
      .then((stat) => {
        if (request !== linkRequest.current) return
        if (stat.isFile) onOpenLink(link)
        else toast.error('Link does not point to a file')
      })
      .catch(() => {
        if (request === linkRequest.current) toast.error('Unable to open linked file')
      })
    return true
  }

  const showingMarkdownPreview = isMarkdown && viewMode === 'preview'
  const largeSource = useMemo(() => {
    if (!content) return false
    if (content.length >= LARGE_SOURCE_CHARS) return true
    let offset = -1
    for (let line = 0; line < LARGE_SOURCE_LINES; line++) {
      offset = content.indexOf('\n', offset + 1)
      if (offset < 0) return false
    }
    return true
  }, [content])
  const virtual = largeSource && !showingDiff && !showingMarkdownPreview
  const viewer = useRef<CodeViewHandle<CommentMeta, undefined>>(null)
  const insetTop = contentInset?.top
  const insetBottom = contentInset?.bottom
  const scrollsUnderBars = contentInset != null && content != null && !showsApp
  const scrollInset = scrollsUnderBars
    ? { paddingTop: insetTop, paddingBottom: insetBottom, scrollPaddingTop: insetTop }
    : undefined
  // CodeView places its rows itself and doesn't see padding on its scroller, so
  // it gets the same space as a header and footer, which it measures.
  const renderInsetTop = useCallback(() => <div style={{ height: insetTop }} />, [insetTop])
  const renderInsetBottom = useCallback(() => <div style={{ height: insetBottom }} />, [insetBottom])
  const scrollToRow = useCallback((row: Pick<FindRow, 'line' | 'deletion'>) => {
    if (viewer.current != null) {
      viewer.current.scrollTo({
        type: 'line',
        id: 'source',
        lineNumber: row.line,
        align: 'center',
        behavior: 'instant',
      })
      return
    }
    const view = sourceView.current
    if (view == null) return
    const { node, instance } = view
    if (instance instanceof VirtualizedFile) {
      instance.scrollToLine(row.line, 'center', noop)
    } else if (instance instanceof VirtualizedFileDiff) {
      if (!row.deletion) {
        instance.scrollToLine(row.line, 'center', noop)
        return
      }
      // Pierre's own jump only knows the new file's numbering; a removed row
      // is placed by its old number on the deletions side.
      const virtualizer = virtualizerRef.current
      virtualizer?.scrollSpanIntoView({
        align: 'center',
        onDone: noop,
        resolveSpan: () => {
          const position = instance.getLinePosition(row.line, 'deletions')
          if (position == null) return undefined
          return {
            top: virtualizer.getOffsetInScrollContainer(node) + position.top * instance.scale,
            height: position.height * instance.scale,
          }
        },
      })
    }
  }, [])
  // Pierre requires a new item version when either content or annotations change.
  const revision = useRef(0)
  const virtualItems = useMemo(
    () => [
      {
        type: 'file' as const,
        id: 'source',
        file: previewFile,
        annotations: lineAnnotations,
        version: ++revision.current,
      },
    ],
    [previewFile, lineAnnotations],
  )
  const getFindTarget = useCallback((): TextFindTarget | null => {
    if (showingMarkdownPreview) {
      const root = markdownRef.current
      if (root == null) return null
      // Diagram labels and copy/zoom buttons aren't part of the document text.
      return { root, accept: (text) => text.parentElement?.closest('svg, button') == null }
    }
    const root = contentRef.current?.querySelector('diffs-container')?.shadowRoot
    if (root == null) return null
    // Only the code column — not the line-number gutter.
    return { root, accept: (text) => text.parentElement?.closest('[data-content]') != null }
  }, [showingMarkdownPreview])
  // Rendered markdown is all in the DOM, so it's searched there; the source
  // views render only what's on screen, so they're searched in the text.
  const findContentKey = useMemo(
    () => ({ content, viewMode, reloadNonce, showingDiff }),
    [content, viewMode, reloadNonce, showingDiff],
  )
  const domFind = useTextFind({
    getTarget: getFindTarget,
    enabled: active && findOpen && showingMarkdownPreview,
    query: findQuery,
    options: findOptions,
    contentKey: findContentKey,
  })
  const diffFileDiff = showingDiff && diff.status === 'ready' ? diff.fileDiff : null
  const findRows = useMemo(() => {
    if (!active || !findOpen || content == null || showingMarkdownPreview) return null
    return diffFileDiff != null ? diffFindRows(diffFileDiff) : fileFindRows(content)
  }, [active, findOpen, content, showingMarkdownPreview, diffFileDiff])
  const sourceFind = useVirtualFileFind(findRows, findQuery, findOptions, getFindTarget, scrollToRow)
  paintFindRef.current = sourceFind.paint
  const find = showingMarkdownPreview ? domFind : sourceFind
  const { next: findNext, previous: findPrevious } = find
  const virtualOptions = useMemo(
    () => ({
      ...fileOptions,
      overflow: 'scroll' as const,
      stickyHeaders: false,
      itemMetrics: { lineHeight: isMobile ? 20 : 17 },
      unsafeCSS: FIND_HIGHLIGHT_CSS + PIERRE_GUTTER_CSS,
      tokenizeMaxLength: LARGE_SOURCE_LINES,
      onPostRender: () => paintFindRef.current(),
    }),
    [fileOptions, isMobile],
  )
  const openFind = useCallback(() => {
    const selection = window.getSelection()
    const selected = selection?.toString() ?? ''
    const anchor = selection?.anchorNode ?? null
    // Seed with a short single-line selection made inside this preview.
    if (
      selected.trim().length > 0 &&
      selected.length <= 200 &&
      !selected.includes('\n') &&
      anchor != null &&
      previewRef.current?.contains(anchor)
    ) {
      setFindQuery(selected)
    }
    setFindOpen(true)
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    previewRef.current?.focus({ preventScroll: true })
  }, [])

  // ⌘F / Ctrl+F while focus is anywhere in this file browser — the preview
  // itself or the tree beside it (`data-find-scope`). ⌘G / ⇧⌘G step matches.
  useEffect(() => {
    if (!active || selectedPath == null || !isText || showsApp) return
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!mod || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 'f' && key !== 'g') return
      const pane = previewRef.current
      if (pane == null || !(e.target instanceof Node)) return
      const scope = pane.closest('[data-find-scope]') ?? pane
      if (!scope.contains(e.target)) return
      if (key === 'f') {
        if (e.shiftKey) return
        e.preventDefault()
        openFind()
      } else if (findOpen) {
        e.preventDefault()
        if (e.shiftKey) findPrevious()
        else findNext()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [active, selectedPath, isText, showsApp, findOpen, findNext, findPrevious, openFind])

  useEffect(() => {
    if (gotoLine == null || !isText || content == null || viewMode !== 'source') return
    const container = contentRef.current
    if (container == null) return

    scrollToRow({ line: gotoLine, deletion: false })

    // The rows are rendered by Pierre inside a shadow root, after highlighting —
    // which for a large file can take a while. Watch for the row instead of
    // guessing how many frames that takes; give up quietly after a few seconds.
    const findRow = (): HTMLElement | null => {
      const host = container.querySelector('diffs-container')
      const root: ParentNode = host?.shadowRoot ?? container
      // In the comparison, a removed row can carry the same (old) number.
      return root.querySelector<HTMLElement>(`[data-line="${gotoLine}"]:not([data-line-type="change-deletion"])`)
    }
    const observer = new MutationObserver(() => {
      if (!reveal()) watchShadowRoot()
    })
    const watched = new WeakSet<Node>()
    const watch = (node: Node) => {
      if (watched.has(node)) return
      watched.add(node)
      observer.observe(node, { childList: true, subtree: true })
    }
    const watchShadowRoot = () => {
      const shadow = container.querySelector('diffs-container')?.shadowRoot
      if (shadow) watch(shadow)
    }
    const stop = () => {
      observer.disconnect()
      window.clearTimeout(giveUp)
    }
    const reveal = (): boolean => {
      const row = findRow()
      if (row == null) return false
      stop()
      flashJumpTarget(row)
      return true
    }
    const giveUp = window.setTimeout(stop, 5000)
    if (!reveal()) {
      watch(container)
      watchShadowRoot()
    }
    return stop
    // sourceViewMounts: the jump waits for Pierre's instance, which arrives after its first render.
  }, [content, gotoLine, gotoNonce, isText, viewMode, showingDiff, virtual, scrollToRow, sourceViewMounts])

  const goToChange = (index: number) => {
    const change = diffChanges?.[index]
    if (change == null) return
    setActiveChange(index)
    // Unified view lists a block's removed rows first, so that's where it starts.
    if (change.deletionLine != null) scrollToRow({ line: change.deletionLine, deletion: true })
    else if (change.additionLine != null) scrollToRow({ line: change.additionLine, deletion: false })
  }

  const showToc = showMarkdownToggle && viewMode === 'preview' && content != null
  const markdownControls = showMarkdownToggle ? (
    <>
      {showToc && <MarkdownToc contentRef={markdownRef} content={content} />}
      <MarkdownViewToggle value={viewMode} onChange={setViewMode} />
    </>
  ) : null

  // The desktop browser's toolbar row, portaled there while this pane is the
  // one on screen. Left: the file's directory breadcrumb and view / diff controls.
  const onToolbar = active && selectedPath != null
  const toolbarControls =
    toolbarSlot != null && onToolbar
      ? createPortal(
          <>
            {displayPath != null && (
              <div className={cn(TOOLBAR_PILL, 'min-w-0 shrink px-3')}>
                <PathBreadcrumb path={displayPath} title={selectedPath} />
              </div>
            )}
            {diffApplies && diffChanges != null && diffChanges.length > 0 && (
              <ChangeNavigator count={diffChanges.length} activeIndex={activeChange} onNavigate={goToChange} />
            )}
            {diffApplies && diffBase.base != null && rootPath != null && (
              <DiffBasePill
                rootPath={rootPath}
                base={diffBase.base}
                onBaseChange={(base) => setDiffBase(rootPath, base)}
              />
            )}
            {showMarkdownToggle && <MarkdownViewToggle value={viewMode} onChange={setViewMode} capsule />}
          </>,
          toolbarSlot,
        )
      : null
  const appToggleLabel = !match
    ? ''
    : showsApp
      ? intl.formatMessage({ id: 'filePreview.app.showOriginal', defaultMessage: 'Show original file' })
      : intl.formatMessage({ id: 'filePreview.app.open', defaultMessage: 'Open in {app}' }, { app: match.title })
  const appToggle = match && (
    <button
      type="button"
      onClick={() => setOriginal(showsApp ? (selectedPath ?? undefined) : undefined)}
      aria-label={appToggleLabel}
      title={appToggleLabel}
      className={TOOLBAR_ICON_BUTTON}
    >
      {showsApp ? <Code className="h-3.5 w-3.5" /> : <AppIcon src={match.icon} className="h-3.5 w-3.5" />}
    </button>
  )
  // Right: tools that act on the file — find, outline, the app that opens it.
  const toolbarEndControls =
    toolbarEndSlot != null && onToolbar
      ? createPortal(
          <>
            {appToggle}
            {isText && content != null && !showsApp && (
              <button
                type="button"
                onClick={openFind}
                aria-label={intl.formatMessage({ id: 'filePreview.find', defaultMessage: 'Find in file' })}
                title={intl.formatMessage({ id: 'filePreview.find', defaultMessage: 'Find in file' })}
                className={TOOLBAR_ICON_BUTTON}
              >
                <FileSearch className="h-3.5 w-3.5" />
              </button>
            )}
            {showToc && (
              <MarkdownToc contentRef={markdownRef} content={content} buttonClassName={TOOLBAR_ICON_BUTTON} />
            )}
          </>,
          toolbarEndSlot,
        )
      : null

  if (selectedPath == null) {
    return (
      <div className={`flex flex-col ${className ?? ''}`}>
        {(leftAccessory != null || rightAccessory != null) && (
          <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/50 px-2">
            {leftAccessory}
            {rightAccessory != null && (
              <div className="ml-auto flex shrink-0 items-center gap-0.5">{rightAccessory}</div>
            )}
          </div>
        )}
        <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          <FormattedMessage id="preview.selectFile" defaultMessage="Select a file to preview" />
        </div>
      </div>
    )
  }

  return (
    <div
      className={`flex flex-col ${className ?? ''}`}
      style={contentInset && !scrollsUnderBars ? { paddingTop: insetTop, paddingBottom: insetBottom } : undefined}
    >
      {toolbarControls}
      {toolbarEndControls}
      {renderHeader
        ? renderHeader({
            path: displayPath ?? selectedPath,
            markdown: showMarkdownToggle
              ? { mode: viewMode, setMode: setViewMode, content, contentRef: markdownRef }
              : undefined,
          })
        : toolbarSlot === undefined && (
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/50 pl-3 pr-2 text-xs text-muted-foreground phone:h-12 phone:pl-1">
              {leftAccessory}
              <FileAppIcon name={selectedPath} className="h-3.5 w-3.5 shrink-0" />
              {displayPath != null && <PathBreadcrumb path={displayPath} title={selectedPath} />}
              {(showMarkdownToggle || appToggle || rightAccessory != null) && (
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {appToggle}
                  {markdownControls}
                  {rightAccessory}
                </div>
              )}
            </div>
          )}
      {showsApp && (
        <AppEntry
          key={selectedPath}
          location="file"
          selection={match}
          filePath={selectedPath}
          root={fileWorkspace?.worktreePath}
          workspaceId={fileWorkspace?.id}
          isActive={onScreen}
        />
      )}
      <div hidden={showsApp} ref={previewRef} tabIndex={-1} className="relative min-h-0 flex-1 outline-none">
        <SelectionToolbar containerRef={previewRef} actions={selectionActions} />
        {findOpen && isText && content != null && (
          <FindBar
            ref={findInputRef}
            query={findQuery}
            onQueryChange={setFindQuery}
            options={findOptions}
            onOptionsChange={setFindOptions}
            find={find}
            onClose={closeFind}
            style={scrollsUnderBars ? { top: `calc(${insetTop} + 0.5rem)` } : undefined}
          />
        )}
        {assetKind !== 'text' && assetKind !== 'image' ? (
          <AssetPreview
            key={JSON.stringify([selectedPath, nodeId, reloadNonce])}
            path={selectedPath}
            kind={assetKind}
            active={active}
          />
        ) : error != null ? (
          <div className="flex h-full items-center justify-center px-4 text-xs text-destructive">{error}</div>
        ) : isRasterImage ? (
          displayedImageUrl != null ? (
            <div className="flex h-full items-center justify-center overflow-auto bg-muted/20 p-4">
              <img
                src={displayedImageUrl}
                alt={basename(selectedPath)}
                className="max-h-full max-w-full object-contain"
              />
            </div>
          ) : (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />{' '}
              <FormattedMessage id="image.loading" defaultMessage="Loading image…" />
            </div>
          )
        ) : content == null ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />{' '}
            <FormattedMessage id="common.loading" defaultMessage="Loading…" />
          </div>
        ) : showingMarkdownPreview ? (
          <div className="h-full w-full overflow-auto code-scrollbar" style={scrollInset}>
            <div
              ref={markdownRef}
              className={cn('min-w-0 px-4 pb-5 sm:px-6 sm:pb-6', renderHeader ? 'pt-2' : 'pt-5 sm:pt-6')}
            >
              <MarkdownRenderer
                content={content}
                className={renderHeader ? '[&>:first-child]:mt-0' : undefined}
                onLocalLink={onOpenLink ? openLocalLink : undefined}
                onContentReady={gotoHeading || gotoLine != null ? revealInMarkdown : undefined}
              />
            </div>
          </div>
        ) : virtual ? (
          <CodeView
            ref={viewer}
            containerRef={contentRef}
            items={virtualItems}
            options={virtualOptions}
            selectedLines={selectedLines ? { id: 'source', range: selectedLines } : null}
            renderAnnotation={(...args) => renderCard(args[0].metadata)}
            renderCodeViewHeader={scrollsUnderBars ? renderInsetTop : undefined}
            renderCodeViewFooter={scrollsUnderBars ? renderInsetBottom : undefined}
            className="pierre-diff-file-view pierre-file-preview-view code-scrollbar h-full w-full overflow-auto"
          />
        ) : (
          <div ref={contentRef} className="h-full w-full">
            {/* Each <FileDiff> / <File> inside finds the virtualizer through
                context and renders only its on-screen rows (as Codex does). */}
            <TouchSafeVirtualizer
              instanceRef={virtualizerRef}
              className={cn('h-full w-full overflow-auto code-scrollbar', isMobile && 'pierre-hscroll')}
              style={scrollInset}
              contentClassName={isMobile ? 'w-max min-w-full' : undefined}
            >
              {showingDiff && diff.status === 'ready' ? (
                <FileDiff<CommentMeta>
                  fileDiff={diff.fileDiff}
                  metrics={sourceMetrics}
                  options={diffOptions}
                  lineAnnotations={diffLineAnnotations}
                  selectedLines={workspaceTools ? selectedLines : null}
                  renderAnnotation={(annotation) => renderCard(annotation.metadata)}
                  className="pierre-diff-file-view pierre-file-preview-view"
                />
              ) : (
                <PierreFile<CommentMeta>
                  file={previewFile}
                  metrics={sourceMetrics}
                  options={fileOptions}
                  lineAnnotations={lineAnnotations}
                  selectedLines={workspaceTools ? selectedLines : null}
                  renderAnnotation={(annotation) => renderCard(annotation.metadata)}
                  className="pierre-diff-file-view pierre-file-preview-view"
                />
              )}
            </TouchSafeVirtualizer>
          </div>
        )}
      </div>
    </div>
  )
}

function noop() {}

/** A one-off flash that cleans up after itself (no inline style left behind). */
function flashJumpTarget(element: HTMLElement) {
  element.animate(
    [{ backgroundColor: 'var(--code-line, rgba(120,150,255,0.15))' }, { backgroundColor: 'transparent' }],
    { duration: 1400, easing: 'ease-out' },
  )
}

/**
 * The rows the unified diff shows, in order: the whole new file (it's rendered
 * with every unchanged line expanded), each change's removed rows just before
 * its added ones, numbered in the old file.
 */
function diffFindRows(fileDiff: FileDiffMetadata): FindRow[] {
  const rows: FindRow[] = []
  const strip = (text: string) => text.replace(/\r?\n$/, '')
  const pushAdditions = (from: number, to: number) => {
    for (let i = from; i < to; i++)
      rows.push({ text: strip(fileDiff.additionLines[i] ?? ''), line: i + 1, deletion: false })
  }
  let next = 0
  for (const hunk of fileDiff.hunks) {
    for (const block of hunk.hunkContent) {
      if (block.additionLineIndex > next) pushAdditions(next, block.additionLineIndex)
      if (block.type === 'change') {
        for (let i = 0; i < block.deletions; i++) {
          const index = block.deletionLineIndex + i
          rows.push({ text: strip(fileDiff.deletionLines[index] ?? ''), line: index + 1, deletion: true })
        }
        pushAdditions(block.additionLineIndex, block.additionLineIndex + block.additions)
        next = block.additionLineIndex + block.additions
      } else {
        pushAdditions(block.additionLineIndex, block.additionLineIndex + block.lines)
        next = block.additionLineIndex + block.lines
      }
    }
  }
  pushAdditions(next, fileDiff.additionLines.length)
  return rows
}

function getDisplayPath(rootPath: string | null | undefined, selectedPath: string): string {
  if (!rootPath) return selectedPath
  const normalizedRoot = normalizePath(rootPath).replace(/\/+$/, '')
  const normalizedSelected = normalizePath(selectedPath)
  return normalizedSelected.startsWith(`${normalizedRoot}/`)
    ? normalizedSelected.slice(normalizedRoot.length + 1)
    : selectedPath
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

function MarkdownViewToggle({
  value,
  onChange,
  capsule = false,
}: {
  value: PreviewMode
  onChange: (value: PreviewMode) => void
  /** Sit in the desktop toolbar's capsule row. */
  capsule?: boolean
}) {
  const intl = useIntl()
  return (
    <div
      className={cn(
        'flex items-center overflow-hidden [&>button]:h-full',
        capsule ? TOOLBAR_PILL : 'h-7 rounded-md border border-border/50 bg-muted/20 phone:h-9 phone:rounded-lg',
      )}
    >
      <Button
        type="button"
        variant={value === 'preview' ? 'secondary' : 'ghost'}
        size="sm"
        aria-label={intl.formatMessage({ id: 'preview.showMarkdown', defaultMessage: 'Show markdown preview' })}
        title={intl.formatMessage({ id: 'coordinator.notesPreview', defaultMessage: 'Preview' })}
        className="h-7 gap-1 rounded-none px-2 text-[11px]"
        onClick={() => onChange('preview')}
      >
        <Eye className="h-3.5 w-3.5" />
        <span>
          <FormattedMessage id="coordinator.notesPreview" defaultMessage="Preview" />
        </span>
      </Button>
      <div className="h-4 w-px bg-border/70" />
      <Button
        type="button"
        variant={value === 'source' ? 'secondary' : 'ghost'}
        size="sm"
        aria-label={intl.formatMessage({ id: 'preview.showSource', defaultMessage: 'Show markdown source' })}
        title={intl.formatMessage({ id: 'preview.source', defaultMessage: 'Source' })}
        className="h-7 gap-1 rounded-none px-2 text-[11px]"
        onClick={() => onChange('source')}
      >
        <Code className="h-3.5 w-3.5" />
        <span>
          <FormattedMessage id="preview.source" defaultMessage="Source" />
        </span>
      </Button>
    </div>
  )
}

/**
 * `… / name.tsx`, as in Codex: the folders fold into an ellipsis so the file
 * name always has the room. Hovering or clicking the ellipsis shows the full
 * path, selectable for copying.
 */
function PathBreadcrumb({ path, title }: { path: string; title: string }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const parts = path.split('/').filter(Boolean)
  const name = parts.at(-1)
  if (name == null || parts.length === 1)
    return (
      <span className="min-w-0 truncate font-medium text-foreground" title={title}>
        {name ?? path}
      </span>
    )
  const folders = parts.slice(0, -1)
  return (
    <div className="flex min-w-0 items-center gap-1">
      <HoverCard
        open={open}
        onOpenChange={setOpen}
        openDelay={HOVER_CARD_OPEN_DELAY_MS}
        closeDelay={HOVER_CARD_CLOSE_DELAY_MS}
      >
        <HoverCardTrigger asChild>
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={intl.formatMessage({ id: 'filePreview.showFullPath', defaultMessage: 'Show full path' })}
            className="-mx-1 shrink-0 rounded-md px-1 text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground"
          >
            …
          </button>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="w-auto max-w-md px-3 py-2">
          <div className="select-text break-all font-mono text-xs">
            {folders.map((folder, index) => (
              <span key={`${folder}-${index}`} className="text-muted-foreground">
                {folder}/
              </span>
            ))}
            <span className="text-foreground">{name}</span>
          </div>
        </HoverCardContent>
      </HoverCard>
      <span className="shrink-0 text-muted-foreground/70">/</span>
      <span className="min-w-0 truncate font-medium text-foreground" title={title}>
        {name}
      </span>
    </div>
  )
}

/**
 * Best-effort line range for a selection, as `12` or `12-18`.
 *
 * Pierre tags each rendered row with `data-line`, so a selection in the source
 * view can say where it came from. The rendered markdown view has no lines at
 * all, and a selection can also start or end in the gutter — hence best-effort:
 * this only ever decorates the chip's label, so `undefined` degrades to the
 * bare filename rather than mislabelling anything.
 */
function lineRangeFromSelection(range: Range): string | undefined {
  const lineOf = (node: Node | null): number | undefined => {
    const element =
      node == null ? null : node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
    const raw = element?.closest<HTMLElement>('[data-line]')?.dataset.line
    if (raw == null) return undefined
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : undefined
  }

  const start = lineOf(range.startContainer)
  const end = lineOf(range.endContainer)
  if (start == null) return end == null ? undefined : String(end)
  if (end == null || end === start) return String(start)
  return `${Math.min(start, end)}-${Math.max(start, end)}`
}

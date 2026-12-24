import { useContext, useMemo, useRef, useState } from "react"
import { ArrowLeft, Ellipsis, FolderTree, RefreshCw } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { WorkspaceApiProvider } from "@/components/app-shell/WorkspaceApiProvider"
import { usePageBack } from "@/hooks/useAndroidBackButton"
import { cn } from "@/lib/utils"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { useFileTreeSearchStore } from "@/stores/file-tree-search-store"
import { FilePreviewPane, type FilePreviewHeader } from "@/components/workspace-browser/FilePreviewPane"
import { MIN_HEADINGS, scrollToMarkdownHeading, useMarkdownHeadings } from "@/components/ui/markdown-toc"
import {
  WorkspaceFileTree,
  type WorkspaceFileTreeHandle,
} from "@/components/workspace-browser/WorkspaceFileTree"
import { useNativeShellOverlay } from "@/hooks/useNativeShellOverlay"
import { fileNavigation, MobileHeader, useFloatingHeaderOffset, useMobileContentBottom } from "./MobileHeader"
import { NativeFeaturesContext } from "./useMobileTabs"

interface MobileFilesScreenProps {
  onBack: () => void
}

/**
 * Read-only workspace file browser on mobile — the phone form of the desktop
 * {@link WorkspaceBrowserTab}. Reuses the exact same {@link WorkspaceFileTree}
 * and {@link FilePreviewPane}, just as a two-level push (tree → preview) instead
 * of the desktop's side-by-side panes. Editing stays on desktop.
 */
export function MobileFilesScreen(props: MobileFilesScreenProps) {
  const location = useProjectStore(s => (s.activeNodeId ?? "local") + "/" + s.activeWorkspaceId)
  return <WorkspaceApiProvider><WorkspaceFiles key={location} {...props} /></WorkspaceApiProvider>
}

function FilesHeader({ file, searchRoot, onBack, onRefresh }: MobileFilesScreenProps & {
  file?: FilePreviewHeader
  searchRoot?: string
  onRefresh?: () => void
}) {
  const intl = useIntl()
  const query = useFileTreeSearchStore(s => searchRoot ? s.queryByRoot[searchRoot] ?? "" : "")
  const markdown = file?.markdown
  const preview = markdown?.mode === "preview" ? markdown : undefined
  const headings = useMarkdownHeadings(preview?.contentRef, preview?.content)
  const outline = preview && headings.length >= MIN_HEADINGS ? headings : []
  return <MobileHeader
    search={searchRoot ? {
      placeholder: intl.formatMessage({ id: "workspaceBrowser.filterFiles", defaultMessage: "Filter files…" }),
      query,
      onChange: value => useFileTreeSearchStore.getState().setQuery(searchRoot, value),
    } : undefined}
    navigation={file?.path ? fileNavigation(file.path, onBack) : {
      title: intl.formatMessage({ id: "mobile.files.title", defaultMessage: "Files" }),
      onBack,
    }}
    actions={onRefresh ? [{
      id: "files-refresh", label: intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" }),
      icon: <RefreshCw />, symbol: "arrow.clockwise", onClick: onRefresh,
    }] : []}
    menu={markdown && {
      label: "View options", icon: <Ellipsis />, symbol: "ellipsis",
      nodes: [
        { kind: "item", id: "preview", label: "Preview", selected: !!preview },
        { kind: "item", id: "source", label: "Source", selected: !preview },
        ...outline.map(heading => ({
          kind: "item" as const, id: "heading:" + heading.id, label: "  ".repeat(heading.depth) + heading.text,
        })),
      ],
      onSelect: id => {
        if (id === "preview" || id === "source") markdown.setMode(id)
        else if (id.startsWith("heading:")) {
          const container = markdown.contentRef.current
          if (container) scrollToMarkdownHeading(container, container.parentElement, id.slice("heading:".length), "smooth")
        }
      },
    }}
  />
}

function WorkspaceFiles({ onBack }: MobileFilesScreenProps) {
  const intl = useIntl()
  const projects = useProjectStore((s) => projectsOn(s, s.activeNodeId))
  const activeWorkspaceId = useProjectStore((s) => s.activeWorkspaceId)

  const rootPath = useMemo(() => {
    if (activeWorkspaceId == null) return null
    for (const project of projects) {
      const workspace = project.workspaces.find((w) => w.id === activeWorkspaceId)
      if (workspace) return workspace.worktreePath ?? null
    }
    return null
  }, [projects, activeWorkspaceId])

  const [selected, setSelected] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const headerOffset = useFloatingHeaderOffset()
  const nativeSearch = useContext(NativeFeaturesContext).navigationSearch && !!headerOffset
  const paddingTop = headerOffset ?? "env(safe-area-inset-top)"
  const previewTree = usePageBack(selected != null, () => setSelected(null))
  const showTree = selected == null || previewTree
  const treeApiRef = useRef<WorkspaceFileTreeHandle | null>(null)
  // The iOS tab bar floats over this page (it is portaled above the shell),
  // so the tree's viewport stops above it — the last row must be able to
  // scroll clear of the bar, which swallows touches.
  const contentBottom = useMobileContentBottom()
  // A pushed Files page already hides the iOS tabs. An overlay slot would
  // make its native navigation buttons inert.
  useNativeShellOverlay(selected != null && !headerOffset)

  // Keep the virtualized tree laid out behind the preview so Back (including
  // the iOS swipe preview) reveals the same rows at the same scroll offset.
  return <div className="relative h-full">
    {selected != null && (
      <div
        hidden={previewTree}
        className="absolute inset-0 flex flex-col bg-background"
        style={{ paddingTop: headerOffset ? `calc(${headerOffset} + 8px)` : paddingTop, paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <FilePreviewPane
          selectedPath={selected}
          rootPath={rootPath}
          reloadNonce={reload}
          renderHeader={headerOffset ? file => !previewTree &&
            <FilesHeader file={file} onBack={() => setSelected(null)} onRefresh={() => setReload(n => n + 1)} />
          : undefined}
          className="min-h-0 flex-1"
          leftAccessory={
            <button
              type="button"
              aria-label="Back"
              onClick={() => setSelected(null)}
              className="-ml-1 flex items-center rounded-md px-1.5 py-1 text-muted-foreground hover:bg-row-hover hover:text-foreground"
            >
              <ArrowLeft className="size-4" />
            </button>
          }
        />
      </div>
    )}
    <div
      inert={!showTree}
      className={cn("flex h-full flex-col bg-background", !showTree && "invisible")}
      style={{ paddingTop }}
    >
      {headerOffset ? showTree && <FilesHeader
        onBack={onBack}
        searchRoot={nativeSearch && rootPath ? rootPath : undefined}
        onRefresh={rootPath ? () => treeApiRef.current?.refresh() : undefined}
      /> :
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border/50 px-2">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 rounded-md px-2 py-1.5 text-base text-muted-foreground hover:bg-row-hover hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          <FormattedMessage id="common.back" defaultMessage="Back" />
        </button>
        <span className="ml-1 text-base font-semibold text-foreground/90">
          <FormattedMessage id="mobile.files.title" defaultMessage="Files" />
        </span>
        {rootPath != null && (
          <button
            type="button"
            onClick={() => treeApiRef.current?.refresh()}
            className="ml-auto flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent-hover"
            aria-label={intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" })}
          >
            <RefreshCw className="size-4" />
          </button>
        )}
      </div>}

      {rootPath == null ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
          <FolderTree className="size-6 text-muted-foreground/60" />
          <p className="text-base font-medium text-foreground/85">
            <FormattedMessage id="mobile.files.noWorkspaceTitle" defaultMessage="No workspace selected" />
          </p>
          <p className="text-[13px] text-muted-foreground/70">
            <FormattedMessage
              id="mobile.files.noWorkspaceDesc"
              defaultMessage="Pick a workspace from the context bar, then reopen Files."
            />
          </p>
        </div>
      ) : (
        <WorkspaceFileTree
          key={rootPath}
          rootPath={rootPath}
          onSelectFile={setSelected}
          apiRef={treeApiRef}
          navigationSearch={nativeSearch}
          bottomInset={contentBottom}
          className={headerOffset ? "min-h-0 flex-1 pt-2.5" : "min-h-0 flex-1"}
        />
      )}
    </div>
  </div>
}

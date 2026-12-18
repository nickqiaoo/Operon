import { useMemo, useRef, useState } from "react"
import { ArrowLeft, FolderTree, RefreshCw } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { WorkspaceApiProvider } from "@/components/app-shell/WorkspaceApiProvider"
import { usePageBack } from "@/hooks/useAndroidBackButton"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { FilePreviewPane } from "@/components/workspace-browser/FilePreviewPane"
import {
  WorkspaceFileTree,
  type WorkspaceFileTreeHandle,
} from "@/components/workspace-browser/WorkspaceFileTree"
import { useNativeShellOverlay } from "@/hooks/useNativeShellOverlay"
import { useMobileContentBottom } from "./MobileHeader"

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
  const previewTree = usePageBack(selected != null, () => setSelected(null))
  const treeApiRef = useRef<WorkspaceFileTreeHandle | null>(null)
  // The iOS tab bar floats over this page (it is portaled above the shell),
  // so the tree's viewport stops above it — the last row must be able to
  // scroll clear of the bar, which swallows touches.
  const contentBottom = useMobileContentBottom()
  // A file being read is a detail page, like an open conversation: the tab bar
  // steps aside (the preview's code / markdown / image views each scroll on
  // their own, so padding them clear of a floating bar would mean threading an
  // inset into all three).
  useNativeShellOverlay(selected != null)

  // A file is open → full-screen preview with a back affordance in the header.
  return <>
    {selected != null && (
      <div
        hidden={previewTree}
        className="flex h-full flex-col bg-background"
        style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <FilePreviewPane
          selectedPath={selected}
          rootPath={rootPath}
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
    {(selected == null || previewTree) && <div
      className="flex h-full flex-col bg-background"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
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
      </div>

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
          selectedPath={null}
          onSelectFile={setSelected}
          apiRef={treeApiRef}
          bottomInset={contentBottom}
          className="min-h-0 flex-1"
        />
      )}
    </div>}
  </>
}

import { useContext, useMemo, useRef, useState } from 'react'
import { Ellipsis, FolderTree, RefreshCw } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { WorkspaceApiProvider } from '@/components/app-shell/WorkspaceApiProvider'
import { usePageBack } from '@/hooks/useAndroidBackButton'
import { cn } from '@/lib/utils'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useFileTreeSearchStore } from '@/stores/file-tree-search-store'
import { FilePreviewPane, type FilePreviewHeader } from '@/components/workspace-browser/FilePreviewPane'
import { MIN_HEADINGS, scrollToMarkdownHeading, useMarkdownHeadings } from '@/components/ui/markdown-toc'
import { WorkspaceFileTree, type WorkspaceFileTreeHandle } from '@/components/workspace-browser/WorkspaceFileTree'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import {
  fileNavigation,
  MobileBackButton,
  MobileHeader,
  MobilePageHeader,
  useFloatingHeaderOffset,
} from './MobileHeader'
import { NativeFeaturesContext } from './useMobileTabs'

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
  const location = useProjectStore((s) => (s.activeNodeId ?? 'local') + '/' + s.activeWorkspaceId)
  return (
    <WorkspaceApiProvider>
      <WorkspaceFiles key={location} {...props} />
    </WorkspaceApiProvider>
  )
}

function FilesHeader({
  file,
  searchRoot,
  onBack,
  onRefresh,
}: MobileFilesScreenProps & {
  file?: FilePreviewHeader
  searchRoot?: string
  onRefresh?: () => void
}) {
  const intl = useIntl()
  const query = useFileTreeSearchStore((s) => (searchRoot ? (s.queryByRoot[searchRoot] ?? '') : ''))
  const markdown = file?.markdown
  const preview = markdown?.mode === 'preview' ? markdown : undefined
  const headings = useMarkdownHeadings(preview?.contentRef, preview?.content)
  const outline = preview && headings.length >= MIN_HEADINGS ? headings : []
  return (
    <MobileHeader
      search={
        searchRoot
          ? {
              placeholder: intl.formatMessage({ id: 'workspaceBrowser.filterFiles', defaultMessage: 'Filter files…' }),
              query,
              onChange: (value) => useFileTreeSearchStore.getState().setQuery(searchRoot, value),
            }
          : undefined
      }
      navigation={
        file?.path
          ? fileNavigation(file.path, onBack)
          : {
              title: intl.formatMessage({ id: 'mobile.files.title', defaultMessage: 'Files' }),
              onBack,
            }
      }
      actions={
        onRefresh
          ? [
              {
                id: 'files-refresh',
                label: intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' }),
                icon: <RefreshCw />,
                symbol: 'arrow.clockwise',
                onClick: onRefresh,
              },
            ]
          : []
      }
      menu={
        markdown && {
          label: 'View options',
          icon: <Ellipsis />,
          symbol: 'ellipsis',
          nodes: [
            { kind: 'item', id: 'preview', label: 'Preview', selected: !!preview },
            { kind: 'item', id: 'source', label: 'Source', selected: !preview },
            ...outline.map((heading) => ({
              kind: 'item' as const,
              id: 'heading:' + heading.id,
              label: '  '.repeat(heading.depth) + heading.text,
            })),
          ],
          onSelect: (id) => {
            if (id === 'preview' || id === 'source') markdown.setMode(id)
            else if (id.startsWith('heading:')) {
              const container = markdown.contentRef.current
              if (container)
                scrollToMarkdownHeading(container, container.parentElement, id.slice('heading:'.length), 'smooth')
            }
          },
        }
      }
    />
  )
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
  const paddingTop = headerOffset ?? 'env(safe-area-inset-top)'
  const previewTree = usePageBack(selected != null, () => setSelected(null))
  const showTree = selected == null || previewTree
  const treeApiRef = useRef<WorkspaceFileTreeHandle | null>(null)
  // Rows scroll under the floating bar. A shell without its own filter field
  // has ours in between, so there the list starts below that instead.
  const treeUnderHeader = nativeSearch && rootPath != null
  // A pushed Files page already hides the iOS tabs. An overlay slot would
  // make its native navigation buttons inert.
  useNativeShellOverlay(selected != null && !headerOffset)

  // Keep the virtualized tree laid out behind the preview so Back (including
  // the iOS swipe preview) reveals the same rows at the same scroll offset.
  return (
    <div className="relative h-full">
      {selected != null && (
        <div
          hidden={previewTree}
          className="absolute inset-0 flex flex-col bg-background"
          style={{ paddingTop: headerOffset ? undefined : paddingTop }}
        >
          <FilePreviewPane
            selectedPath={selected}
            rootPath={rootPath}
            reloadNonce={reload}
            renderHeader={
              headerOffset
                ? (file) =>
                    !previewTree && (
                      <FilesHeader
                        file={file}
                        onBack={() => setSelected(null)}
                        onRefresh={() => setReload((n) => n + 1)}
                      />
                    )
                : undefined
            }
            contentInset={{
              top: headerOffset ? `calc(${headerOffset} + 8px)` : '0px',
              bottom: 'env(safe-area-inset-bottom)',
            }}
            className="min-h-0 flex-1"
            leftAccessory={<MobileBackButton onClick={() => setSelected(null)} />}
          />
        </div>
      )}
      <div
        inert={!showTree}
        className={cn('flex h-full flex-col bg-background', !showTree && 'invisible')}
        style={{ paddingTop: treeUnderHeader ? undefined : paddingTop }}
      >
        {headerOffset ? (
          showTree && (
            <FilesHeader
              onBack={onBack}
              searchRoot={nativeSearch && rootPath ? rootPath : undefined}
              onRefresh={rootPath ? () => treeApiRef.current?.refresh() : undefined}
            />
          )
        ) : (
          <MobilePageHeader
            title={<FormattedMessage id="mobile.files.title" defaultMessage="Files" />}
            onBack={onBack}
            actions={
              rootPath == null
                ? []
                : [
                    {
                      id: 'files-refresh',
                      label: intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' }),
                      symbol: 'arrow.clockwise',
                      icon: <RefreshCw />,
                      onClick: () => treeApiRef.current?.refresh(),
                    },
                  ]
            }
          />
        )}

        {rootPath == null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
            <FolderTree className="size-6 text-muted-foreground/70" />
            <p className="text-base font-medium text-foreground/85">
              <FormattedMessage id="mobile.files.noWorkspaceTitle" defaultMessage="No workspace selected" />
            </p>
            <p className="text-[13px] text-muted-foreground">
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
            contentInset={{
              top: treeUnderHeader ? `calc(${headerOffset} + 10px)` : '0px',
              bottom: 'env(safe-area-inset-bottom)',
            }}
            className={cn('min-h-0 flex-1', headerOffset && !treeUnderHeader && 'pt-2.5')}
          />
        )}
      </div>
    </div>
  )
}

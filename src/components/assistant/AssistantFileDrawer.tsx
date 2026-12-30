import { AlertCircle, FolderOpen, X } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { FilePreviewPane } from '@/components/workspace-browser/FilePreviewPane'
import { useChatNodeId } from '@/lib/chat-api-context'
import { isMacPlatform } from '@/lib/shortcuts/accelerator'
import { DrawerShell, useDrawer } from './Drawer'

interface ResolvedFile {
  /** Absolute. */
  path: string
  /** The folder the header shows the path from. */
  root: string | null
}

/** A file of the assistant's, opened from a reference in its reply or the Files tab. */
export interface OpenAssistantFile {
  /** As opened: absolute from the Files tab, as its reply wrote it from a reference. */
  path: string
  /** Already known (the Files tab): nothing to ask the server. */
  resolved?: ResolvedFile
  /** 1-based line to scroll to. */
  line?: number
  /** Changes on every open, so opening the same line again still jumps to it. */
  nonce: number
}

let lastNonce = 0

/** A file to open; `resolved` when its absolute path is already known. */
export function assistantFile(path: string, extra: { resolved?: ResolvedFile; line?: number } = {}): OpenAssistantFile {
  return { path, ...extra, nonce: ++lastNonce }
}

interface AssistantFileDrawerProps {
  file: OpenAssistantFile | null
  onClose: () => void
}

/** A file the assistant wrote, read beside the thread: rendered markdown, source, or the image. */
export function AssistantFileDrawer({ file, onClose }: AssistantFileDrawerProps) {
  const { shown, active, hidden } = useDrawer(file, onClose)
  if (!shown) return null
  return (
    <DrawerShell active={active} hidden={hidden} className="w-[720px]">
      <AssistantFileView key={shown.nonce} file={shown} onClose={onClose} />
    </DrawerShell>
  )
}

const ICON_BUTTON =
  'flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary-hover hover:text-foreground'

/** The preview itself, shared with the phone's page (which brings its own back bar, so no close button). */
export function AssistantFileView({ file, onClose }: { file: OpenAssistantFile; onClose?: () => void }) {
  const intl = useIntl()
  const ready = file.resolved
  const nodeId = useChatNodeId()
  const reveal =
    ready && !nodeId && __APP_TARGET__ !== 'web' && window.electronAPI?.openInIde
      ? () => void window.electronAPI?.openInIde({ app: 'finder', targetPath: ready.path })
      : null
  const closeButton = onClose && (
    <button
      type="button"
      onClick={onClose}
      title={intl.formatMessage({ id: 'assistant.close', defaultMessage: 'Close' })}
      className={ICON_BUTTON}
    >
      <X className="h-4 w-4" />
    </button>
  )

  if (!ready) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {closeButton && (
          <div className="flex h-10 shrink-0 items-center justify-end border-b border-border/50 px-2">
            {closeButton}
          </div>
        )}
        <div className="flex flex-1 items-center justify-center gap-2 px-6 text-center text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <FormattedMessage
            id="assistant.files.notFound"
            defaultMessage="File not found: {path}"
            values={{ path: file.path }}
          />
        </div>
      </div>
    )
  }

  return (
    <FilePreviewPane
      className="min-h-0 flex-1"
      selectedPath={ready.path}
      rootPath={ready.root}
      gotoLine={file.line}
      gotoNonce={file.line != null ? file.nonce : undefined}
      workspaceTools={false}
      rightAccessory={
        reveal || closeButton ? (
          <>
            {reveal && (
              <button
                type="button"
                onClick={reveal}
                title={
                  isMacPlatform()
                    ? intl.formatMessage({ id: 'assistant.files.reveal', defaultMessage: 'Show in Finder' })
                    : intl.formatMessage({ id: 'common.showInFolder', defaultMessage: 'Show in folder' })
                }
                className={ICON_BUTTON}
              >
                <FolderOpen className="h-4 w-4" />
              </button>
            )}
            {closeButton}
          </>
        ) : null
      }
    />
  )
}

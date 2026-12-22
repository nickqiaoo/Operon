import { FilePreviewPane } from "@/components/workspace-browser/FilePreviewPane"
import { isMarkdownPath } from "@/lib/file-preview"
import type { PreviewLink } from "@/lib/markdown-preview-link"
import { basename } from "@/lib/workspace-files"
import { MobileSheet } from "./MobileSheet"

export interface MobileFilePreview extends PreviewLink {
  /** New on every tap, so tapping the same citation again jumps back to its line. */
  nonce: number
}

/**
 * A file a chat message cites, previewed in a sheet that rises over the chat.
 * Line jumps force source mode, and this sheet has no toggle back to rendered Markdown.
 */
export function MobileFilePreviewSheet({
  preview,
  rootPath,
  onOpenLink,
  onClose,
}: {
  preview: MobileFilePreview | null
  rootPath: string | null
  onOpenLink?: (link: PreviewLink) => void
  onClose: () => void
}) {
  return (
    <MobileSheet
      open={preview != null}
      onClose={onClose}
      title={preview ? basename(preview.path) : undefined}
      sheetClassName="flex h-[85dvh] max-h-[85dvh] flex-col"
      bodyClassName="flex min-h-0 max-h-none flex-1 flex-col overflow-hidden px-0 pb-0"
    >
      {preview && (
        <FilePreviewPane
          selectedPath={preview.path}
          rootPath={rootPath}
          onOpenLink={onOpenLink}
          gotoHeading={preview.heading}
          gotoLine={isMarkdownPath(preview.path) ? undefined : preview.line}
          gotoNonce={preview.nonce}
          // null (not undefined) drops the pane's own header bar and toolbar.
          toolbarSlot={null}
          toolbarEndSlot={null}
          workspaceTools={false}
          className="min-h-0 flex-1 [&_.code-scrollbar]:pb-[var(--sheet-bottom,0px)]"
        />
      )}
    </MobileSheet>
  )
}

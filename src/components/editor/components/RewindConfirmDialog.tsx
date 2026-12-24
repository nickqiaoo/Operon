import { defineMessages, FormattedMessage } from 'react-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { RewindSkippedFile } from '@/lib/api'
import type { RewindMode } from '../hooks/useRewindController'

export function RewindConfirmDialog({
  open,
  mode,
  onOpenChange,
  onCancel,
  onConfirm,
}: {
  open: boolean
  mode: RewindMode
  onOpenChange: (open: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === 'undo' ? (
              <FormattedMessage id="editor.rewind.undoTitle" defaultMessage="Undo this turn?" />
            ) : (
              <FormattedMessage id="editor.rewind.rewindTitle" defaultMessage="Rewind to here?" />
            )}
          </DialogTitle>
          <DialogDescription>
            {mode === 'undo' ? (
              <FormattedMessage id="editor.rewind.undoDesc" defaultMessage="What this turn changed is taken back out of its files." />
            ) : (
              <FormattedMessage id="editor.rewind.rewindDesc" defaultMessage="What this chat changed from this message onward is taken back out of its files." />
            )}
            <br /><br />
            <FormattedMessage id="editor.rewind.messagesKept" defaultMessage="Only files are rewound. The conversation stays as it is." />
            <br /><br />
            <FormattedMessage id="editor.rewind.scope" defaultMessage="Edits by you or other chats are kept, even in the same file. Where they can't be told apart, you'll be asked first." />
            <br /><br />
            <FormattedMessage id="editor.rewind.desc2" defaultMessage='You can undo this operation using the "Undo" button that will appear at the checkpoint.' />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button size="sm" variant="ghost" className="h-8" onClick={onCancel}><FormattedMessage id="common.cancel" defaultMessage="Cancel" /></Button>
          <Button size="sm" variant="destructive" className="h-8" onClick={onConfirm}>
            {mode === 'undo' ? (
              <FormattedMessage id="editor.rewind.undo" defaultMessage="Undo" />
            ) : (
              <FormattedMessage id="editor.rewind.confirm" defaultMessage="Rewind" />
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const REASON_MESSAGES = defineMessages({
  'modified-by-others': {
    id: 'editor.rewind.conflict.modified',
    defaultMessage: 'the same lines were edited by someone else',
  },
  'concurrent-turn': {
    id: 'editor.rewind.conflict.concurrent',
    defaultMessage: 'another chat was running a command when it changed',
  },
  background: {
    id: 'editor.rewind.conflict.background',
    defaultMessage: 'it changed while a background process of this chat was running',
  },
  'unbounded-turn': {
    id: 'editor.rewind.conflict.unbounded',
    defaultMessage: "that turn never finished recording, so its changes can't be told apart",
  },
})

/**
 * Second pass: the rewind already reverted everything it could safely claim,
 * and these files were left as they are. Reverting them can discard changes this
 * chat didn't make, so it takes an explicit confirmation.
 */
export function RewindConflictDialog({
  files,
  onOpenChange,
  onDismiss,
  onConfirm,
}: {
  files: RewindSkippedFile[] | null
  onOpenChange: (open: boolean) => void
  onDismiss: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={files !== null && files.length > 0} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage id="editor.rewind.conflict.title" defaultMessage="Some files were left untouched" />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="editor.rewind.conflict.desc"
              defaultMessage="The rewind finished, but {count, plural, one {# file} other {# files}} may hold changes this chat did not make and were kept as they are. Reverting them could discard those changes."
              values={{ count: files?.length ?? 0 }}
            />
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-56 overflow-y-auto rounded-md border border-border/40 text-sm">
          {files?.map((file) => (
            <li key={file.path} className="border-b border-border/40 px-3 py-2 last:border-b-0">
              <div className="font-mono text-xs break-all">{file.path}</div>
              <div className="text-muted-foreground text-xs">
                <FormattedMessage {...REASON_MESSAGES[file.reason]} />
              </div>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button size="sm" variant="ghost" className="h-8" onClick={onDismiss}>
            <FormattedMessage id="editor.rewind.conflict.keep" defaultMessage="Keep them" />
          </Button>
          <Button size="sm" variant="destructive" className="h-8" onClick={onConfirm}>
            <FormattedMessage id="editor.rewind.conflict.revert" defaultMessage="Revert anyway" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

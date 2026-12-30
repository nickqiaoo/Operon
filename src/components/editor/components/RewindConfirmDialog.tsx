import { useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { AlertTriangle, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Loading, LoadFailed } from '@/components/ui/load-state'
import type { RewindPreviewFile, RewindSelection, RewindSkippedFile } from '@/lib/api'
import { ApiError } from '@/lib/api-client'
import { useRewindPreview } from '@/lib/chat-queries'
import type { RewindTarget } from '../hooks/useRewindController'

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

/** Files the chat likely changed are checked; the rest wait for the user. */
const checkedAtFirst = (file: RewindPreviewFile): boolean => !file.doubt && !file.conflict

function FileRow({
  file,
  checked,
  disabled,
  onCheckedChange,
}: {
  file: RewindPreviewFile
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const slash = file.path.lastIndexOf('/')
  return (
    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-row-hover phone:py-3">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={file.path}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2 text-sm" title={file.path}>
          <span className="max-w-full shrink-0 truncate text-foreground">{file.path.slice(slash + 1)}</span>
          {slash > 0 ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{file.path.slice(0, slash)}</span>
          ) : null}
        </span>
        {file.conflict ? (
          <span className="mt-0.5 flex items-start gap-1.5 text-xs text-status-warn">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
            <FormattedMessage
              id="editor.rewind.pick.conflict"
              defaultMessage="The same lines were edited again since. Taking this back discards those edits."
            />
          </span>
        ) : file.doubt && !file.likelyOther ? (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            <FormattedMessage {...REASON_MESSAGES[file.doubt]} />
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-xs leading-5 tabular-nums">
        <span className="text-diff-add">+{file.additions}</span>{' '}
        <span className="text-diff-remove">-{file.deletions}</span>
      </span>
    </label>
  )
}

export function RewindConfirmDialog({
  chatId,
  target,
  onCancel,
  onConfirm,
}: {
  chatId: number | undefined
  target: RewindTarget | null
  onCancel: () => void
  onConfirm: (selection: RewindSelection) => Promise<void>
}) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <DialogContent>
        {target ? (
          <RewindPicker
            key={target.messageId}
            chatId={chatId}
            target={target}
            onCancel={onCancel}
            onConfirm={onConfirm}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** Lists what would be taken back, for the user to pick from. */
function RewindPicker({
  chatId,
  target: { messageId, mode, cwd },
  onCancel,
  onConfirm,
}: {
  chatId: number | undefined
  target: RewindTarget
  onCancel: () => void
  onConfirm: (selection: RewindSelection) => Promise<void>
}) {
  const intl = useIntl()
  const preview = useRewindPreview(chatId, cwd, messageId)
  // Files the user set the other way from how they started.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const [working, setWorking] = useState(false)

  // That server can't list them: it takes back what it is sure of, then asks.
  const unlisted = preview.error instanceof ApiError && preview.error.status === 404
  const files = preview.data?.files ?? []
  const isChecked = (file: RewindPreviewFile): boolean => checkedAtFirst(file) !== flipped.has(file.path)
  const check = (changed: readonly RewindPreviewFile[], checked: boolean) =>
    setFlipped((previous) => {
      const next = new Set(previous)
      for (const file of changed) {
        if (checkedAtFirst(file) === checked) next.delete(file.path)
        else next.add(file.path)
      }
      return next
    })
  const picked = files.filter(isChecked)
  const own = files.filter((file) => !file.doubt)
  const doubtful = files.filter((file) => file.doubt)
  const total = (key: 'additions' | 'deletions') => picked.reduce((sum, file) => sum + file[key], 0)

  const confirm = async () => {
    setWorking(true)
    await onConfirm(
      unlisted
        ? {}
        : {
            files: picked.map((file) => file.path),
            overwrite: picked.filter((file) => file.conflict).map((file) => file.path),
          },
    )
  }
  const rows = (list: readonly RewindPreviewFile[]) =>
    list.map((file) => (
      <FileRow
        key={file.path}
        file={file}
        checked={isChecked(file)}
        disabled={working}
        onCheckedChange={(checked) => check([file], checked)}
      />
    ))

  return (
    <>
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
            <FormattedMessage
              id="editor.rewind.undoDesc"
              defaultMessage="What this turn changed is taken back out of its files."
            />
          ) : (
            <FormattedMessage
              id="editor.rewind.rewindDesc"
              defaultMessage="What this chat changed from this message onward is taken back out of its files."
            />
          )}
          <span className="block">
            <FormattedMessage
              id="editor.rewind.keeps"
              defaultMessage="The conversation stays, and you can undo this afterwards."
            />
          </span>
        </DialogDescription>
      </DialogHeader>
      {unlisted ? null : preview.isPending ? (
        <Loading />
      ) : preview.isError ? (
        <LoadFailed retry={() => void preview.refetch()} />
      ) : files.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          <FormattedMessage id="editor.rewind.pick.empty" defaultMessage="Nothing left to take back." />
        </p>
      ) : (
        // Grid children don't shrink below their content by themselves.
        <div className="min-w-0 overflow-hidden rounded-lg border border-border/50 dark:border-border/35">
          <label className="flex cursor-pointer items-center gap-3 border-b border-border/40 px-3 py-2 text-xs text-muted-foreground phone:py-3">
            <Checkbox
              checked={picked.length === files.length ? true : picked.length > 0 ? 'mixed' : false}
              disabled={working}
              onCheckedChange={(checked) => check(files, checked)}
              aria-label={intl.formatMessage({ id: 'editor.rewind.pick.all', defaultMessage: 'Select all files' })}
            />
            <span className="flex-1">
              <FormattedMessage
                id="editor.rewind.pick.count"
                defaultMessage="{picked} of {total, plural, one {# file} other {# files}} selected"
                values={{ picked: picked.length, total: files.length }}
              />
            </span>
            <span className="tabular-nums">
              <span className="text-diff-add">+{total('additions')}</span>{' '}
              <span className="text-diff-remove">-{total('deletions')}</span>
            </span>
          </label>
          <div className="max-h-[min(20rem,45dvh)] overflow-y-auto">
            {rows(own)}
            {doubtful.length > 0 ? (
              <div
                role="group"
                aria-labelledby={`rewind-doubtful-${messageId}`}
                className={own.length > 0 ? 'border-t border-border/40' : undefined}
              >
                <div id={`rewind-doubtful-${messageId}`} className="heading-section px-3 pt-3 pb-1">
                  <FormattedMessage id="editor.rewind.pick.others" defaultMessage="May be from another chat" />
                </div>
                {rows(doubtful)}
              </div>
            ) : null}
          </div>
        </div>
      )}
      <DialogFooter>
        <Button size="sm" variant="ghost" className="h-8" onClick={onCancel}>
          <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
        </Button>
        <Button
          size="sm"
          variant="destructive"
          className="h-8 gap-1.5"
          disabled={working || (!unlisted && picked.length === 0)}
          onClick={() => void confirm()}
        >
          {working ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {unlisted || picked.length === 0 ? (
            mode === 'undo' ? (
              <FormattedMessage id="editor.rewind.undo" defaultMessage="Undo" />
            ) : (
              <FormattedMessage id="editor.rewind.confirm" defaultMessage="Rewind" />
            )
          ) : mode === 'undo' ? (
            <FormattedMessage
              id="editor.rewind.undoFiles"
              defaultMessage="Undo {count, plural, one {# file} other {# files}}"
              values={{ count: picked.length }}
            />
          ) : (
            <FormattedMessage
              id="editor.rewind.confirmFiles"
              defaultMessage="Rewind {count, plural, one {# file} other {# files}}"
              values={{ count: picked.length }}
            />
          )}
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * Second pass: the rewind is done but left these files as they are, because
 * someone edited them after the user picked them, or because the server can't
 * list files first ({@link RewindPicker}'s `unlisted`). Reverting them can
 * discard changes this chat didn't make, so it takes an explicit confirmation.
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

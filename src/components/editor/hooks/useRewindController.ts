import { useCallback, useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { RewindSelection, RewindSkippedFile, RewindWrite } from '@/lib/api'
import { useChatApi } from '@/lib/chat-api-context'
import { useProjectStore } from '@/stores/project-store'
import { trackEvent } from '@/lib/analytics'

type RewindedCheckpoint = {
  messageId: string
  backupSnapshotId: string
  /** Absolute paths the rewind changed, so undo puts back only those. */
  filesChanged: string[]
  /** What it wrote to them, in order. */
  written?: RewindWrite[]
}

/**
 * Where the rewind was offered. Both rewind to the checkpoint taken before the
 * turn's user message; they differ only in how that reads. `undo` comes from the
 * newest turn's diff card, where it reverts just that turn. `rewind` comes from
 * a user message and also reverts every turn after it.
 */
export type RewindMode = 'undo' | 'rewind'

/**
 * Files the rewind refused to touch, held until the user decides: edited by
 * someone else since the dialog listed them, or, from a server that can't list
 * them first, ones that may not be this chat's. Confirming takes them back too.
 */
type PendingConflicts = {
  messageId: string
  cwd: string
  files: RewindSkippedFile[]
}

export type RewindTarget = {
  messageId: string
  mode: RewindMode
  cwd: string
}

export function useRewindController({ dbChatId, coordinator }: { coordinator?: { cwd?: string }; dbChatId?: number }) {
  const api = useChatApi()
  const intl = useIntl()
  const [rewindTarget, setRewindTarget] = useState<RewindTarget | null>(null)
  const [rewindedCheckpoint, setRewindedCheckpoint] = useState<RewindedCheckpoint | null>(null)
  const [pendingConflicts, setPendingConflicts] = useState<PendingConflicts | null>(null)

  const handleRewindToCheckpoint = useCallback(
    (userMessageId: string, mode: RewindMode) => {
      const cwd = coordinator ? coordinator.cwd : (useProjectStore.getState().getActiveWorkspace()?.worktreePath ?? '.')
      if (cwd) setRewindTarget({ messageId: userMessageId, mode, cwd })
    },
    [coordinator],
  )

  const reportFailure = useCallback(() => {
    toast.error(intl.formatMessage({ id: 'editor.rewind.failed', defaultMessage: 'Could not take the changes back' }))
  }, [intl])

  /** Runs one rewind pass and records what it changed; returns the files it skipped. */
  const runRewind = useCallback(
    async (messageId: string, cwd: string, selection: RewindSelection): Promise<RewindSkippedFile[]> => {
      if (dbChatId === undefined) return []

      const result = await api.aiRewindToCheckpoint(dbChatId, messageId, cwd, selection)

      if (!result.success) {
        console.error('[Rewind] Failed:', result.message)
        reportFailure()
        return []
      }

      // The counterpart to `changes_committed`: the user threw the agent's work
      // away. Without both sides, a high turn count reads as engagement whether
      // the turns were useful or not.
      trackEvent('changes_rewound', {
        forced: selection.force === true,
        files_changed: result.filesChanged?.length ?? 0,
      })

      if (result.backupSnapshotId && result.filesChanged?.length) {
        setRewindedCheckpoint((previous) => ({
          messageId,
          written: result.written && [
            ...(previous?.messageId === messageId ? (previous.written ?? []) : []),
            ...result.written,
          ],
          // A forced second pass takes its own backup, but undo has to reach the
          // state from before the first pass — so keep the original.
          backupSnapshotId: previous?.messageId === messageId ? previous.backupSnapshotId : result.backupSnapshotId!,
          filesChanged: [
            ...(previous?.messageId === messageId ? previous.filesChanged : []),
            ...(result.filesChanged ?? []),
          ],
        }))
      }
      return result.skipped ?? []
    },
    [api, dbChatId, reportFailure],
  )

  const confirmRewind = useCallback(
    async (selection: RewindSelection) => {
      if (!rewindTarget) return
      const { messageId, cwd } = rewindTarget

      await runRewind(messageId, cwd, selection)
        .then((skipped) => {
          if (skipped.length > 0) setPendingConflicts({ messageId, cwd, files: skipped })
        })
        .catch((err: unknown) => {
          console.error('[Rewind] Error:', err)
          reportFailure()
        })
        .finally(() => setRewindTarget(null))
    },
    [reportFailure, rewindTarget, runRewind],
  )

  const cancelRewind = useCallback(() => setRewindTarget(null), [])

  /** Revert the skipped files too, overwriting what others left where it can't be kept. */
  const confirmConflicts = useCallback(async () => {
    if (!pendingConflicts) return
    const files = pendingConflicts.files.map((file) => file.path)
    await runRewind(pendingConflicts.messageId, pendingConflicts.cwd, { force: true, files, overwrite: files })
      .catch((err: unknown) => {
        console.error('[Rewind] Forced rewind error:', err)
        reportFailure()
      })
      .finally(() => setPendingConflicts(null))
  }, [pendingConflicts, reportFailure, runRewind])

  const dismissConflicts = useCallback(() => setPendingConflicts(null), [])

  const handleUndoRewind = useCallback(async () => {
    if (!rewindedCheckpoint || dbChatId === undefined) return

    const cwd = coordinator ? coordinator.cwd : useProjectStore.getState().getActiveWorkspace()?.worktreePath
    if (!cwd) return

    const result = await api
      .aiUndoRewind({
        chatId: dbChatId,
        cwd,
        written: rewindedCheckpoint.written,
        backupSnapshotId: rewindedCheckpoint.backupSnapshotId,
        files: rewindedCheckpoint.filesChanged,
      })
      .catch((err: unknown) => {
        console.error('[Rewind] Undo error:', err)
        return null
      })
    if (!result) return
    if (!result.success) {
      console.error('[Rewind] Undo failed:', result.message)
      return
    }
    setRewindedCheckpoint(null)
    if (result.skipped?.length) {
      toast.warning(
        intl.formatMessage(
          {
            id: 'editor.rewind.undoSkipped',
            defaultMessage:
              '{count, plural, one {# file was} other {# files were}} edited after the rewind and left as is: {files}',
          },
          { count: result.skipped.length, files: result.skipped.join(', ') },
        ),
      )
    }
  }, [api, coordinator, dbChatId, intl, rewindedCheckpoint])

  return {
    rewindTarget,
    rewindedCheckpoint,
    pendingConflicts,
    handleRewindToCheckpoint,
    confirmRewind,
    cancelRewind,
    confirmConflicts,
    dismissConflicts,
    handleUndoRewind,
  }
}

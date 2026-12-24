import { useCallback, useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { RewindSkippedFile, RewindWrite } from '@/lib/api'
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
 * Files the rewind refused to touch, held until the user decides.
 *
 * A rewind takes back only what this chat changed. Files where that can't be told
 * apart from someone else's changes come back here instead of being overwritten.
 * Confirming re-runs the same rewind with `force`.
 */
/**
 * Where the rewind was offered. Both rewind to the checkpoint taken before the
 * turn's user message; they differ only in how that reads. `undo` comes from the
 * newest turn's diff card, where it reverts just that turn. `rewind` comes from
 * a user message and also reverts every turn after it.
 */
export type RewindMode = 'undo' | 'rewind'

type PendingConflicts = {
  messageId: string
  files: RewindSkippedFile[]
}

export function useRewindController({
  dbChatId,
  coordinator,
}: {
  coordinator?: { cwd?: string }
  dbChatId?: number
}) {
  const api = useChatApi()
  const intl = useIntl()
  const [rewindDialogOpen, setRewindDialogOpen] = useState(false)
  const [rewindTargetMessageId, setRewindTargetMessageId] = useState<string | null>(null)
  const [rewindMode, setRewindMode] = useState<RewindMode>('rewind')
  const [rewindedCheckpoint, setRewindedCheckpoint] = useState<RewindedCheckpoint | null>(null)
  const [pendingConflicts, setPendingConflicts] = useState<PendingConflicts | null>(null)

  const handleRewindToCheckpoint = useCallback((userMessageId: string, mode: RewindMode) => {
    setRewindTargetMessageId(userMessageId)
    setRewindMode(mode)
    setRewindDialogOpen(true)
  }, [])

  /** Runs one rewind pass and records what it changed; returns the files it skipped. */
  const runRewind = useCallback(
    async (messageId: string, force: boolean): Promise<RewindSkippedFile[]> => {
      if (dbChatId === undefined) return []

      const cwd = coordinator ? coordinator.cwd : useProjectStore.getState().getActiveWorkspace()?.worktreePath ?? '.'
      if (!cwd) return []
      const result = await api.aiRewindToCheckpoint(dbChatId, messageId, cwd, force)

      if (!result.success) {
        console.error('[Rewind] Failed:', result.message)
        return []
      }

      // The counterpart to `changes_committed`: the user threw the agent's work
      // away. Without both sides, a high turn count reads as engagement whether
      // the turns were useful or not.
      trackEvent('changes_rewound', {
        forced: force,
        files_changed: result.filesChanged?.length ?? 0,
      })

      if (result.backupSnapshotId) {
        setRewindedCheckpoint((previous) => ({
          messageId,
          written: result.written && [
            ...(previous?.messageId === messageId ? previous.written ?? [] : []),
            ...result.written,
          ],
          // A forced second pass takes its own backup, but undo has to reach the
          // state from before the first pass — so keep the original.
          backupSnapshotId: previous?.messageId === messageId
            ? previous.backupSnapshotId
            : result.backupSnapshotId!,
          filesChanged: [
            ...(previous?.messageId === messageId ? previous.filesChanged : []),
            ...(result.filesChanged ?? []),
          ],
        }))
      }
      return result.skipped ?? []
    },
    [api, dbChatId, coordinator],
  )

  const confirmRewind = useCallback(async () => {
    if (!rewindTargetMessageId || dbChatId === undefined) return
    const messageId = rewindTargetMessageId

    try {
      const skipped = await runRewind(messageId, false)
      if (skipped.length > 0) setPendingConflicts({ messageId, files: skipped })
    } catch (err) {
      console.error('[Rewind] Error:', err)
    } finally {
      setRewindDialogOpen(false)
      setRewindTargetMessageId(null)
    }
  }, [dbChatId, rewindTargetMessageId, runRewind])

  const cancelRewind = useCallback(() => {
    setRewindDialogOpen(false)
    setRewindTargetMessageId(null)
  }, [])

  /** Revert the skipped files too, overwriting what others left where it can't be kept. */
  const confirmConflicts = useCallback(async () => {
    if (!pendingConflicts) return
    try {
      await runRewind(pendingConflicts.messageId, true)
    } catch (err) {
      console.error('[Rewind] Forced rewind error:', err)
    } finally {
      setPendingConflicts(null)
    }
  }, [pendingConflicts, runRewind])

  const dismissConflicts = useCallback(() => setPendingConflicts(null), [])

  const handleUndoRewind = useCallback(async () => {
    if (!rewindedCheckpoint || dbChatId === undefined) return

    const cwd = coordinator ? coordinator.cwd : useProjectStore.getState().getActiveWorkspace()?.worktreePath
    if (!cwd) return

    try {
      const result = await api.aiUndoRewind({
        chatId: dbChatId,
        cwd,
        written: rewindedCheckpoint.written,
        backupSnapshotId: rewindedCheckpoint.backupSnapshotId,
        files: rewindedCheckpoint.filesChanged,
      })
      if (result.success) {
        setRewindedCheckpoint(null)
        if (result.skipped?.length) {
          toast.warning(intl.formatMessage({
            id: 'editor.rewind.undoSkipped',
            defaultMessage: '{count, plural, one {# file was} other {# files were}} edited after the rewind and left as is: {files}',
          }, { count: result.skipped.length, files: result.skipped.join(', ') }))
        }
      } else {
        console.error('[Rewind] Undo failed:', result.message)
      }
    } catch (err) {
      console.error('[Rewind] Undo error:', err)
    }
  }, [api, coordinator, dbChatId, intl, rewindedCheckpoint])

  return {
    rewindDialogOpen,
    setRewindDialogOpen,
    rewindMode,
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

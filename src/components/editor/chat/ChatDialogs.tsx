import { lazy, memo, Suspense, useCallback, useEffect } from 'react'
import { Title as DialogTitle } from '@radix-ui/react-dialog'
import { FormattedMessage } from 'react-intl'
import { MobileFilePreviewSheet } from '@/components/mobile/MobileFilePreviewSheet'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import { AgentSwitchDialog } from '../components/AgentSwitchDialog'
import { RewindConfirmDialog, RewindConflictDialog } from '../components/RewindConfirmDialog'
import type { useAgentSwitch } from '../hooks/useAgentSwitch'
import type { useRewindController } from '../hooks/useRewindController'
import { useChatSession, useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'

const MobileTurnDiffReview = lazy(() =>
  import('@/components/mobile/MobileTurnDiffReview').then((module) => ({
    default: module.MobileTurnDiffReview,
  })),
)

type Rewind = ReturnType<typeof useRewindController>

/** Taking an agent's changes back: what will go, then what could not without losing later edits. */
export const RewindDialogs = memo(function RewindDialogs({
  chatId,
  target,
  conflicts,
  onConfirm,
  onCancel,
  onConfirmConflicts,
  onDismissConflicts,
}: {
  chatId: number | undefined
  target: Rewind['rewindTarget']
  conflicts: Rewind['pendingConflicts']
  onConfirm: Rewind['confirmRewind']
  onCancel: () => void
  onConfirmConflicts: Rewind['confirmConflicts']
  onDismissConflicts: () => void
}) {
  return (
    <>
      <RewindConfirmDialog chatId={chatId} target={target} onCancel={onCancel} onConfirm={onConfirm} />
      <RewindConflictDialog
        files={conflicts?.files ?? null}
        onOpenChange={(open) => {
          if (!open) onDismissConflicts()
        }}
        onDismiss={onDismissConflicts}
        onConfirm={onConfirmConflicts}
      />
    </>
  )
})

/** Asks before a Project's main chat moves to another agent. */
export const AgentSwitchConfirm = memo(function AgentSwitchConfirm({
  agentSwitch,
  fallbackName,
}: {
  agentSwitch: ReturnType<typeof useAgentSwitch>
  /** What to call the current agent before the provider list is in. */
  fallbackName: string
}) {
  return <AgentSwitchDialog {...agentSwitch.dialog} from={agentSwitch.currentAgent ?? fallbackName} />
})

/** Phone: a file the chat cites and the changes of one turn open in a sheet, since there is no panel beside it. */
export const MobileSheets = memo(function MobileSheets({
  chat: { dbChatId },
  reviewCwd,
}: {
  chat: ChatIdentity
  reviewCwd: string | null
}) {
  const session = useChatSessionStore()
  const preview = useChatSession((state) => state.mobilePreview)
  const turn = useChatSession((state) => state.mobileReviewTurn)
  const closeReview = useCallback(() => session.setState({ mobileReviewTurn: null }), [session])

  // The turn on show belongs to the chat and workspace it was opened from.
  useEffect(() => closeReview(), [dbChatId, reviewCwd, closeReview])

  return (
    <>
      {dbChatId !== undefined && reviewCwd && (
        <MobileSheet open={!!turn} onClose={closeReview} bodyClassName="px-0 pb-0" showClose={false} titleInBody>
          {turn && (
            <Suspense
              fallback={
                <DialogTitle className="p-5 text-base font-semibold">
                  <FormattedMessage id="editor.chat.loadingReview" defaultMessage="Loading review…" />
                </DialogTitle>
              }
            >
              <MobileTurnDiffReview chatId={dbChatId} rootPath={reviewCwd} messageUid={turn} onClose={closeReview} />
            </Suspense>
          )}
        </MobileSheet>
      )}
      <MobileFilePreviewSheet
        preview={preview}
        rootPath={reviewCwd}
        onOpenLink={(link) => session.setState({ mobilePreview: { ...link, nonce: Date.now() } })}
        onClose={() => session.setState({ mobilePreview: null })}
      />
    </>
  )
})

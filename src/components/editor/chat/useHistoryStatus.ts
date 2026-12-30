import { useEffect, useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { useChatReadOnlyReason } from '@/lib/chat-read-only'
import { findWorkspaceOn, useProjectStore } from '@/stores/project-store'
import type { useChatHistory } from '../hooks/useChatHistory'
import type { ChatIdentity } from './useChatIdentity'

/** Off the phone, how long a transcript load runs before its loading state shows. */
const HISTORY_LOADING_DELAY_MS = 300

type ChatHistory = ReturnType<typeof useChatHistory>

export type HistoryStatus = ReturnType<typeof useHistoryStatus>

/**
 * Whether the conversation can be shown yet.
 *
 * Reopening one waits for its transcript (a WAN round trip on web and iPad).
 * Until it lands the panel is one loading state — no transcript, no composer. A
 * composer shown in the meantime looked ready but did nothing useful, and the
 * old thin bar at the top of the window was easy to miss. New chats (no saved
 * id yet) have nothing to load and skip this. The composer and transcript stay
 * hidden for the whole load; only the loading state itself waits
 * HISTORY_LOADING_DELAY_MS on this machine's desktop chats, which load from a
 * local process in a few ms, so it doesn't flicker there. The phone and another
 * machine's chats (through Broker) show it at once: waiting first showed the
 * composer, then swapped it for the loading state.
 */
export function useHistoryStatus(
  { isMobile, nodeId }: ChatIdentity,
  { historyLoaded, loadError }: Pick<ChatHistory, 'historyLoaded' | 'loadError'>,
  /** The saved conversation being read; undefined for a new chat. */
  historyDbChatId: number | undefined,
  isEmpty: boolean,
) {
  const saved = historyDbChatId !== undefined
  const loading = saved && !historyLoaded
  const shownAtOnce = isMobile || nodeId != null
  const waiting = loading && !shownAtOnce
  const [delayed, setDelayed] = useState(false)
  if (delayed && !waiting) setDelayed(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setDelayed(true), HISTORY_LOADING_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [waiting])
  // The first page did not load and there is nothing else to show: say why, in
  // place of an empty conversation (another machine's chat, its machine offline).
  const failed = saved && historyLoaded && loadError != null && isEmpty
  const showLoading = loading && (shownAtOnce || delayed)
  return useMemo(
    () => ({
      saved,
      loaded: historyLoaded,
      loading,
      showLoading,
      failed,
      /** Until this resolves, neither the welcome nor the compact header belongs on screen. */
      ready: historyLoaded && !failed,
    }),
    [saved, historyLoaded, loading, showLoading, failed],
  )
}

/** Why nothing can be sent here any more, to show in place of the composer; null when it can. */
export function useReadOnlyReason(
  { nodeId, dbChatId }: ChatIdentity,
  { loadedWorkspaceId, loadedWorkspaceRemoved }: Pick<ChatHistory, 'loadedWorkspaceId' | 'loadedWorkspaceRemoved'>,
  runsElsewhere: boolean,
): string | null {
  const intl = useIntl()
  const contextReason = useChatReadOnlyReason(dbChatId)
  const status = useProjectStore((s) => {
    if (loadedWorkspaceId == null) return 'none' as const
    const workspace = findWorkspaceOn(s, nodeId, loadedWorkspaceId)
    if (workspace) return workspace.missing ? ('missing' as const) : ('present' as const)
    if (!nodeId && !s.projectsLoaded) return 'unknown' as const
    if (nodeId && !s.remoteProjects[nodeId]) return 'unknown' as const
    return 'absent' as const
  })
  // Track whether this chat's workspace has been seen live in the store so that
  // deleting the worktree while the tab is open flips it to read-only immediately,
  // without false-firing during initial tree sync for a brand-new workspace.
  const [seenId, setSeenId] = useState<number | null>(null)
  if (status === 'present' && loadedWorkspaceId !== seenId) setSeenId(loadedWorkspaceId)
  const removed =
    !runsElsewhere &&
    loadedWorkspaceId != null &&
    (loadedWorkspaceRemoved || status === 'missing' || (status === 'absent' && seenId === loadedWorkspaceId))
  if (contextReason != null) return contextReason
  return removed
    ? intl.formatMessage({
        id: 'editor.chat.workspaceRemovedReadOnly',
        defaultMessage: 'This worktree was removed. Conversation history is read-only.',
      })
    : null
}

import { useMemo } from 'react'
import { chatHistoryKeys } from '@/lib/chat-queries'
import { queryClient } from '@/lib/query-client'
import type { VoiceDraftTarget } from '@/lib/voice'
import { useVoiceEnabled } from '@/lib/voice-queries'
import { draftWorktreeIntent } from '@/stores/draft-chat-store'
import type { VoiceBinding } from '../components/VoiceChat'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import { useChatSession, useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import type { PrepareWorktree } from './useDraftWorktree'

/**
 * What a voice call needs from this chat; undefined where there is no voice. A
 * new chat has no saved id to call into, so the call saves it first
 * (`VoiceDraftTarget`).
 */
export function useVoiceBinding({
  chat,
  runtime,
  setTabChatId,
  prepareWorktree,
  setSlot,
  allowed,
  isDraft,
}: {
  chat: ChatIdentity
  runtime: Pick<ReturnType<typeof useChatRuntime>, 'dbChatIdRef' | 'chatBodyRef'>
  setTabChatId: (tabId: string, id: number) => void
  prepareWorktree: PrepareWorktree
  setSlot: VoiceBinding['setSlot']
  allowed: boolean
  /** A new chat a call may start in. */
  isDraft: boolean
}): VoiceBinding | undefined {
  const session = useChatSessionStore()
  const host = useChatSession((state) => state.voiceHost)
  // Off in Settings → Voice by default. Turning it off mid-call ends the call.
  const enabled = useVoiceEnabled(__APP_TARGET__ !== 'web')
  const { chatId, tab, dbChatId, nodeId, isMobile } = chat
  const { dbChatIdRef, chatBodyRef } = runtime

  const draft = useMemo<VoiceDraftTarget>(
    () => ({
      setBinding: (bindingVoice) => session.setState({ bindingVoice }),
      async getDraft() {
        const { providerId, ...options } = chatBodyRef.current
        if (!providerId) throw Error('Select an agent first.')
        const workspaceId = draftWorktreeIntent(chatId).newWorktree ? await prepareWorktree() : options.workspaceId
        return { ...options, providerId, workspaceId }
      },
      onBound(id) {
        dbChatIdRef.current = id
        setTabChatId(chatId, id)
        void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.allLists() })
      },
    }),
    [chatBodyRef, dbChatIdRef, chatId, setTabChatId, prepareWorktree, session],
  )

  const available =
    allowed &&
    __APP_TARGET__ !== 'web' &&
    enabled &&
    nodeId == null &&
    !isMobile &&
    !tab?.isSideChat &&
    !tab?.isSubAgent &&
    !tab?.options?.autoRun &&
    (!!dbChatId || (isDraft && !tab?.additionalSshEnvironments?.length))
  return useMemo(
    () =>
      available
        ? {
            chatId: dbChatId ?? draft,
            setSlot,
            host,
            refresh: () => {
              session.setState((state) => ({ voiceRevision: state.voiceRevision + 1 }))
              void queryClient.invalidateQueries({ queryKey: chatHistoryKeys.allLists() })
            },
          }
        : undefined,
    [available, dbChatId, draft, setSlot, host, session],
  )
}

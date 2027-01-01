import { useEffect, useMemo, type RefObject } from 'react'
import { FormattedMessage } from 'react-intl'
import type { SelectionAction } from '@/components/ui/selection-toolbar'
import { useProviderSupportsSideChat } from '@/lib/provider-queries'
import { registerSelectionAsk } from '@/lib/selection-ask'
import { openSideChat } from '@/lib/side-chat'
import { useSelectedTextStore } from '@/stores/selected-text-store'
import type { ChatIdentity } from './useChatIdentity'

/** Text can be picked out of a reply, not out of the user's own messages or the composer. */
export const REPLY_SELECTOR = '[data-message-item-role="assistant"]'

/**
 * Quotes `text` in the next message of `chatId`. Bound to one conversation: a
 * quote belongs to the chat it goes to, not to whatever else the workspace has open.
 */
function quote(
  { composerScope, nodeId }: Pick<ChatIdentity, 'composerScope' | 'nodeId'>,
  chatId: number | undefined,
  text: string,
) {
  useSelectedTextStore.getState().add({
    id: crypto.randomUUID(),
    workspaceId: composerScope,
    nodeId,
    chatId,
    text,
    createdAt: Date.now(),
  })
}

/** What the toolbar over a selection in a reply offers. */
export function useSelectionActions(chat: ChatIdentity): SelectionAction[] {
  const { tab, dbChatId, chatRef, nodeId, composerScope, coordinator } = chat
  const providerId = tab?.providerId ?? chat.providerId
  const supportsSideChat = useProviderSupportsSideChat(providerId)
  // A side chat branches the conversation it is opened from, so there has to be
  // one on disk, and a side chat cannot branch again.
  const canBranch = supportsSideChat && dbChatId != null && (!tab?.isSideChat || coordinator?.chatId === dbChatId)
  return useMemo(() => {
    const target = { composerScope, nodeId }
    const actions: SelectionAction[] = [
      {
        key: 'add-to-chat',
        label: <FormattedMessage id="selection.addToChat" defaultMessage="Add to chat" />,
        onSelect: ({ text }) => quote(target, dbChatId, text),
      },
    ]
    if (canBranch && dbChatId != null) {
      actions.push({
        key: 'ask-in-side-chat',
        label: <FormattedMessage id="selection.askInSideChat" defaultMessage="Ask in side chat" />,
        onSelect: ({ text }) => {
          void openSideChat(chatRef ?? { chatId: dbChatId }, { providerId })
            .then((sideChatId) => {
              // It rides along in the new side chat, not on the parent's composer.
              if (sideChatId != null) quote(target, sideChatId, text)
            })
            .catch((error: unknown) => {
              console.error('[ChatPanel] Failed to open side chat from selection:', error)
            })
        },
      })
    }
    return actions
  }, [canBranch, chatRef, composerScope, dbChatId, nodeId, providerId])
}

/**
 * iOS: "Ask" in the system text-selection menu quotes part of a reply into the
 * composer, the phone's counterpart of the desktop's "Add to chat". Returns what
 * does the quoting, for text that is selected outside `rootRef` (`MessageMenu`'s sheet).
 */
export function useNativeSelectionAsk(
  { composerScope, nodeId, dbChatId }: ChatIdentity,
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): ((text: string) => void) | undefined {
  const onAsk = useMemo(
    () => (enabled ? (text: string) => quote({ composerScope, nodeId }, dbChatId, text) : undefined),
    [enabled, composerScope, nodeId, dbChatId],
  )
  useEffect(() => {
    if (!onAsk) return
    return registerSelectionAsk({ container: () => rootRef.current, targetSelector: REPLY_SELECTOR, onAsk })
  }, [onAsk, rootRef])
  return onAsk
}

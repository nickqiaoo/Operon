import { useEffect, useMemo } from 'react'
import { usePhonePanels } from './PhonePanels'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { chatTabId, type ChatRef } from '@/lib/chat-ref'
import { useTabsStore } from '@/stores/tabs-store'
import { useEditorStore } from '@/stores/editor-store'

/**
 * A Project's main chat or a Bot's Home Chat: the ordinary ChatPanel (history,
 * streaming, approvals, attachments, the composer's agent and model) on a
 * conversation that is not a workbench tab. ChatPanel reads its state from the
 * editor store, so the chat is registered there the way a side chat is: never
 * shown in the tab strip, never activated, so it does not pull the window back
 * to the workbench.
 */
export function CoordinatorChatSurface({
  chatId,
  nodeId,
  title,
  visible,
  emptyState,
  conversationHeader,
  composerHeader,
}: {
  emptyState?: React.ReactNode
  conversationHeader?: React.ReactNode
  composerHeader?: React.ReactNode
  chatId: number
  nodeId?: string
  title: string
  visible: boolean
}) {
  const phone = usePhonePanels()
  const chat = useMemo<ChatRef>(() => (nodeId ? { nodeId, chatId } : { chatId }), [nodeId, chatId])
  const tabId = chatTabId(chat)
  const scope = useTabsStore((s) =>
    s.coordinator?.chatId === chatId && s.coordinator.nodeId === nodeId ? s.coordinator : undefined,
  )
  const registered = useEditorStore((s) => hasTab(s, tabId))
  // From the store, not passed once: loading the history corrects it, and the
  // composer only resolves a model once it is known (see SideChatTab).
  const providerId = useEditorStore((s) => findTab(s, tabId)?.providerId)

  useEffect(() => {
    if (!registered) useEditorStore.getState().openSideChatTab(chat, title)
  }, [chat, title, registered])

  if (!registered) return null
  return (
    <ChatPanel
      emptyState={emptyState}
      conversationHeader={conversationHeader}
      composerHeader={composerHeader}
      coordinator={scope ?? EMPTY_SCOPE}
      coordinatorTitle={title}
      chatId={tabId}
      providerId={providerId}
      floatingHeader={phone?.native}
      mobileKeyboardOpen={phone?.keyboardOpen}
      visible={visible && !phone?.section}
    />
  )
}

const EMPTY_SCOPE = {}

type EditorState = ReturnType<typeof useEditorStore.getState>

function findTab(state: EditorState, tabId: string) {
  return (
    state.tabs.find((t) => t.id === tabId) ??
    Object.values(state.workspaceStates)
      .flatMap((bucket) => bucket.tabs)
      .find((t) => t.id === tabId)
  )
}

function hasTab(state: EditorState, tabId: string): boolean {
  return findTab(state, tabId) !== undefined
}

import { createContext, useContext } from 'react'
import { useChatNodeId } from '@/lib/chat-api-context'
import { chatTabId } from '@/lib/chat-ref'
import { useEditorStore } from '@/stores/editor-store'

/** A single-conversation view must also bring the opened editor tab on screen. */
export type RevealAgentChat = (tabId: string) => void
export const AgentChatNavigation = createContext<RevealAgentChat | undefined>(undefined)

/** Workflow agents and teammates live on the current conversation's machine. */
export function useOpenAgentTab() {
  const nodeId = useChatNodeId()
  const reveal = useContext(AgentChatNavigation)
  return (chatId: number, title: string, providerId?: string, isSubAgent?: boolean) => {
    const tabId = useEditorStore
      .getState()
      .openChatTab(chatTabId({ nodeId, chatId }), title, undefined, providerId, isSubAgent)
    reveal?.(tabId)
  }
}

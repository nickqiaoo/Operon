'use client'

import { memo, useReducer, useRef, useState, type ReactNode } from 'react'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { chatRefFromTabId } from '@/lib/chat-ref'
import { usePageVisible } from '@/lib/page-visibility'
import type { VoiceCall } from '@/lib/voice'
import { useEditorStore } from '@/stores/editor-store'
import { ChatSession, type ChatSessionProps } from './chat/ChatSession'
import { ChatSessionContext, createChatSessionStore } from './chat/session-store'
import { findTab } from './chat/useChatIdentity'
import { ChatInputProvider } from './components/ChatInputProvider'
import { updateTranscript } from './components/voice-messages'
import { VoiceChat, type VoiceControls } from './components/VoiceChat'

interface ChatPanelProps extends Omit<
  ChatSessionProps,
  'visible' | 'setVoiceSlot' | 'voiceRef' | 'transcripts' | 'onTranscript'
> {
  visible?: boolean
  /** Bumped when a chat not sent yet switches agent: the conversation starts over, the text written so far stays. */
  mountRev?: number
}

/**
 * A conversation, wherever one is shown: a tab, a Project's or Bot's page, a
 * side chat, the phone. This shell holds what outlives switching agent before
 * the first send: the draft (`ChatInputProvider`) and a voice call in progress.
 * The conversation itself is `ChatSession`.
 */
export const ChatPanel = memo(function ChatPanel({ mountRev = 0, visible = true, ...props }: ChatPanelProps) {
  const pageVisible = usePageVisible()
  const [voiceSlot, setVoiceSlot] = useState<VoiceControls | null>(null)
  const voiceRef = useRef<VoiceCall | null>(null)
  const [transcripts, onTranscript] = useReducer(updateTranscript, new Map())
  // The machine the chat lives on; every request the panel makes goes there. A
  // persisted chat's tab id names it (`chat:<nodeId>:<id>`); a draft opened in
  // another machine's workspace carries it on the tab. Neither: this machine.
  const tabNodeId = useEditorStore((state) => findTab(state, props.chatId)?.nodeId)
  const nodeId = chatRefFromTabId(props.chatId)?.nodeId ?? tabNodeId
  return (
    <ChatApiProvider nodeId={nodeId}>
      <ChatInputProvider chatId={props.chatId}>
        <ChatSessionProvider key={mountRev}>
          <ChatSession
            {...props}
            visible={visible && pageVisible}
            setVoiceSlot={setVoiceSlot}
            voiceRef={voiceRef}
            transcripts={transcripts}
            onTranscript={onTranscript}
          />
        </ChatSessionProvider>
        {voiceSlot && <VoiceChat {...voiceSlot} voiceRef={voiceRef} onTranscript={onTranscript} />}
      </ChatInputProvider>
    </ChatApiProvider>
  )
})

/** Gives one open conversation its own state, thrown away with it. */
function ChatSessionProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createChatSessionStore)
  return <ChatSessionContext.Provider value={store}>{children}</ChatSessionContext.Provider>
}

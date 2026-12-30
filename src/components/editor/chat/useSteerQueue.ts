import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { FileUIPart } from 'ai'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { usePromptInputActions } from '@/components/ai-elements/prompt-input'
import type { PromptInputFile } from '@/components/ai-elements/prompt-input-context'
import { useChatApi, useChatTransport } from '@/lib/chat-api-context'
import { useAnnotationsStore } from '@/stores/annotations-store'
import { isOnNode, useExternalAgentsStore } from '@/stores/external-agents-store'
import type { SelectedTextSnippet } from '@/stores/selected-text-store'
import { annotationToFiles } from '../AnnotationTray'
import {
  findLatestTurnMessageId,
  getInjectedInput,
  isSteerUserMessage,
  type LiveSteerItem,
  type SteerControl,
} from '../components/steer-message'
import { restoreSteerDraft, takeSteerDraft } from '../hooks/useChatActions'
import { normalizeHistoryMessages } from '../hooks/useChatHistory'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import { mergeServerTail, TAIL_SYNC_SIZE } from '../utils/merge-server-tail'
import { collectPendingContext } from './pending-context'
import { useChatSession, useChatSessionStore, type ChatSessionState, type ChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import { useLatest } from '@/hooks/useLatest'

type Runtime = Pick<
  ReturnType<typeof useChatRuntime>,
  'messages' | 'dbChatIdRef' | 'isGenerating' | 'turnSettling' | 'nodeTurnActive' | 'sendMessage' | 'setMessages'
>

type SteersUpdate = (steers: readonly LiveSteerItem[]) => readonly LiveSteerItem[]

/**
 * A follow-up leaves the tray the moment the reply shows it, but its saved row
 * (which holds its images) only arrives with the next history sync: until then
 * the reply's bubble takes its files from `sentSteerFiles`.
 */
function applySteers(state: ChatSessionState, update: SteersUpdate): Partial<ChatSessionState> {
  const steers = update(state.steers)
  const added = steers.flatMap((item): [string, FileUIPart[]][] =>
    item.messageId && item.files?.length && !state.sentSteerFiles.has(item.messageId)
      ? [[item.messageId, item.files]]
      : [],
  )
  return added.length > 0 ? { steers, sentSteerFiles: new Map([...state.sentSteerFiles, ...added]) } : { steers }
}

const updateSteers = (session: ChatSessionStore, update: SteersUpdate) =>
  session.setState((state) => applySteers(state, update))

const patchSteer = (session: ChatSessionStore, localId: string, patch: Partial<LiveSteerItem>) =>
  updateSteers(session, (steers) => steers.map((item) => (item.localId === localId ? { ...item, ...patch } : item)))

const dropSteer = (session: ChatSessionStore, localId: string) =>
  updateSteers(session, (steers) => steers.filter((item) => item.localId !== localId))

/** Sends one steer and says what became of it. */
async function sendSteer(
  api: ReturnType<typeof useChatApi>,
  chatId: number | undefined,
  item: LiveSteerItem,
): Promise<{ status: 'sent'; messageId: string } | { status: 'failed' | 'unknown' }> {
  let failureStatus: 'failed' | 'unknown' = 'failed'
  try {
    if (!chatId) throw new Error('Chat is not ready')

    // Once dispatched, a transport failure cannot tell us whether it arrived.
    failureStatus = 'unknown'
    const result = await api.aiInject({
      chatId,
      content: item.content ?? item.text,
      turnMessageId: item.turnMessageId,
      messageId: item.messageId,
      ...(item.files?.length ? { files: item.files } : {}),
    })
    if (!result.success && result.delivery !== 'accepted') {
      failureStatus = result.delivery === 'not-sent' ? 'failed' : 'unknown'
      throw new Error(result.error ?? 'Failed to steer')
    }
    const messageId = result.message?.id ?? item.messageId
    if (!messageId) throw new Error('Steer response did not include a message id')
    return { status: 'sent', messageId }
  } catch (error) {
    console.error('[ChatPanel] Steer failed:', error)
    return { status: failureStatus }
  }
}

export type SteerQueue = ReturnType<typeof useSteerQueue>

/** Messages sent into a turn that is already running, and answers to what the agent asks. */
export function useSteerQueue(chat: ChatIdentity, runtime: Runtime, runsElsewhere: boolean) {
  const api = useChatApi()
  const transport = useChatTransport()
  const intl = useIntl()
  const session = useChatSessionStore()
  const { setInput, getInput, attachments } = usePromptInputActions()
  const { messages, dbChatIdRef, isGenerating, sendMessage, setMessages } = runtime
  const savedId = chat.tab?.chatId
  // For callbacks that must not change with every streamed word.
  const messagesRef = useLatest(messages)

  const deliver = useCallback(
    async (item: LiveSteerItem) => {
      const outcome = await sendSteer(api, savedId ?? dbChatIdRef.current, item)
      patchSteer(session, item.localId, outcome)
      return outcome.status
    },
    [api, dbChatIdRef, savedId, session],
  )

  const enqueue = useCallback(
    async (
      text: string,
      draft?: {
        files: PromptInputFile[]
        quotes: SelectedTextSnippet[]
        onFilesTaken: (taken: boolean) => void
      },
    ) => {
      if (!text.trim() && !draft?.files.length && !draft?.quotes.length) return

      const item: LiveSteerItem = {
        localId: `live-steer-${crypto.randomUUID()}`,
        // Chosen here rather than by the server, so the reply's marker for where
        // the agent read it can be matched to this item even before /inject answers.
        messageId: crypto.randomUUID(),
        text: text.trim(),
        quotes: draft?.quotes,
        turnMessageId: findLatestTurnMessageId(messagesRef.current),
        status: 'sending',
      }
      updateSteers(session, (steers) => [...steers, item])
      if (!draft || (!draft.files.length && !draft.quotes.length)) return deliver(item)

      // Attachments go up the way a turn's do (text files folded in as context,
      // blobs uploaded) before the steer that carries them. The composer keeps
      // them until then: clearing it revokes their blob URLs.
      let prepared: LiveSteerItem
      try {
        prepared = { ...item, ...(await takeSteerDraft(item.text, draft, transport)) }
      } catch (error) {
        console.error('[ChatPanel] Steer attachments failed:', error)
        dropSteer(session, item.localId)
        draft.onFilesTaken(false)
        return 'failed' as const
      }
      draft.onFilesTaken(true)
      updateSteers(session, (steers) => steers.map((entry) => (entry.localId === item.localId ? prepared : entry)))
      return deliver(prepared)
    },
    [deliver, messagesRef, session, transport],
  )

  /** What the composer sends while a reply is running. */
  const send = useCallback(
    async (text: string) => {
      const { annotations, quotes } = collectPendingContext(chat, { runsElsewhere })
      const previewNotes = annotations.filter((note) => note.preview)
      const files = [...attachments.files, ...previewNotes.flatMap(annotationToFiles)]
      if (!text.trim() && files.length === 0 && quotes.length === 0) return
      setInput('')
      await enqueue(text, {
        files,
        quotes,
        onFilesTaken(taken) {
          if (taken) {
            for (const file of attachments.files) attachments.remove(file.id)
            useAnnotationsStore.getState().consume(previewNotes)
            return
          }
          toast.error('Failed to upload attachments. Please try again.')
          if (!getInput()) setInput(text)
        },
      })
    },
    [attachments, chat, enqueue, getInput, runsElsewhere, setInput],
  )

  // Answer independently of the composer's draft, attachments, and selected context.
  const answerQuestion = useCallback(
    async (questionKey: string, text: string) => {
      if (!text.trim() || session.getState().questionAnswers[questionKey] !== undefined) return
      session.setState((state) => ({ questionAnswers: { ...state.questionAnswers, [questionKey]: text } }))
      // An uncertain delivery stays locked; the steer tray exposes its status.
      const send = isGenerating
        ? enqueue(text).then((delivery) => delivery !== 'failed')
        : sendMessage({ text }).then(() => true)
      const answered = await send.catch((error: unknown) => {
        console.error('[ChatPanel] Answer failed:', error)
        toast.error('Failed to send answer. Please try again.')
        return false
      })
      if (!answered) forgetAnswer(session, questionKey)
    },
    [isGenerating, enqueue, sendMessage, session],
  )

  const retry = useCallback(
    (localId: string) => {
      const item = session.getState().steers.find((entry) => entry.localId === localId)
      if (item?.status !== 'failed') return
      // Only a known unsent attempt can be retried; uncertain deliveries keep their id.
      const again = { ...item, messageId: crypto.randomUUID(), status: 'sending' as const }
      patchSteer(session, localId, again)
      void deliver(again)
    },
    [deliver, session],
  )

  const dismiss = useCallback((localId: string) => dropSteer(session, localId), [session])

  /** Take a message back before the agent reads it, or interrupt the agent to read it now. */
  const control = useCallback(
    async (localId: string, action: SteerControl) => {
      const item = session.getState().steers.find((entry) => entry.localId === localId)
      const currentChatId = savedId ?? dbChatIdRef.current
      if (!item?.messageId || item.status !== 'sent' || item.control || !currentChatId) return
      const { messageId } = item

      patchSteer(session, localId, { control: action })
      const done = await api
        .aiControlSteer(action, { chatId: currentChatId, messageId })
        .then((result) => {
          if (!result.success) throw new Error(result.error ?? 'Request failed')
          if (!result.done)
            toast.info(
              intl.formatMessage({
                id: 'editor.steer.alreadyRead',
                defaultMessage: 'The agent has already read this message.',
              }),
            )
          return result.done === true
        })
        .catch((error: unknown) => {
          console.error(`[ChatPanel] Steer ${action} failed:`, error)
          toast.error(
            action === 'withdraw'
              ? intl.formatMessage({
                  id: 'editor.steer.withdrawFailed',
                  defaultMessage: "Couldn't withdraw the message.",
                })
              : intl.formatMessage({
                  id: 'editor.steer.sendNowFailed',
                  defaultMessage: "Couldn't interrupt the agent.",
                }),
          )
          return false
        })
      if (!done) {
        patchSteer(session, localId, { control: undefined })
        return
      }
      // Sent now: it leaves the tray like any other, when the reply shows it.
      if (action === 'send-now') return

      dropSteer(session, localId)
      setMessages((current) => current.filter((message) => message.id !== messageId))
      // The answer to a question goes back to being unanswered; anything else goes back to the composer.
      const answered = Object.entries(session.getState().questionAnswers).find(
        ([, answer]) => answer.trim() === (item.content ?? item.text),
      )?.[0]
      if (answered !== undefined) {
        forgetAnswer(session, answered)
        return
      }
      const restored = restoreSteerDraft(item, getInput())
      setInput(restored.text)
      if (restored.files.length) attachments.add(restored.files)
    },
    [api, attachments, dbChatIdRef, getInput, intl, savedId, session, setInput, setMessages],
  )

  return useMemo(
    () => ({ send, answerQuestion, retry, dismiss, control }),
    [send, answerQuestion, retry, dismiss, control],
  )
}

function forgetAnswer(session: ChatSessionStore, questionKey: string) {
  session.setState((state) => {
    const { [questionKey]: _forgotten, ...questionAnswers } = state.questionAnswers
    return { questionAnswers }
  })
}

/**
 * Clears a follow-up from the tray once the agent has it, and reads back what
 * the server wrote that this tab did not see arrive: persisted follow-ups,
 * results its child agents delivered, a voice call's messages, an approval that
 * was settled after Stop.
 */
export function useTranscriptSync(chat: ChatIdentity, runtime: Runtime, historyLoaded: boolean) {
  const api = useChatApi()
  const session = useChatSessionStore()
  const { messages, dbChatIdRef, isGenerating, turnSettling, nodeTurnActive, setMessages } = runtime
  const { nodeId: tabNodeId, chatId: savedId } = chat.tab ?? {}

  // The moment the agent reads a follow-up, the reply shows it in place
  // (`data-injected-input`), so it leaves the tray. Only this turn can hold one:
  // scan back to the user message that started it.
  const readSteerIds = useMemo(() => {
    const ids: string[] = []
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message.role === 'user' && !isSteerUserMessage(message)) break
      for (const part of message.parts) {
        const injected = getInjectedInput(part)
        if (injected) ids.push(injected.id)
      }
    }
    return ids.join('\n')
  }, [messages])
  useEffect(() => {
    if (!readSteerIds) return
    const read = new Set(readSteerIds.split('\n'))
    const unread = (item: LiveSteerItem) => !item.messageId || !read.has(item.messageId)
    if (session.getState().steers.every(unread)) return
    updateSteers(session, (steers) => steers.filter(unread))
  }, [readSteerIds, session])

  // Server-delivered child results do not appear in this tab's local steer tray.
  // Subscribe only to the derived flag, then reconcile history when its turn ends.
  const hasExternalChildren = useExternalAgentsStore((state) =>
    [...state.agents.values()].some((agent) => isOnNode(agent, tabNodeId) && agent.parentChatId === savedId),
  )
  const sentSteerCount = useChatSession((state) =>
    state.steers.reduce((count, item) => count + (item.status === 'sent' && item.messageId ? 1 : 0), 0),
  )
  const voiceRevision = useChatSession((state) => state.voiceRevision)
  const syncedVoiceRevisionRef = useRef(0)

  // Stop cuts the stream before a pending tool's final state is delivered.
  // Once the node is idle, use the settled transcript for that approval too.
  const staleApproval =
    nodeTurnActive === false &&
    !!messages.at(-1)?.parts.some((part) => 'state' in part && part.state === 'approval-requested')
  // Waits out `turnSettling` as well as `isGenerating`: a stopped turn leaves
  // `isGenerating` false while the node is still writing the partial reply, and
  // reconciling against that half-written tail replaces the transcript with a
  // version that is missing everything the turn had already streamed.
  useEffect(() => {
    if (!historyLoaded || isGenerating || turnSettling || nodeTurnActive) return
    if (
      !staleApproval &&
      sentSteerCount === 0 &&
      !hasExternalChildren &&
      syncedVoiceRevisionRef.current === voiceRevision
    )
      return
    const currentChatId = savedId ?? dbChatIdRef.current
    if (!currentChatId) return

    let active = true
    api
      .chatHistoryGet(currentChatId, { limit: TAIL_SYNC_SIZE })
      .then(async (result) => {
        if (!active) return
        const tail = await normalizeHistoryMessages(result?.messages ?? [], api)
        if (!active) return
        syncedVoiceRevisionRef.current = voiceRevision
        // A steer that was just sent lands at the end of the transcript, so the
        // tail page is enough to decide which ones the server has persisted —
        // this never needed the whole conversation.
        const persistedIds = new Set(tail.map((message) => message.id))
        setMessages((current) => mergeServerTail(current, tail))
        updateSteers(session, (steers) =>
          steers.filter((item) => item.status !== 'sent' || !item.messageId || !persistedIds.has(item.messageId)),
        )
      })
      .catch((error: unknown) => {
        console.error('[ChatPanel] Failed to sync steer messages:', error)
      })
    return () => {
      active = false
    }
  }, [
    api,
    dbChatIdRef,
    historyLoaded,
    isGenerating,
    turnSettling,
    nodeTurnActive,
    staleApproval,
    hasExternalChildren,
    sentSteerCount,
    voiceRevision,
    setMessages,
    savedId,
    session,
  ])
}

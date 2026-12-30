import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import type { FileUIPart } from 'ai'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { usePromptInputActions } from '@/components/ai-elements/prompt-input'
import { trackEvent } from '@/lib/analytics'
import { ApiError, requestVia } from '@/lib/api-client'
import { useChatTransport } from '@/lib/chat-api-context'
import { sameNode } from '@/lib/chat-ref'
import { queryClient } from '@/lib/query-client'
import type { VoiceCall } from '@/lib/voice'
import { useAnnotationSendStore } from '@/stores/annotation-send-store'
import { annotationsForWorkspace, useAnnotationsStore } from '@/stores/annotations-store'
import { draftWorktreeIntent } from '@/stores/draft-chat-store'
import { useLineCommentsStore } from '@/stores/line-comments-store'
import { contextFiles, useAppComposer } from '@/stores/mcp-app-context'
import { useSelectedTextStore } from '@/stores/selected-text-store'
import { scheduleText } from '../components/schedule-messages'
import { scheduledKey } from '../components/ScheduledTray'
import { prepareOutgoingMessage, type useChatActions } from '../hooks/useChatActions'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import { normalizeOutboundMessagePaths } from '../utils/chatMetadata'
import { collectPendingContext } from './pending-context'
import { useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import type { PrepareWorktree } from './useDraftWorktree'
import type { GoalMode } from './useGoalMode'
import type { TurnSettings } from './useTurnSettings'

export interface ComposerSubmission {
  text: string
  files: FileUIPart[]
  skipPreviewComments?: boolean
}

export type SubmitFromComposer = (message: ComposerSubmission, sendAt?: number) => void | Promise<void>

interface ComposerSubmitOptions {
  chat: ChatIdentity
  settings: TurnSettings
  goal: GoalMode
  runtime: Pick<ReturnType<typeof useChatRuntime>, 'dbChatIdRef' | 'chatBodyRef'>
  submitMessage: ReturnType<typeof useChatActions>['handleSubmit']
  compact: () => Promise<void>
  setTabChatId: (tabId: string, id: number) => void
  runsElsewhere: boolean
  /** Nothing sent yet, and the agent and workspace can still be chosen. */
  isDraft: boolean
  prepareWorktree: PrepareWorktree
  voiceRef: RefObject<VoiceCall | null>
  visible: boolean
  historyLoading: boolean
}

/**
 * Everything a message goes through between Enter and the request. From the
 * outside in:
 *
 *   submit        a voice call that is still saving the chat finishes first;
 *                 a draft that asked for a worktree gets it cut
 *   sendOrGoal    with Goal armed, the text becomes the goal instead of a turn
 *   send          `/compact`, pending context folded in, then either sent now
 *                 or saved for later
 *
 * Also sends what other parts of the app hand to this chat (an MCP App, the
 * browser's toolbar): those skip the outer steps.
 */
export function useComposerSubmit({
  chat,
  settings,
  goal,
  runtime,
  submitMessage,
  compact,
  setTabChatId,
  runsElsewhere,
  isDraft,
  prepareWorktree,
  voiceRef,
  visible,
  historyLoading,
}: ComposerSubmitOptions): SubmitFromComposer {
  const intl = useIntl()
  const transport = useChatTransport()
  const session = useChatSessionStore()
  const { setInput, getInput, attachments } = usePromptInputActions()
  const { chatId, tab, workspaceId, composerScope, nodeId, isMobile } = chat
  const { model, activeProviderId, setIntent } = settings
  const { dbChatIdRef, chatBodyRef } = runtime

  /** Leaves the message on the server, to be sent at `sendAt`. */
  const schedule = useCallback(
    async (message: ComposerSubmission, sendAt: number, workspaceOverride?: number) => {
      const outgoing = await prepareOutgoingMessage(message.text, message.files, transport)
      const userMessage = normalizeOutboundMessagePaths({
        id: crypto.randomUUID(),
        role: 'user',
        parts: [...outgoing.files, ...(outgoing.text ? [{ type: 'text' as const, text: outgoing.text }] : [])],
      })
      const saved = dbChatIdRef.current
      const environments = saved ? undefined : tab?.additionalSshEnvironments
      const { chatId: id } = await requestVia<{ chatId: number }>(transport, '/ai/scheduled', {
        method: 'POST',
        body: JSON.stringify({
          sendAt,
          payload: {
            ...chatBodyRef.current,
            workspaceId: workspaceOverride ?? workspaceId ?? undefined,
            chatId: saved,
            localEnvironmentCwd: environments?.find((env) => env.id === 'local')?.cwd,
            additionalSshEnvironmentIds: environments?.map((env) => env.id),
            sshEnvironmentId: saved ? undefined : tab?.sshEnvironment?.id,
            tp: tab?.isSubAgent ? 'subagent' : undefined,
            messages: [userMessage],
          },
        }),
      })
      if (!dbChatIdRef.current) {
        dbChatIdRef.current = id
        setTabChatId(chatId, id)
      }
      void queryClient.invalidateQueries({ queryKey: scheduledKey(transport.nodeId, id) })
    },
    [
      transport,
      dbChatIdRef,
      chatBodyRef,
      workspaceId,
      tab?.additionalSshEnvironments,
      tab?.sshEnvironment?.id,
      tab?.isSubAgent,
      setTabChatId,
      chatId,
    ],
  )

  const send = useCallback(
    (message: ComposerSubmission, sendAt?: number, workspaceOverride?: number): void | Promise<void> => {
      // Only the Operon agent leaves /compact to us.
      if (sendAt === undefined && message.text.trim() === '/compact' && activeProviderId === 'custom') {
        setInput('')
        void compact()
        return
      }
      const pending = collectPendingContext(chat, { runsElsewhere, skipPreviewComments: message.skipPreviewComments })
      const extraFiles = [...contextFiles(chatId), ...pending.files]
      const merged = extraFiles.length > 0 ? { ...message, files: [...message.files, ...extraFiles] } : message
      const consumeNotes = () => {
        useAnnotationsStore.getState().consume(pending.annotations)
        useSelectedTextStore.getState().consume(pending.quotes)
      }

      if (sendAt !== undefined) {
        return schedule(merged, sendAt, workspaceOverride)
          .then(() => {
            // One by one: comments written while it was being saved stay.
            for (const comment of pending.lineComments) useLineCommentsStore.getState().remove(comment.id)
            consumeNotes()
          })
          .catch((error: unknown) => {
            const reason =
              error instanceof ApiError && error.code === 'schedule_time_invalid'
                ? scheduleText.range
                : error instanceof ApiError && error.code === 'schedule_message_invalid'
                  ? scheduleText.invalid
                  : scheduleText.enqueueError
            toast.error(intl.formatMessage(reason))
            throw error
          })
      }

      void submitMessage(merged, attachments.files, setInput)
      if (!runsElsewhere) {
        useLineCommentsStore.getState().clearWorkspace(composerScope, nodeId)
        consumeNotes()
      }
      trackEvent('message_sent', {
        provider_id: activeProviderId,
        model: model || undefined,
        has_attachments: attachments.files.length > 0 || extraFiles.length > 0,
      })
    },
    [
      activeProviderId,
      attachments.files,
      chat,
      chatId,
      compact,
      composerScope,
      intl,
      model,
      nodeId,
      runsElsewhere,
      schedule,
      setInput,
      submitMessage,
    ],
  )

  const { armed: goalArmed, start: startGoal } = goal
  const sendOrGoal = useCallback(
    (message: ComposerSubmission, sendAt?: number, workspaceOverride?: number): void | Promise<void> => {
      const text = message.text.trim()
      if (!goalArmed || (sendAt === undefined && !text)) return send(message, sendAt, workspaceOverride)
      if (sendAt !== undefined) {
        toast.error(intl.formatMessage(scheduleText.goal))
        return Promise.reject(new Error('Goal mode is active'))
      }
      const hasContext =
        message.files.length > 0 ||
        attachments.files.length > 0 ||
        collectPendingContext(chat, { runsElsewhere, skipPreviewComments: message.skipPreviewComments }).files.length >
          0
      if (hasContext) {
        toast.error('Goals currently support text only. Send attachments and context in a regular message first.')
        return
      }
      if (!startGoal(text)) return
      setIntent(null)
      setInput('')
    },
    [goalArmed, startGoal, send, setIntent, setInput, attachments.files.length, chat, runsElsewhere, intl],
  )

  // A draft that asked for a new worktree gets it on its first send: cut the
  // worktree, move this tab into it, then send there once the panel sees the new
  // workspace (the request body takes the workspace from the render). Until the
  // worktree exists the composer keeps the text, and a failure leaves it there.
  const pendingWorktreeSendRef = useRef<{ workspaceId: number; message: ComposerSubmission } | null>(null)
  const submit = useCallback<SubmitFromComposer>(
    (message, sendAt) => {
      const proceed = (): void | Promise<void> => {
        const wantsWorktree =
          isDraft &&
          !dbChatIdRef.current &&
          !isMobile &&
          !runsElsewhere &&
          draftWorktreeIntent(chatId).newWorktree &&
          !!message.text.trim()
        if (!wantsWorktree) return sendOrGoal(message, sendAt)
        return prepareWorktree((id) => {
          if (sendAt === undefined) pendingWorktreeSendRef.current = { workspaceId: id, message }
        }).then((id) => {
          if (sendAt !== undefined) return sendOrGoal(message, sendAt, id)
        })
      }
      if (!voiceRef.current || dbChatIdRef.current) return proceed()
      // A keyboard submit commits the selection even if voice setup is still in flight.
      session.setState({ bindingVoice: true })
      return voiceRef.current
        .beforeSend()
        .then((id) => {
          if (id !== dbChatIdRef.current) throw Error('The active chat changed. Review your draft before sending.')
          return proceed()
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : String(error))
          throw error
        })
        .finally(() => session.setState({ bindingVoice: false }))
    },
    [chatId, isMobile, runsElsewhere, isDraft, prepareWorktree, sendOrGoal, voiceRef, dbChatIdRef, session],
  )

  useEffect(() => {
    const pending = pendingWorktreeSendRef.current
    if (!pending || pending.workspaceId !== workspaceId) return
    pendingWorktreeSendRef.current = null
    void sendOrGoal(pending.message)
  }, [workspaceId, sendOrGoal])

  // Only an explicit composer send should include pending Creator screenshots.
  // App messages and the browser toolbar have their own send buttons.
  const sendFromOutside = useEffectEvent((text: string) => {
    const request = { text, files: [], skipPreviewComments: true }
    void (voiceRef.current ? submit(request) : send(request))
  })

  const appMessage = useAppComposer((s) => s.messages[chatId])
  useEffect(() => {
    // A message can be left for a conversation that is only now being opened.
    if (!appMessage || !visible || historyLoading || useAppComposer.getState().messages[chatId] !== appMessage) return
    useAppComposer.setState((s) => {
      const messages = { ...s.messages }
      delete messages[chatId]
      return { messages }
    })
    if (appMessage.send) sendFromOutside(appMessage.text)
    else setInput([getInput(), appMessage.text].filter(Boolean).join('\n'))
  }, [appMessage, visible, historyLoading, chatId, setInput, getInput])

  const sendNonce = useAnnotationSendStore((s) => s.nonce)
  useEffect(() => {
    if (sendNonce === 0 || !visible || runsElsewhere) return
    const request = useAnnotationSendStore.getState()
    // Browser-send leaves the browser panel focused. The visible conversation
    // in the matching workspace consumes the request once.
    if (request.workspaceId !== composerScope || !sameNode(request.nodeId, nodeId)) return
    request.consume()
    if (annotationsForWorkspace(useAnnotationsStore.getState().items, composerScope, nodeId).length === 0) return
    sendFromOutside(getInput().trim())
  }, [sendNonce, composerScope, nodeId, getInput, visible, runsElsewhere])

  return submit
}

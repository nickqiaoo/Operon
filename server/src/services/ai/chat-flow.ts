import { isUnattendedWorker } from '../coordinator/role.js'
import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { recordChanges } from '../coordinator/delivery.js'
import { SENT_TEXT_METADATA } from '../../../../shared/sent-text.js'
import { botNotificationText, botReplyText, notificationIcon } from '../../../../shared/notification-sender.js'
import { withBotClock } from '../coordinator/bot-prompts.js'
import { BOT_MESSAGE_SERVER, withBotSpeech } from '../coordinator/bot-speech.js'
import { withReports, type Delivery } from '../coordinator/inbox.js'
import { heartbeatMessage } from '../coordinator/heartbeat-result.js'
import { coordinatorInbox, coordinatorLifecycle } from '../coordinator/lifecycle.js'
import {
  acceptCoordinatorTurn,
  checkCoordinatorSend,
  claimCoordinatorTurn,
  closeCoordinatorTurn,
  coordinatorReplyMetadata,
  failCoordinatorStart,
  settleCoordinatorTurn,
  silentReport,
} from '../coordinator/turn.js'
import type { ReportSource } from '../../storage/coordinator-wakes.js'
import { helpedThread, projectThread, resumeThread, silentPeerTurn, threadRoster } from '../coordinator/thread-peers.js'
import { threadMessageOf } from '../../../../shared/thread-message.js'
import { withStandingAgentInstructions } from './agent-prompts.js'
import { rememberSessionCli } from '../cli-path-config.js'
import { COORDINATOR_DISABLED_TOOLS, DELEGATION_TOOLS, FILE_TOOLS, type HostSessionOptions } from './session-options.js'
import {
  contextNotice,
  parseSessionState,
  planSession,
  recentConversation,
  scopedSessionOwner,
  sectionHash,
  sessionState,
  withContextNotice,
  withRecentConversation,
  type HandoffSource,
} from '../coordinator/session.js'
import {
  HANDOFF_TOOL,
  providerLabel,
  withHandoffContext,
  withHandoffStep,
  writeHandoff,
  type HandoffResult,
} from '../coordinator/handoff.js'
import { memoryStamp } from '../coordinator/memory.js'
import {
  coordinatorDirectory,
  channelCwd,
  prepareCoordinatorTurn,
  scopeCoordinatorTools,
} from '../coordinator/runtime.js'
import { preparePluginAppMounts } from '../operon-runtime/plugin-mcp.js'
import { chatEnvironments, clearPendingEnvironments, guardEnvironmentChange } from '../chat-environments.js'
import { randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { convertToModelMessages, isToolUIPart, createUIMessageStreamResponse, type UIMessage } from 'ai'
import {
  getSessionManager,
  getProjectStorage,
  getChatHistoryService,
  getChatStorage,
  getAgentFinishCallback,
  getNotificationStorage,
} from './state.js'
import { quietUntil } from '../quiet-hours.js'
import { notify } from '../notification-service.js'
import { observePendingInputPart, clearPendingApprovals } from './chat-pending-input.js'
// Registers the inbox as a subscriber to pending input.
import './approval-inbox.js'
import { OPERON_OWN_MCP_SERVERS, resolveReviewMcp, resolveSessionMcp } from '../mcp-config.js'
import { operonMcpApprovals } from '../mcp-approval.js'
import { ensurePluginsLoaded } from '../operon-runtime/plugins.js'
import { additionalSshRefs, sshProfile } from '../ssh-environments.js'
import { TASKBOARD_CHAT_HINT } from '../agent-comm/task-board-hint.js'
import type { ChatMetadata } from '../../types/chat.js'
import type { AiChatRequest, ChatRecordState, StartChatOptions } from './types.js'
import { notifyTypedInput, pendingVoiceSave, withVoiceBackground } from '../voice/background.js'
import {
  extractAssistantText,
  replySnippet,
  latestUserInput,
  mergeConsecutiveSameRole,
  normalizeUiMessagesFileAttachments,
  withoutUiPrograms,
} from './message-utils.js'
import { resolveProviderId, findLatestUserMessage, createErrorResponse, resolveWorkspaceCwd } from './helpers.js'
import { captureCheckpointIfNeeded, captureTurnEndSnapshot } from './rewind.js'
import { ChangeJournal } from '../rewind/index.js'
import { toolHookFor } from './tool-hooks.js'
import { reviewDirectory, reviewInstructions } from '../code-review/chat.js'
import { reviewMode } from '@shared/permission-modes'
import {
  prepareChatRecord,
  createSessionIdSaver,
  createReplyWriter,
  hasPersistableAssistantMessage,
  hasCheckpointContent,
  checkpointGapMs,
  mergeAssistantMetadata,
  beginAssistantMessage,
  endAssistantMessage,
} from './persistence.js'
import { runAgentTurn } from './agent-turn.js'
import { ChunkFold } from './turn-stream-fold.js'
import { TurnStream } from './turn-stream.js'
import { linkChunkImages } from '../chat-images.js'
import { outlineStream } from './reply-outline.js'
import { recordUsageSample } from '../analytics/cache-monitor.js'
import { isUserFacingRuntimeError, type AgentSession, type RuntimeStreamPart } from '@operon/agent-runtime'
import {
  beginChatTurn,
  markChatTurnReady,
  emitChatTurnStarted,
  emitChatTurnFinished,
  commitChatTurn,
  registerChatTurnAbort,
  type ChatTurnAdmission,
  type ChatTurnFinished,
} from './chat-turn-lifecycle.js'

// A server-delivered result must retain the launching chat's MCP context and
// instructions. Weak keys follow SessionManager's session lifetime.
const chatContexts = new WeakMap<object, Pick<AiChatRequest, 'agentContext' | 'instructions' | 'env'>>()

/** The text an error chunk carries: only what a provider wrote for the user, never internals. */
const userFacingStreamError = (error: unknown): string =>
  isUserFacingRuntimeError(error) ? error.message : 'An error occurred.'

/**
 * Set up and start one turn on a chat: resolve the provider session, persist the
 * prompt and run the agent into the turn's stream. Internal — every caller goes
 * through `runChatTurn`, which owns the turn's lifecycle.
 */
async function startChat(
  payload: AiChatRequest,
  clientSignal: AbortSignal,
  options: ChatTurnOptions,
  stream: TurnStream,
) {
  const sessionManager = getSessionManager()
  const chatHistoryService = getChatHistoryService()
  const requestId = payload.requestId ?? randomUUID()
  const existingChat = payload.chatId ? chatHistoryService?.getChatMeta(payload.chatId) : undefined
  const store = payload.chatId ? getChatStorage()?.coordinators : undefined
  const delivery = options.coordinatorDelivery
  const profile = store && prepareCoordinatorTurn(store, payload, existingChat, options.triggerNotification)
  if (profile) payload = profile.turn
  // A background decision can end in silence or fail after partial text.
  // Keep it private until the saved response is ready for all subscribers.
  const botHome = profile?.role === 'bot' && !profile.isolatedTrigger
  const botReport = delivery?.background && botHome
  // Compact's summary (`visible: false`) is the host's to read, not something said to the user.
  const botSpeaks = botHome && options.visible !== false
  const pendingReport = botReport ? new ChunkFold() : undefined
  const rawMessages: UIMessage[] = payload.messages
  // Model-facing view only. It inlines attachment bytes as base64 (that is what
  // model APIs take) and rewrites non-image files into text references — neither
  // belongs in the transcript. Persist `rawMessages` instead, or every turn with
  // an image would write those bytes straight back into the DB row the
  // attachment store just moved them out of.
  const normalizedMessages = normalizeUiMessagesFileAttachments(rawMessages)
  const storedSshId = existingChat?.metadata?.sshEnvironment?.id
  // Environments still to declare: a new chat's selection, or what a chat created ahead of its first
  // turn asked for. A chat with a session keeps them in the session's declaration instead.
  const pendingEnvironments = existingChat
    ? existingChat.sessionId
      ? []
      : (existingChat.metadata?.additionalSshEnvironments ?? [])
    : undefined
  const providerId =
    (storedSshId || pendingEnvironments?.length) && payload.providerId === undefined
      ? 'custom'
      : resolveProviderId(payload)
  if (payload.chatId && payload.sshEnvironmentId !== undefined && payload.sshEnvironmentId !== storedSshId) {
    throw new Error('The execution environment is fixed after the first message.')
  }
  const sshId = payload.chatId ? storedSshId : payload.sshEnvironmentId
  if (sshId !== undefined && (typeof sshId !== 'string' || providerId !== 'custom')) {
    throw new Error('SSH environments are available for Operon chats.')
  }
  const additional =
    pendingEnvironments ??
    (payload.chatId ? [] : additionalSshRefs(payload.additionalSshEnvironmentIds, sshId, payload.localEnvironmentCwd))
  if (additional.length && providerId !== 'custom') throw new Error('SSH environments are available for Operon chats.')
  const sshEnvironment =
    sshId === undefined ? undefined : sshProfile(existingChat?.metadata?.sshEnvironment ?? { id: sshId, name: '' })
  if (sshEnvironment && existingChat) payload = { ...payload, workspaceId: existingChat.workspaceId }
  const latestPayloadMessage = normalizedMessages[normalizedMessages.length - 1]
  const latestUserMessage = findLatestUserMessage(normalizedMessages)

  let chatRecord: ChatRecordState | undefined
  let continuation: UIMessage | null = null

  // An assistant-last request (e.g. a declined Codex plan) continues that
  // message for every provider. The SDK seeds assembly with its existing parts;
  // the stream id and persistence target must identify the same message.
  if (chatHistoryService && (payload.chatId ?? 0) > 0 && latestPayloadMessage?.role === 'assistant') {
    const meta = existingChat
    if (!meta) {
      throw new Error(`Chat history not found for chatId=${payload.chatId}`)
    }
    // A voice call is stored as an assistant message; it is not a reply to continue.
    const reply = getChatStorage()?.findLastChatMessage(
      payload.chatId!,
      ({ id, role }) => role === 'assistant' && !id.startsWith('voice-call-'),
    ) as UIMessage | undefined
    continuation = reply ? normalizeUiMessagesFileAttachments([reply])[0]! : null
    chatRecord = {
      chatId: payload.chatId!,
      sessionId: meta.sessionId,
    }
  }

  if (!chatRecord && normalizedMessages.length > 0 && options?.skipUserMessagePersistence) {
    chatRecord = {
      chatId: payload.chatId ?? 0,
      sessionId: existingChat?.sessionId,
    }
  } else if (!chatRecord && normalizedMessages.length > 0) {
    chatRecord = prepareChatRecord(
      payload,
      rawMessages,
      sshEnvironment && { id: sshEnvironment.id, name: sshEnvironment.name },
      additional,
    )
  } else if (!chatRecord) {
    chatRecord = {
      chatId: payload.chatId ?? 0,
      sessionId: existingChat?.sessionId,
    }
  }

  const assistantMessageId = continuation?.id ?? randomUUID()

  const chatId = chatRecord.chatId
  if ((sshEnvironment || additional.length) && chatId > 0) options?.onChatRecord?.(chatId)
  const workflowAgent = existingChat?.metadata?.workflowAgent
  // With an SSH root, MCP clients still run on this machine: in an attached local directory, else
  // the chat's workspace.
  const hostWorkspace = sshEnvironment
    ? ((existingChat?.sessionId ? await chatEnvironments(existingChat) : additional).find((ref) => ref.id === 'local')
        ?.cwd ??
      (payload.workspaceId ? getProjectStorage()?.getWorkspace(payload.workspaceId)?.worktreePath : undefined))
    : undefined
  const scope = store?.storage?.getChatScope?.(chatId)
  const channelDirectory =
    store && (scope?.scopeKind === 'app' || scope?.scopeKind === 'thread') ? channelCwd(store, scope) : undefined
  let imDirectory: string | undefined
  if (options.imConnectionId && scope && (scope.scopeKind === 'telegram' || scope.scopeKind === 'slack')) {
    const root = coordinatorDirectory({ kind: 'bot', botId: scope.agentId })
    imDirectory = join(root, 'conversation-' + chatId)
    mkdirSync(imDirectory, { recursive: true, mode: 0o700 })
    if (!lstatSync(imDirectory).isDirectory()) throw new Error('Invalid conversation directory')
  }
  // The conversation beside a pull request on the Code Review page.
  const review = existingChat?.metadata?.codeReview
  const cwd =
    (review && reviewDirectory(chatId)) ??
    channelDirectory ??
    imDirectory ??
    sshEnvironment?.cwd ??
    workflowAgentCwd(workflowAgent) ??
    profile?.cwd ??
    resolveWorkspaceCwd(payload.workspaceId)
  // Backfill the spec source chat with the server-assigned chatId. The route
  // sets agentId/projectId but leaves sourceChatId unset because a new chat's
  // first message has no chatId yet; chatRecord.chatId is the real id even on
  // message #1 (prepareChatRecord created the row). Doing it here — before the
  // session is created — bakes task_board into the session on the first turn,
  // so it's never rebuilt (setting sourceChatId on a later turn would change the
  // session params key and destroy the cached stateful-provider session).
  if (
    payload.agentContext &&
    payload.agentContext.channelId == null &&
    payload.agentContext.sourceChatId == null &&
    chatId > 0
  ) {
    payload.agentContext.sourceChatId = chatId
  }
  // operon_cua_repl (Computer Use / Browser Use) is scoped by the conversation itself,
  // not by the optional agent-communication context. Plain chats, cron jobs and
  // canvases still have a chatId and must receive their own persistent kernel.
  const thread = store && chatId > 0 && !workflowAgent ? projectThread(store, chatId) : undefined
  const mcpContext =
    chatId > 0
      ? {
          ...payload.agentContext,
          chatId,
          cwd: sshEnvironment ? hostWorkspace : cwd,
          ...((thread || (store && !workflowAgent && helpedThread(store, chatId))) && { projectThread: true }),
        }
      : payload.agentContext
  // Plugin MCP servers are merged in from the plugin store, which must be loaded first.
  await ensurePluginsLoaded().catch((error) => console.error('[plugins] load failed:', error))
  if (!workflowAgent && providerId !== 'custom') await preparePluginAppMounts()
  // Workflow sub-agents retain their existing tool set.
  const mounts =
    imDirectory || workflowAgent
      ? undefined
      : review
        ? resolveReviewMcp(providerId, chatId)
        : resolveSessionMcp(providerId, mcpContext)
  const mcpServers = imDirectory ? {} : mounts?.servers
  if (profile && mcpServers) scopeCoordinatorTools(profile, mcpServers, mounts?.builtins)
  const mcpAutoApprove = mounts && operonMcpApprovals(providerId, mounts)
  // Taskboard hint for a direct workspace chat (sourceChatId set), part of the session's
  // instructions. sourceChatId is resolved above, before the session exists, so the hint is
  // there from message #1 and never changes the session's params afterwards.
  const instructions = review
    ? reviewInstructions(review.url)
    : payload.agentContext?.sourceChatId != null
      ? [payload.instructions?.trim(), TASKBOARD_CHAT_HINT].filter(Boolean).join('\n\n')
      : profile?.role === 'thread' && !profile.isolatedTrigger
        ? withExternalAgentChildInstructions(payload.instructions)
        : payload.instructions
  // Codex's approveForMe reviewer judges each MCP call and can't tell the host
  // from an outside destination; our own servers skip it (see OPERON_OWN_MCP_SERVERS).
  // Codex only: the options block is part of the session key for every provider.
  const approvedMcpServers =
    providerId === 'codex' && mcpServers
      ? [
          ...OPERON_OWN_MCP_SERVERS.filter((name) => mcpServers[name] && mcpServers[name] === mounts?.builtins[name]),
          ...((profile?.canReportProgress || profile?.heartbeat) && mcpServers.bot_progress ? ['bot_progress'] : []),
        ]
      : []
  // A review reads what strangers wrote: it gets no shell and no files for that text to reach.
  const coordinationOnly = botHome || profile?.isolatedTrigger || !!imDirectory || !!review
  const sessionOptions: HostSessionOptions = {
    cwd,
    env: payload.env,
    model: payload.modelId,
    mode: review ? reviewMode(providerId, payload.modeId) : payload.modeId,
    effort: payload.thinkingLevel,
    serviceTier: payload.serviceTier,
    resume: chatRecord.sessionId,
    ...(chatId > 0 && !sshEnvironment && { toolHook: toolHookFor(chatId, providerId) }),
    ...(coordinationOnly ? { coordinationOnly: true } : {}),
    // A bot's home keeps its notes itself; nothing else of a native toolset.
    ...(botHome && { allowFileTools: true }),
    ...(profile?.memoryDir && { writableDirs: [profile.memoryDir] }),
    ...((profile?.isolatedTrigger || imDirectory) && { interactive: false }),
    mcpServers,
    ...(mcpAutoApprove && { mcpAutoApprove }),
    ...((profile || imDirectory || review) && { privateMemory: true }),
    instructions:
      profile && providerId === 'custom' && !coordinationOnly
        ? withStandingAgentInstructions(instructions)
        : instructions,
    ...(sshEnvironment || additional.length || (providerId === 'custom' && chatId > 0)
      ? {
          operon: {
            ...((profile || imDirectory || review) && { standingPrompts: false as const }),
            ...(coordinationOnly
              ? {
                  disabledTools: botHome
                    ? COORDINATOR_DISABLED_TOOLS.filter((tool) => !FILE_TOOLS.has(tool))
                    : COORDINATOR_DISABLED_TOOLS,
                }
              : profile?.role === 'worker'
                ? { disabledTools: DELEGATION_TOOLS }
                : {}),
            ...(sshEnvironment || additional.length
              ? { sshEnvironment, additionalSshEnvironments: additional, hostWorkspace }
              : {}),
            ...(providerId === 'custom' && chatId > 0 ? { chatId } : {}),
          },
        }
      : {}),
    ...(coordinationOnly && providerId === 'codex'
      ? {
          codex: {
            approvedMcpServers: review
              ? ['code_review']
              : profile?.isolatedTrigger || imDirectory
                ? []
                : ['external_agent', BOT_MESSAGE_SERVER],
          },
        }
      : approvedMcpServers.length > 0
        ? { codex: { approvedMcpServers } }
        : {}),
    ...(chatId > 0 ? { opencode: { callerTag: String(chatId) } } : {}),
    ...(profile?.role === 'side' && profile.owner.kind === 'bot' ? {} : resolveForkSource(chatId)),
  }
  let history: string | undefined
  let notice: string | undefined
  let commitState: (() => void) | undefined
  let handoff: { from: string; run: () => Promise<HandoffResult> } | undefined
  const dropSession = async () => {
    store?.dropSession(chatId)
    chatRecord.sessionId = undefined
    sessionOptions.resume = undefined
    await sessionManager.destroy(chatId, 'rebuild')
  }
  /** The previous provider's live process goes; its session stays on disk for the note. */
  const handOver = async (from: HandoffSource) => {
    await dropSession()
    handoff = {
      from: providerLabel(from.provider),
      run: async () => {
        const note = await writeHandoff(from, providerId, request.abortController.signal)
        return note ? { note } : { history: store && recentConversation(store, chatId, latestPayloadMessage?.id) }
      },
    }
  }
  if (profile && store && (profile.role !== 'side' || profile.owner.kind === 'bot')) {
    if (profile.isolatedTrigger) {
      // Every trigger runs in a session of its own.
      await dropSession()
    } else {
      const next = sessionState({
        provider: providerId,
        model: payload.modelId,
        cwd,
        instructions: sessionOptions.instructions,
        sections: profile.sections,
      })
      const plan = planSession(
        parseSessionState(store.sessionState(chatId)),
        next,
        chatRecord.sessionId,
        profile.sections,
        // A side chat is never promoted: a session id without state there is an old fork.
        profile.role !== 'side'
          ? `This conversation has just become a ${profile.owner.kind} conversation in Operon. Your standing instructions changed with it; follow the current ones from now on.`
          : undefined,
      )
      if (plan.kind === 'fresh') {
        // A promoted chat can still have a live process in the repository it left.
        const live = sessionManager.get(chatId)
        if (chatRecord.sessionId || (live && live.params.cwd !== cwd)) await dropSession()
        if (!sessionManager.get(chatId)) history = recentConversation(store, chatId, latestPayloadMessage?.id)
      } else if (plan.kind === 'handoff') {
        await handOver(plan.from)
      } else {
        // A restart resumes the same session, now with the current instructions.
        if (plan.restart) await sessionManager.destroy(chatId, 'rebuild')
        notice = plan.notice
      }
      // Saved once the provider has taken the turn: a turn that never reached
      // it leaves the notice to be sent again.
      commitState = () => store.saveSessionState(chatId, JSON.stringify(next))
    }
  } else if (store && scope && !profile) {
    // A scoped chat (channel, thread, Board task, IM conversation) speaks as a
    // bot, and a bot's provider can change. Its session belongs to the provider
    // that opened it, so hand over as a coordinator chat does rather than resume
    // that id on another provider. Only the provider is tracked here: these
    // chats never restarted on instruction changes, and still do not.
    const previous = scopedSessionOwner(parseSessionState(store.sessionState(chatId)), existingChat, cwd)
    if (previous && previous.provider !== providerId) {
      if (chatRecord.sessionId) await handOver({ ...previous, sessionId: chatRecord.sessionId })
      // A handoff that never reached the new provider already dropped the session.
      else if (!sessionManager.get(chatId)) history = recentConversation(store, chatId, latestPayloadMessage?.id)
    }
    const next = sessionState({ provider: providerId, model: payload.modelId, cwd, sections: {} })
    commitState = () => store.saveSessionState(chatId, JSON.stringify(next))
  }
  // A chat added to a project by hand has no project instructions to list the
  // other threads in, so it is told in the turn, again whenever the list changes.
  if (thread && store && !profile) {
    const roster = threadRoster(store, thread)
    const peerRoster = sectionHash(roster)
    if (!chatRecord.sessionId || thread.meta.metadata?.peerRoster !== peerRoster) {
      notice = contextNotice([['other threads on this project', roster]])
      commitState = () => {
        const meta = store.storage.getChatMeta(chatId)
        if (meta) store.storage.updateChatMetadata(chatId, { ...meta.metadata, peerRoster })
      }
    }
  }
  const memoryBefore = profile?.memoryDir && memoryStamp(profile.memoryDir)
  const session = await sessionManager.getOrCreate(chatId, providerId, sessionOptions)
  const request = sessionManager.startRequest(chatId, requestId)
  const saveSessionId = createSessionIdSaver(
    chatId,
    chatRecord.sessionId,
    () => sessionManager.get(chatId) === session && session.activeRequest === request,
    (id) => {
      if (session.cliPath) rememberSessionCli(providerId, id, session.cliPath)
    },
  )
  saveSessionId(session.runtime.id)

  if (clientSignal) {
    if (clientSignal.aborted) request.abortController.abort()
    else clientSignal.addEventListener('abort', () => request.abortController.abort(), { once: true })
  }
  request.abortController.signal.addEventListener('abort', () => session.runtime.abort(), { once: true })

  // Every provider keeps its own session history (Operon's own `custom` agent
  // included), so a turn hands the runtime only its latest user message.
  const messages =
    normalizedMessages.length > 0
      ? mergeConsecutiveSameRole(await convertToModelMessages(withoutUiPrograms(normalizedMessages)))
      : []
  const checkpointMessageUid = await captureCheckpointIfNeeded({
    chatId,
    cwd,
    rawMessages,
    skipSnapshot: payload.skipSnapshot || !!sshEnvironment,
  })

  let resultMessage: UIMessage | undefined
  let turnError: string | undefined
  // The session declares them now; leaving the request would make it a second record.
  if (additional.length && session.runtime.id) {
    const storage = getChatStorage()
    if (storage) clearPendingEnvironments(storage, chatId)
  }

  // Keyed by the reply's id: the first save adds it (or updates the assistant
  // message a continuation picked up), later ones update it in place.
  const replyWriter = createReplyWriter({
    chatId,
    modelId: payload.modelId,
    providerId: payload.providerId,
    assistantMetadata: options?.assistantMetadata,
  })

  // Turns other surfaces wait on (triggers, delegated threads, IM) record a committed outcome.
  const commitsTurn = !!(
    options.triggerNotification ||
    existingChat?.metadata?.externalAgent ||
    requestId.startsWith('im:')
  )
  const persistResponseMessage = async (responseMessage: UIMessage): Promise<void> => {
    try {
      if (chatHistoryService && chatId > 0) {
        // The SDK masks a stream error behind a generic notice and drops it from
        // the assembled message; without this a failed model call saves only the
        // user's prompt and looks like the model never responded.
        const toPersist: UIMessage =
          turnError &&
          !request.abortController.signal.aborted &&
          !(botSpeaks ? extractAssistantText(responseMessage) : hasCheckpointContent(responseMessage))
            ? {
                ...responseMessage,
                parts: [
                  ...responseMessage.parts,
                  {
                    type: 'text',
                    text: `Error: ${turnError}`,
                    ...(botSpeaks && { providerMetadata: SENT_TEXT_METADATA }),
                  },
                ],
              }
            : responseMessage
        const persist = () => {
          const cancelled = request.abortController.signal.aborted
          const silent = silentReport(delivery, toPersist) || (botReport && (cancelled || !!turnError))
          if (silent) resultMessage = undefined
          // Checkpoints never carry acknowledgements, even on interactive turns.
          const reply =
            delivery && !cancelled && !turnError
              ? mergeAssistantMetadata(toPersist, coordinatorReplyMetadata(delivery, requestId, profile))
              : toPersist
          if (!silent && hasPersistableAssistantMessage(mergeAssistantMetadata(reply, options?.assistantMetadata))) {
            const result = replyWriter.save(reply)
            if (!result.saved) turnError = 'Failed to save the assistant response'
          }
          if (commitsTurn)
            commitChatTurn({
              chatId,
              turnId: requestId,
              prompt: latestUserMessage,
              message: toPersist,
              error: turnError ?? undefined,
              status: cancelled ? 'cancelled' : turnError ? 'failed' : 'completed',
            })
          settleCoordinatorTurn(
            coordinatorInbox(store),
            { delivery, reportSource: options.reportSource },
            { requestId, message: toPersist, cancelled, error: turnError, prompt: latestUserMessage },
          )
        }
        // A committed turn or a settled report must land in the same write as the reply.
        if (store && (commitsTurn || delivery || options.reportSource)) store.write(persist)
        else persist()
      }
    } catch (err) {
      turnError = err instanceof Error ? err.message : String(err)
      console.error('[AI] Background persistence error:', err)
    } finally {
      saveSessionId(session.runtime.id)
    }
  }

  // Save the reply as it settles, not only when the turn ends, so a turn that
  // dies with the process keeps what it had done. Not for a turn that keeps its
  // prompt out of the transcript until it succeeds (compact): a half-written
  // summary saved mid-turn is exactly what it is avoiding.
  const checkpointEnabled = chatHistoryService != null && chatId > 0 && !options?.skipUserMessagePersistence
  const onCheckpoint = checkpointEnabled
    ? (message: UIMessage): number | void => {
        saveSessionId(session.runtime.id)
        if (!hasCheckpointContent(message)) return
        const result = replyWriter.save(message)
        if (result.saved) return checkpointGapMs(result.bytes)
      }
    : undefined

  request.abortController.signal.throwIfAborted()

  // Execution + normalization is the shared core; chat-specific persistence and
  // SSE wrapping stay here (and in handleChat).
  if (chatId > 0) clearPendingApprovals(chatId)
  if (checkpointEnabled) beginAssistantMessage(chatId, assistantMessageId)
  stream.messageId = assistantMessageId
  stream.firstPart = continuation?.parts.length ?? 0
  // Not where the saved reply is made from the streamed one rather than being it.
  if (!pendingReport && !profile?.heartbeat) stream.settled = replyWriter.settled
  const input = latestUserInput(messages)
  const autoNotice =
    (latestUserMessage?.metadata as { externalAgentResults?: unknown } | undefined)?.externalAgentResults ||
    threadMessageOf(latestUserMessage)
  const user =
    options.userFacing && !autoNotice && latestPayloadMessage?.role === 'user' ? latestUserMessage : undefined
  const background = user && chatId > 0 ? withVoiceBackground(getChatStorage(), chatId, user.id, input) : undefined
  let awaitingInput = Boolean(user)
  const providerInput = user && botHome ? withBotClock(background?.input ?? input) : (background?.input ?? input)
  let lastTool: string | undefined
  try {
    const scope = store?.storage?.getChatScope?.(chatId)
    if (scope?.closedAt != null || scope?.metadata?.waitingForStop) throw new Error('Chat suspended')
    checkCoordinatorSend(store, coordinatorInbox(store), {
      delivery,
      profile,
      chatId,
      operationId: existingChat?.metadata?.externalAgent?.operationId,
      triggerNotification: !!options.triggerNotification,
    })
    options.beforeSend?.()
  } catch (error) {
    sessionManager.finishRequest(chatId, requestId)
    throw error
  }
  const turnInput = withContextNotice(
    withRecentConversation(delivery ? withReports(providerInput, delivery, botHome) : providerInput, history),
    notice,
  )
  const agentSession = handoff
    ? withHandoffStep(session.runtime, handoff.from, handoff.run, (input, result) =>
        result.note
          ? withHandoffContext(input, handoff!.from, result.note)
          : withRecentConversation(input, result.history),
      )
    : session.runtime
  const turnSession = botSpeaks ? withBotSpeech(agentSession, chatId, { showErrors: !botReport }) : agentSession
  const unsubscribeSessionId = session.runtime.onSessionId?.(saveSessionId)
  const { done } = runAgentTurn(turnSession, {
    requestId,
    input: turnInput,
    signal: request.abortController.signal,
    assistantMessageId,
    originalMessages: normalizedMessages,
    onSessionId: (id) => saveSessionId(session.runtime.id ?? id),
    onCheckpoint,
    onChunk: (chunk) => {
      if (pendingReport) pendingReport.add(chunk)
      else stream.publish(chunk)
      const source = options.reportSource
      if (
        source?.linkId &&
        !source.remoteParent &&
        (chunk.type === 'tool-input-start' || chunk.type === 'tool-input-available') &&
        chunk.toolName !== lastTool
      ) {
        lastTool = chunk.toolName
        store?.publish({ type: 'work-changed', coordinatorChatId: source.parent })
      }
    },
    onError: userFacingStreamError,
    onPart: (part: RuntimeStreamPart) => {
      if (checkpointMessageUid) ChangeJournal.observePart(chatId, part)
      if (part.type === 'error' || part.type === 'abort') awaitingInput = false
      // The handoff step runs before the new agent has the turn.
      const taken =
        !['start', 'start-step', 'message-metadata', 'error', 'abort'].includes(part.type) &&
        !('toolName' in part && part.toolName === HANDOFF_TOOL)
      if (taken && commitState) {
        commitState()
        commitState = undefined
      }
      if (awaitingInput && user && taken && !request.abortController.signal.aborted) {
        awaitingInput = false
        background?.accepted?.()
        notifyTypedInput(chatId, user)
      }
      if (part.type === 'error') turnError = 'error' in part ? String(part.error) : 'Agent execution failed'
      if (part.type === 'tool-approval-request' && (botReport || isUnattendedWorker(existingChat))) {
        const denied = sessionManager.resolvePermission(chatId, part.approvalId, {
          type: 'deny',
          reason: 'Nobody is watching. Skip this step and continue without it.',
        })
        if (!denied) request.abortController.abort()
        return
      }
      if (chatId > 0) observePendingInputPart(chatId, part, { userFacing: options?.notifyInbox === true })
      options?.onPart?.(part)
    },
    ...(chatId > 0
      ? {
          onUsage: (usage) =>
            recordUsageSample(
              {
                conversationId: String(chatId),
                providerId: payload.providerId ?? session.providerId,
                modelId: payload.modelId,
              },
              usage,
            ),
        }
      : {}),
    asGoal: payload.asGoal,
    planMode: providerId === 'codex' ? payload.planMode : undefined,
    traffic: {
      chatId,
      providerId: payload.providerId ?? session.providerId,
      modelId: payload.modelId,
      modeId: payload.modeId,
      cwd,
    },
  })

  const persistDone = done
    .then(async ({ message, error }) => {
      if (error !== undefined) turnError ??= error instanceof Error ? error.message : String(error)
      resultMessage = request.abortController.signal.aborted || turnError ? closeInterruptedApprovals(message) : message
      if (profile?.heartbeat && store) {
        const results = coordinatorLifecycle(store).heartbeatResults
        const report = results.get(requestId)
        results.delete(requestId)
        if (!turnError && !request.abortController.signal.aborted) {
          if (report) resultMessage = heartbeatMessage(message, report)
          else turnError = 'The check ended without a heartbeat_finish report.'
        }
      }
      await persistResponseMessage(resultMessage)
      if (pendingReport && resultMessage && !turnError && delivery && store && profile?.owner.kind === 'bot') {
        for (const chunk of pendingReport.chunks()) stream.publish(chunk)
        const storage = getNotificationStorage()
        const text = botReplyText(resultMessage)
        if (storage && text) {
          const urgent = delivery.batch.some((w) => w.report.worker === 'heartbeat' && w.report.urgent)
          const bot = store.storage.getAgent(profile.owner.botId)
          notify(storage, {
            kind: 'bot_message',
            severity: 'info',
            chatId,
            agentId: profile.owner.botId,
            sourceKey: `chat:${chatId}`,
            title: bot?.name || 'Bot',
            icon: notificationIcon(bot ?? undefined),
            body: botNotificationText(text),
            push: urgent || !quietUntil(store, chatId),
          })
        }
      }
    })
    .catch((err) => {
      turnError = err instanceof Error ? err.message : String(err)
      console.error('[AI] Persistence stream error:', err)
    })
    .finally(async () => {
      unsubscribeSessionId?.()
      endAssistantMessage(chatId, assistantMessageId)
      // The agent edits its memory with file tools: tell open editors when it did.
      if (store && profile?.memoryDir && memoryStamp(profile.memoryDir) !== memoryBefore) {
        const coordinatorChatId = store.owner(chatId) ? chatId : existingChat?.metadata?.externalAgent?.parentChatId
        if (coordinatorChatId) store.publish({ type: 'memory-changed', coordinatorChatId })
      }
      // Close this turn's diff interval. Must land before the SSE stream ends
      // (handleChat awaits persistDone in its finally), because the client
      // refetches turn diffs the moment the stream settles — a later capture
      // would leave that fetch reading a turn with no upper bound.
      if (checkpointMessageUid) {
        await captureTurnEndSnapshot({ chatId, cwd, messageUid: checkpointMessageUid })
        if (store && options.reportSource?.linkId) {
          await recordChanges(store, options.reportSource.linkId, chatId, requestId, cwd, checkpointMessageUid).catch(
            (error) => console.warn('[project] Unable to read turn changes', error),
          )
        }
      }
    })

  return {
    chatId,
    requestId,
    assistantMessageId,
    session,
    stream,
    persistDone,
    completion: (): ChatTurnFinished => ({
      chatId,
      turnId: requestId,
      status: request.abortController.signal.aborted
        ? ('cancelled' as const)
        : turnError
          ? ('failed' as const)
          : ('completed' as const),
      message: resultMessage,
      prompt: latestUserMessage,
      error: turnError,
    }),
    finish: () => sessionManager.finishRequest(chatId, requestId),
  }
}

// A checkpoint can contain an unresolved approval. Once its turn is stopped
// or fails, reopening the saved transcript must not offer a decision for it.
function closeInterruptedApprovals(message: UIMessage): UIMessage {
  return {
    ...message,
    parts: message.parts.map((part) =>
      isToolUIPart(part) && part.state === 'approval-requested'
        ? {
            ...part,
            state: 'output-denied',
            approval: { ...part.approval, approved: false, reason: 'Turn interrupted' },
          }
        : part,
    ),
  }
}

/**
 * Set up a turn whose output is already on its way (`ChatTurnOptions.output`):
 * the agent started replying on its own, so there is no prompt to persist and no
 * provider call to make. Only the reply is mapped, published and saved.
 */
function startOutputTurn(
  payload: AiChatRequest,
  output: AsyncIterable<RuntimeStreamPart>,
  signal: AbortSignal,
  options: ChatTurnOptions,
  stream: TurnStream,
) {
  const chatId = payload.chatId ?? 0
  if (chatId <= 0) throw new Error('A turn with its output on the way needs a chat')
  const requestId = payload.requestId ?? randomUUID()
  const assistantMessageId = randomUUID()
  // Stop (`abortChat`) aborts the chat's live runtime, which ends `output`.
  const session: AgentSession = {
    id: undefined,
    send: async function* () {
      yield* output
    },
    abort: () => undefined,
    close: async () => undefined,
    respond: () => false,
  }
  const writer = createReplyWriter({
    chatId,
    modelId: payload.modelId,
    providerId: payload.providerId,
    assistantMetadata: options.assistantMetadata,
  })
  let resultMessage: UIMessage | undefined
  let turnError: string | undefined
  let aborted = false

  beginAssistantMessage(chatId, assistantMessageId)
  stream.messageId = assistantMessageId
  stream.settled = writer.settled
  const botHome = getChatStorage()?.coordinators?.owner(chatId)?.kind === 'bot'
  const { done } = runAgentTurn(botHome ? withBotSpeech(session, chatId, { showErrors: false }) : session, {
    requestId,
    input: '',
    signal,
    assistantMessageId,
    originalMessages: [],
    onChunk: (chunk) => stream.publish(chunk),
    onCheckpoint: (message) => {
      if (!hasCheckpointContent(message)) return
      const result = writer.save(message)
      if (result.saved) return checkpointGapMs(result.bytes)
    },
    onError: userFacingStreamError,
    onPart: (part) => {
      if (part.type === 'abort') aborted = true
      if (part.type === 'error') {
        const error = (part as { error?: unknown }).error
        turnError ??= error instanceof Error ? error.message : String(error ?? 'stream error')
      }
      observePendingInputPart(chatId, part, { userFacing: options.notifyInbox === true })
      options.onPart?.(part)
    },
  })

  const persistDone = done
    .then(({ message, error }) => {
      if (error !== undefined) turnError ??= error instanceof Error ? error.message : String(error)
      const hasContent = message.parts.some((p) => p.type !== 'step-start')
      if (!hasContent && !turnError) return
      // The SDK masks a stream error behind a generic notice and drops it from
      // the assembled message; a failed model call would show as an empty bubble.
      const toPersist: UIMessage = hasContent
        ? message
        : { ...message, parts: [...message.parts, { type: 'text', text: `Error: ${turnError}` }] }
      const finalMessage = aborted || signal.aborted || turnError ? closeInterruptedApprovals(toPersist) : toPersist
      if (!writer.save(finalMessage).saved) {
        turnError = 'Failed to save the assistant response'
        return
      }
      resultMessage = finalMessage
    })
    .catch((err) => {
      turnError = err instanceof Error ? err.message : String(err)
      console.error('[AI] Persistence stream error:', err)
    })
    .finally(() => endAssistantMessage(chatId, assistantMessageId))

  return {
    chatId,
    requestId,
    assistantMessageId,
    session: undefined,
    stream,
    persistDone,
    completion: (): ChatTurnFinished => ({
      chatId,
      turnId: requestId,
      status:
        aborted || signal.aborted ? ('cancelled' as const) : turnError ? ('failed' as const) : ('completed' as const),
      message: resultMessage,
      error: turnError,
    }),
    finish: () => undefined,
  }
}

/**
 * A workflow sub-agent's chat runs where the agent was put — often a disposable
 * worktree of its own, not its workspace's checkout. Once that is gone (it is
 * removed when the agent ends), a later turn runs in the workspace instead.
 */
function workflowAgentCwd(workflowAgent: ChatMetadata['workflowAgent']): string | undefined {
  const cwd = workflowAgent?.cwd
  return cwd && existsSync(cwd) ? cwd : undefined
}

/**
 * A side chat branches off its parent's provider session on its first turn.
 *
 * Passed on every turn, not just the first: the provider forks only while the
 * side chat has no `sessionId` of its own, and once the fork lands its id is
 * persisted and resumed like any other chat's. Keeping this attached is what
 * lets a session rebuilt mid-conversation (fast mode toggled, MCP map changed)
 * still know it owns a fork, rather than treating the branch as a stray session
 * and leaving it behind.
 *
 * Returns an empty object for ordinary chats, and for a parent that has not
 * started a provider session yet (nothing to fork from — that chat then just
 * starts fresh).
 */
function resolveForkSource(chatId: number): { fork?: { from: string; ephemeral: boolean } } {
  if (chatId <= 0) return {}
  const storage = getChatStorage()
  const meta = storage?.getChatMeta(chatId)
  if (meta?.tp !== 'side') return {}
  const parentChatId = meta.metadata?.parentChatId
  if (parentChatId == null) return {}
  const parentSessionId = storage?.getChatMeta(parentChatId)?.sessionId
  if (!parentSessionId) return {}
  return { fork: { from: parentSessionId, ephemeral: true } }
}

/**
 * First ~180 chars of the turn's final assistant reply, for the inbox row body.
 * Reads the persisted tail (runs after persistDone), so it reflects what the
 * user will actually see in the conversation. Best-effort — null falls back to
 * the generic body.
 */
function finalReplySnippet(chatId: number): string | null {
  try {
    const tail = getChatStorage()?.getChatMessages(chatId, { limit: 10 })
    const messages = (tail?.messages ?? []) as UIMessage[]
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]
      if (message?.role !== 'assistant') continue
      const text = (message.parts ?? [])
        .map((part) => {
          const p = part as { type?: string; text?: unknown }
          return p.type === 'text' && typeof p.text === 'string' ? p.text : ''
        })
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (!text) return null
      return text.length > 180 ? `${text.slice(0, 180)}…` : text
    }
  } catch (err) {
    console.error('[Inbox] finalReplySnippet failed:', err)
  }
  return null
}

/**
 * Session instructions for an external agent's child chat.
 *
 * Whatever a child ends its turn with is delivered to the delegating agent, not
 * to the user — so a question asked in plain text wakes the parent model, which
 * then tends to answer it on the user's behalf. Asking through the provider's
 * question tool instead keeps the child's turn open, blocked on the user, and
 * nothing reaches the parent until they answer in the child's tab.
 */
export const EXTERNAL_AGENT_CHILD_INSTRUCTIONS = `## Working as a delegated agent

Another agent started this conversation on the user's behalf. When your turn ends, your final message is sent back to that agent, not shown to the user as a question.

If you need anything from the user (a decision, a clarification, a confirmation), ask it with your tool for asking the user a question, and wait for the answer. Do not end your turn with a question written as plain text: the delegating agent would receive it instead of the user.`

function withExternalAgentChildInstructions(instructions?: string): string {
  const own = instructions?.trim()
  if (own?.includes(EXTERNAL_AGENT_CHILD_INSTRUCTIONS)) return own
  return [own, EXTERNAL_AGENT_CHILD_INSTRUCTIONS].filter(Boolean).join('\n\n')
}

/** A turn refused because the chat is already taken (see `ChatTurnOptions.admission`). */
export class ChatBusyError extends Error {
  constructor() {
    super('Chat is busy')
    this.name = 'ChatBusyError'
  }
}

export interface ChatTurnOptions extends StartChatOptions {
  imConnectionId?: number
  triggerNotification?: boolean
  beforeSend?: () => void
  /** Server-only. Never accepted from AiChatRequest. */
  coordinatorDelivery?: Delivery
  reportSource?: ReportSource
  /**
   * Ends the turn when it aborts — for a caller whose turn must not outlive it
   * (an IM conversation reset, a plugin request). The chat's own Stop
   * (`/api/ai/abort`) works either way.
   */
  signal?: AbortSignal
  /** See `ChatTurnAdmission`; a refused turn throws `ChatBusyError`. Defaults to `force`. */
  admission?: ChatTurnAdmission
  /**
   * A turn in a person's conversation — sent from a chat tab, or delivered into
   * one on their behalf. It restores the configuration the chat was launched
   * with, and when it ends it runs the agent-finish callback and leaves an
   * inbox notification. Turns the server runs for itself (cron, canvas,
   * channels, tasks) stay silent.
   */
  userFacing?: boolean
  /** Raw text supplied by the interactive chat endpoint, before any prompt enrichment. */
  userText?: string
  /**
   * The reply is already on its way: the agent started it on its own (Claude
   * Code answering a background agent that finished, an operon lead woken by a
   * teammate's report). The turn takes no prompt and makes no provider call; it
   * maps, publishes and saves `output` like any other reply. Needs `chatId`.
   */
  output?: AsyncIterable<RuntimeStreamPart>
}

/** A running chat turn. Observe it through `stream` (every surface does) and `ended`. */
export interface ChatTurn {
  chatId: number
  requestId: string
  assistantMessageId: string
  /** The turn's reply; `stream.subscribe()` is how anyone watches it. */
  stream: TurnStream
  /** Resolves once the reply is saved and the turn is over. Never rejects. */
  ended: Promise<ChatTurnFinished>
}

/**
 * Settings a chat tab may not send yet (its catalog still loading) or must not
 * override (an agent conversation's own model) — restored from what the chat
 * was launched with and what is saved on it.
 */
function withChatLaunchContext(payload: AiChatRequest): AiChatRequest {
  // A server-owned child keeps its selected configuration even when a newly
  // attached UI has not loaded its model catalog yet.
  const stored = payload.chatId ? getChatStorage()?.getChatMeta(payload.chatId) : undefined
  const existingSession = payload.chatId ? getSessionManager().get(payload.chatId) : undefined
  const context = existingSession ? chatContexts.get(existingSession) : undefined
  if (context)
    payload = {
      ...payload,
      agentContext: payload.agentContext ?? context.agentContext,
      instructions: payload.instructions ?? context.instructions,
      env: payload.env ?? context.env,
    }
  // A workflow sub-agent's chat keeps what it ran on when a person picks it up
  // (the tab sends `tp: 'subagent'` for every agent conversation). What the
  // tab sends is not used: until its catalog loads it can hold a stand-in
  // model or mode. A pick made in the tab is saved at once instead
  // (`/cc/dynamic-set` → `rememberChatTurnSettings`), so it is what is read
  // here, for the tab's turns and for the ones its parent starts alike.
  if (stored?.tp === 'workflow-agent') {
    payload = {
      ...payload,
      providerId: stored.providerId,
      modelId: stored.model,
      modeId: stored.metadata?.modeId,
      thinkingLevel: stored.thinkingLevel,
      tp: 'workflow-agent',
    }
  }
  if (stored?.metadata?.externalAgent) {
    payload = {
      ...payload,
      providerId: stored.providerId,
      modelId: stored.model,
      modeId: stored.metadata.modeId,
      workspaceId: stored.workspaceId,
      thinkingLevel: stored.thinkingLevel,
      agentContext: undefined,
      tp: 'subagent',
      instructions: withExternalAgentChildInstructions(payload.instructions),
    }
  }
  return payload
}

/** What a finished turn in a person's conversation sets off. */
function afterUserFacingTurn(turn: ChatTurnFinished, workspaceId: number | undefined): void {
  const { chatId } = turn
  // It answered another thread and had nothing to tell the user.
  if (silentPeerTurn(turn)) return
  try {
    getAgentFinishCallback()?.(chatId)
  } catch (err) {
    console.error('[AI] agent finish callback failed:', err)
  }
  notifyChatReply(turn, workspaceId)
}

// A worker can be resumed through the same entry point as a user chat.
// Only its home bot decides whether the result merits a message.
export function notifyChatReply(turn: ChatTurnFinished, workspaceId?: number, backgroundFallback?: string): void {
  const { chatId, message } = turn
  const storage = getNotificationStorage()
  if (!storage || chatId <= 0) return
  const meta = getChatHistoryService()?.getChatMeta(chatId)
  if (meta?.metadata?.externalAgent?.worker) return
  const store = getChatStorage()?.coordinators
  // A conversation working on a Board card is announced by the card, unless the card is closed.
  const task = store?.storage.taskGetByConversation?.(chatId)
  if (task && task.archivedAt == null && task.status !== 'done' && task.status !== 'cancelled') return
  const owner = store?.owner(chatId)
  const sourceKey = `chat:${chatId}`
  const botId = owner?.kind === 'bot' ? owner.botId : meta?.botId
  if (botId != null) {
    const text = turn.status === 'completed' && botReplyText(message)
    if (text)
      notify(storage, {
        // An activity still opens its own chat. Only a home reply routes to the Bot page.
        kind: owner?.kind === 'bot' ? 'bot_message' : 'chat_complete',
        severity: 'info',
        sourceKey,
        chatId,
        agentId: botId,
        workspaceId,
        title: store?.storage.getAgent(botId)?.name || 'Bot',
        body: botNotificationText(text),
        push: false,
      })
    return
  }
  notify(storage, {
    kind: 'chat_complete',
    severity: 'info',
    sourceKey,
    chatId,
    workspaceId: workspaceId ?? null,
    title: meta?.title?.trim() || 'Workspace chat',
    body:
      backgroundFallback && message
        ? (replySnippet(message) ?? backgroundFallback)
        : (finalReplySnippet(chatId) ?? 'Agent finished responding'),
  })
}

/**
 * Run one turn on a chat. The only way a chat turn starts — a person's message,
 * a delivered notice, a channel or task agent, cron, canvas, IM, compact, a
 * reply the agent started on its own (`output`) — so
 * every one of them is admitted, stoppable, announced, visible live on every
 * surface showing the chat, and reported when it ends.
 *
 * The turn runs on the node and does not depend on anyone watching it: the
 * caller gets a handle, not a stream it must drain. Throws when the turn could
 * not start (`ChatBusyError`, a setup failure), already reported as failed.
 */
export async function runChatTurn(payload: AiChatRequest, options: ChatTurnOptions = {}): Promise<ChatTurn> {
  payload = { ...payload, requestId: payload.requestId ?? randomUUID() }
  const requestId = payload.requestId!
  const last = payload.messages.at(-1)
  if (
    options.userFacing &&
    payload.chatId &&
    last?.role === 'user' &&
    (last.metadata as { source?: string } | undefined)?.source !== 'voice'
  ) {
    const saving = pendingVoiceSave(payload.chatId)
    if (saving) await saving
  }
  // A coordinator can be reconfigured between turns. Do not let a second user
  // POST replace its session while the first turn or a report is still saving.
  const storage = payload.chatId && options.admission === 'reject' ? getChatStorage() : undefined
  const managed =
    payload.chatId &&
    storage?.coordinators &&
    (storage.coordinators.owner(payload.chatId) ||
      storage.getChatMeta(payload.chatId)?.metadata?.externalAgent?.operationId)
  const admission = managed ? 'idle-only' : (options.admission ?? 'force')
  // Exists before the turn is announced, so a surface that attaches the moment
  // it hears of the turn finds its stream. A turn kept off screen (compact's
  // summary, about to replace the transcript) still streams into one, just not
  // one registered for anyone to attach to.
  const stream = new TurnStream(requestId)
  const registered = options.visible === false ? undefined : stream
  // Admission and setup reservation happen together, before any asynchronous
  // provider work.
  if (payload.chatId) {
    if (getChatStorage()?.getChatMeta?.(payload.chatId)?.metadata?.externalAgent?.assistantActivityId) {
      throw new Error('Archived Assistant chats are read-only')
    }
    const scope = getChatStorage()?.coordinators?.storage?.getChatScope?.(payload.chatId)
    if (scope?.metadata?.waitingForStop)
      throw new Error('Waiting for previous agents to stop. Retry reset to check again.')
    if (
      scope &&
      options.userFacing &&
      (scope.scopeKind === 'slack' || scope.scopeKind === 'telegram') &&
      (!options.imConnectionId || options.imConnectionId !== scope.imProviderInstanceId)
    )
      throw new Error('This chat requires a paired connection')
    if (scope?.closedAt != null || (scope && options.userFacing && !options.beforeSend && !options.imConnectionId))
      throw new Error('Managed chat requires its own entry point')
    guardEnvironmentChange(payload.chatId)
    const running = admission === 'idle-only' && getSessionManager().get(payload.chatId)?.activeRequest != null
    if (
      running ||
      !beginChatTurn(payload.chatId, requestId, { admission, stream: registered, userText: options.userText })
    )
      throw new ChatBusyError()
    resumeThread(getChatStorage()?.coordinators, payload.chatId, last)
  }

  const controller = new AbortController()
  const abort = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  else options.signal?.addEventListener('abort', abort, { once: true })
  let unregisterAbort = payload.chatId ? registerChatTurnAbort(payload.chatId, abort) : undefined
  const release = () => {
    options.signal?.removeEventListener('abort', abort)
    unregisterAbort?.()
  }

  if (options.userFacing) payload = withChatLaunchContext(payload)
  emitChatTurnStarted(payload)
  let ctx: Awaited<ReturnType<typeof startChat>> | ReturnType<typeof startOutputTurn>
  const inbox = payload.chatId && !options.output ? coordinatorInbox(getChatStorage()?.coordinators) : undefined
  try {
    if (inbox && payload.chatId) {
      const reports = claimCoordinatorTurn(inbox, payload.chatId, requestId, {
        delivery: options.coordinatorDelivery,
        claimForUser:
          !!options.userFacing && !options.beforeSend && last?.role === 'user' && !options.skipUserMessagePersistence,
        skipPersistence: options.skipUserMessagePersistence,
      })
      options = { ...options, coordinatorDelivery: reports.delivery, reportSource: reports.reportSource }
    }
    ctx = options.output
      ? startOutputTurn(payload, options.output, controller.signal, options, stream)
      : await startChat(payload, controller.signal, options, stream)
  } catch (err) {
    stream.end()
    release()
    failCoordinatorStart(
      inbox,
      { delivery: options.coordinatorDelivery, reportSource: options.reportSource },
      requestId,
      controller.signal.aborted,
      err,
    )
    if (payload.chatId) {
      getSessionManager().finishRequest(payload.chatId, requestId)
      emitChatTurnFinished({
        chatId: payload.chatId,
        turnId: requestId,
        status: controller.signal.aborted ? 'cancelled' : 'failed',
        prompt: findLatestUserMessage(payload.messages),
        error: err instanceof Error ? err.message : String(err),
      })
    }
    throw err
  }
  // A follow-up the user sends from the tab reuses this turn's MCP context and
  // instructions (see withChatLaunchContext).
  if (ctx.session)
    chatContexts.set(ctx.session, {
      agentContext: payload.agentContext,
      instructions: payload.instructions,
      env: payload.env,
    })
  // A new chat's id is only known now.
  if (!payload.chatId && ctx.chatId > 0) {
    beginChatTurn(ctx.chatId, ctx.requestId, { admission: 'force', stream: registered })
    unregisterAbort = registerChatTurnAbort(ctx.chatId, abort)
  }
  acceptCoordinatorTurn(inbox, options.coordinatorDelivery)
  markChatTurnReady(ctx.chatId, ctx.requestId)

  const ended = (async (): Promise<ChatTurnFinished> => {
    await ctx.persistDone
    ctx.finish()
    const completion = ctx.completion()
    if (options.userFacing) afterUserFacingTurn(completion, payload.workspaceId)
    // Last, after the reply is saved: a viewer whose stream ends here and reads
    // history finds the reply there.
    ctx.stream.end()
    release()
    // Only still-open claims reach this fallback (e.g. storage failure during final save).
    closeCoordinatorTurn(inbox, options.coordinatorDelivery)
    emitChatTurnFinished(completion)
    return completion
  })()

  return {
    chatId: ctx.chatId,
    requestId: ctx.requestId,
    assistantMessageId: ctx.assistantMessageId,
    stream: ctx.stream,
    ended,
  }
}

/**
 * A subscription to a turn's stream as the AI SDK's UI-message-stream response
 * — the reply so far, then the rest. Both the POST that starts a turn and the
 * GET that attaches to one answer with this. X-Turn-Id is how a surface tells
 * "the turn I hold" from "a turn a peer started"; X-Message-Id names the reply
 * it rebuilds. `unsaved` leaves out the steps history already has (see `TurnStream.subscribe`);
 * `outline` leaves out all but what a workflow run's panel shows (reply-outline.ts).
 */
export function turnStreamResponse(
  stream: TurnStream,
  options: { chatId?: number; unsaved?: boolean; outline?: boolean } = {},
): Response {
  const headers: Record<string, string> = { 'X-Turn-Id': stream.turnId }
  if (stream.messageId) headers['X-Message-Id'] = stream.messageId
  if (options.chatId !== undefined) headers['X-Chat-Id'] = String(options.chatId)
  return createUIMessageStreamResponse({
    stream: stream
      .subscribe({ unsaved: options.unsaved })
      .pipeThrough(options.outline ? outlineStream() : linkChunkImages()),
    headers,
  })
}

/**
 * POST /api/ai/chat: start a turn and answer with a subscription to it. A
 * dropped request only ends the subscription — the turn keeps running and the
 * client attaches again — unless the caller passes `clientSignal`, which ends
 * the turn with the request.
 */
export async function handleChat(
  payload: AiChatRequest,
  clientSignal?: AbortSignal,
  options?: { onlyIfIdle?: boolean; userText?: string },
): Promise<Response> {
  let createdChatId: number | undefined
  try {
    const turn = await runChatTurn(payload, {
      userText: options?.userText,
      userFacing: true,
      notifyInbox: true,
      admission: options?.onlyIfIdle ? 'idle-only' : 'reject',
      signal: clientSignal,
      onChatRecord: (chatId) => {
        createdChatId = chatId
      },
    })
    return turnStreamResponse(turn.stream, { chatId: turn.chatId })
  } catch (err) {
    if (err instanceof ChatBusyError) return Response.json({ error: 'Chat is busy' }, { status: 409 })
    const response = createErrorResponse('[AI] Setup Error:', err)
    if (!payload.chatId && createdChatId) response.headers.set('X-Chat-Id', String(createdChatId))
    return response
  }
}

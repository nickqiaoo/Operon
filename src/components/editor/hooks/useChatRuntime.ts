import type { VoiceDraft } from '@shared/voice'
import { useCallback, useEffect, useRef, useState, useInsertionEffect } from 'react'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from 'ai'
import { useChat } from '@ai-sdk/react'
import { useChatApi, useChatTransport } from '@/lib/chat-api-context'
import { MOBILE_REFRESH_AFTER_MS, onAppForeground } from '@/lib/app-foreground'
import { subscribeChatTurnStatus, type ChatTurnStatus } from '@/lib/chat-status-events'
import { normalizeOutboundMessagePaths } from '../utils/chatMetadata'
import { mergeServerTail, TAIL_SYNC_SIZE } from '../utils/merge-server-tail'
import { ReplyChat, type LoadParts } from './reply-chat'
import { normalizeHistoryMessages, normalizeMessageAttachments } from './useChatHistory'
import { ApiError } from '@/lib/api-client'
import { trackEvent } from '@/lib/analytics'
import { pickEffort } from '@/lib/effort-levels'
import { turnSettingsSaved } from '@/lib/turn-settings-saves'
import { useLatest } from '@/hooks/useLatest'
import { useResettableState } from '@/hooks/useResettableState'

/** Upper bound on how long a Stop may hold back transcript reconciliation. */
const ABORT_SETTLE_TIMEOUT_MS = 8000

/** Backoff for resuming a stream a network drop cut off (one entry per attempt). */
const RESUME_RETRY_DELAYS_MS = [600, 2000, 5000]

// A dropped tunnel/stream connection surfaces as a fetch TypeError whose message
// varies by engine — WebKit "Load failed", Chromium "Failed to fetch", plus the
// "network connection was lost" variants. Only these are auto-resumed: a genuine
// server/model error must stay on screen, not be swallowed by a silent resume.
const isNetworkError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const msg = error.message.toLowerCase()
  return (
    error.name === 'TypeError' ||
    msg.includes('load failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('connection')
  )
}

/**
 * How long a turn-stream GET may take to answer with headers. A request the
 * phone sent just before it was suspended can come back neither answered nor
 * failed; without a limit it held the resume forever (2026-12-12: the GET never
 * reached Broker, and the panel sat on "Reconnecting…" until the app reloaded).
 */
const RESUME_HEADERS_TIMEOUT_MS = 15_000

/** How long reading the steps a stream leaves out may take, for the same reason. */
const LOAD_PARTS_TIMEOUT_MS = 30_000

/**
 * Longest "Reconnecting…" is shown, counted while the page is in front. Past
 * it the panel offers Retry, whatever is still pending.
 */
const RECONNECT_BANNER_MAX_MS = 30_000

/**
 * `fetch`, failing as a network error if no headers arrive within `timeoutMs`.
 * A TypeError rather than an abort: the SDK takes an AbortError for a
 * deliberate cancel and goes quietly to 'ready', which would leave a half reply
 * on screen with nothing trying to finish it.
 */
async function fetchWithHeadersTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const outer = init.signal
  const onOuterAbort = () => controller.abort(outer?.reason)
  if (outer?.aborted) controller.abort(outer.reason)
  else outer?.addEventListener('abort', onOuterAbort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    return await fetch(input, { ...init, signal: controller.signal })
  } catch (error) {
    outer?.removeEventListener('abort', onOuterAbort)
    if (timedOut && !outer?.aborted) throw new TypeError('Load failed: the stream did not answer in time')
    throw error
  } finally {
    // Only the wait for headers is limited. The outer signal stays wired to the
    // body: the SDK cancels a superseded or stopped stream through it.
    clearTimeout(timer)
  }
}

/** A network drop we wait out rather than retry into: offline or in the background. */
const unreachable = (): boolean =>
  (!__APP_NATIVE__ && typeof navigator !== 'undefined' && navigator.onLine === false) ||
  (typeof document !== 'undefined' && document.visibilityState === 'hidden')

/** `work`, failing as a network error if it takes longer than `timeoutMs`. */
function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TypeError('Load failed: no answer in time')), timeoutMs)
  })
  return Promise.race([work, timedOut]).finally(() => clearTimeout(timer))
}

/** What the requests of a chat need from it. */
interface TurnRequestContext {
  /** The tab's id for the chat, not the database's. */
  chatId: string
  backend: ReturnType<typeof useChatTransport>
  isSubAgent?: boolean
  draftLocalDir?: string
  draftSshEnvironmentId?: string
  draftAdditionalSshEnvironmentIds?: string[]
  /** Model, mode and the like, sent with every message. */
  body: () => object
  /** The chat's database id; undefined until its first message has been sent. */
  dbChatId: () => number | undefined
  onChatId: (id: number) => void
  /** The turn the stream just opened belongs to. */
  onTurnId: (turnId: string) => void
  /** Asked for the running turn; there is none. */
  onNothingRunning: () => void
  /** Steps of a saved message, for a reply whose stream leaves them out. */
  loadParts: LoadParts
  onError: (error: Error) => void
  onFinish: (result: { isDisconnect: boolean; isAbort: boolean }) => void
}

/** Asks the SDK's resume for every step of the reply rather than the unsaved ones. */
const WHOLE_REPLY = { whole: true }

/**
 * One chat and its transport. The panel keeps the same one for as long as it is
 * mounted, so what changes is handed over through `follow`. A request takes what
 * it needs as it starts, before any `await`.
 */
function createTurnChat(id: string) {
  let context: TurnRequestContext
  const transport = new DefaultChatTransport({
    api: '/api/ai/chat',
    fetch: async (input, init) => {
      const { backend, dbChatId, onChatId, onTurnId, onNothingRunning } = context
      // Desktop target talks to the local server directly and must present the
      // startup token; on web these headers are empty (the tunnel agent stamps
      // the token on the desktop side).
      const headers = new Headers(init?.headers)
      for (const [key, value] of Object.entries(backend.authHeaders())) headers.set(key, value)
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const attaching = url.includes('/ai/chat/stream/')
      const response = attaching
        ? await fetchWithHeadersTimeout(input, { ...init, headers }, RESUME_HEADERS_TIMEOUT_MS)
        : await fetch(input, { ...init, headers })
      const chatIdHeader = response.headers.get('X-Chat-Id')
      if (chatIdHeader && dbChatId() === undefined) {
        const newChatId = Number.parseInt(chatIdHeader, 10)
        if (!Number.isNaN(newChatId) && newChatId > 0) onChatId(newChatId)
      }
      // Both the send POST and the turn-stream GET carry the turn they belong to.
      // Recording it here — one place, whichever request got us the stream — is
      // what makes "is this announced turn my own?" answerable by identity
      // instead of by guessing from status.
      const turnId = response.headers.get('X-Turn-Id')
      if (turnId) onTurnId(turnId)
      if (attaching && response.status === 204) onNothingRunning()
      return response
    },
    // Point the SDK's reconnect at the node's turn-stream endpoint (keyed by the
    // node-assigned chat id) instead of the default `${api}/${id}/stream`, which
    // the node does not implement. The node serves every turn there, including
    // turns *this* surface did not start, so the same path covers a dropped
    // tunnel AND attaching to a turn the desktop (or the phone) kicked off. On
    // web this resolves through the broker tunnel to the same node endpoint.
    //
    // `unsaved`: only the steps history does not have. A node from before that
    // ignores it and sends them all, which reads as it always did.
    prepareReconnectToStreamRequest: async ({ requestMetadata }) => {
      const { backend, dbChatId } = context
      const baseUrl = await backend.baseUrl()
      const query = requestMetadata === WHOLE_REPLY ? '' : '?unsaved=1'
      return { api: `${baseUrl}/ai/chat/stream/${dbChatId()}${query}` }
    },
    prepareSendMessagesRequest: async ({ messages, body }) => {
      const { chatId, backend, isSubAgent, dbChatId } = context
      // A model / mode pick made just before sending is saved on the server
      // first: an agent's chat runs on what is saved there.
      const savedChatId = dbChatId()
      if (savedChatId !== undefined) await turnSettingsSaved({ nodeId: backend.nodeId, chatId: savedChatId })
      const baseUrl = await backend.baseUrl()
      const { body: chatBody, draftLocalDir, draftSshEnvironmentId, draftAdditionalSshEnvironmentIds } = context
      const isNew = dbChatId() === undefined
      // Send only the current turn (from the last user message onward), not the
      // whole history. The server is the source of truth: it persists each turn and
      // reconstructs context itself — every provider (Operon's own "custom" agent
      // included) keeps its own session history and only reads the latest user
      // message. So resending the full array just wastes bandwidth (acutely over the mobile/
      // web broker tunnel). We keep messages from the last user message onward (not
      // strictly the last) so persistence still sees the user message and a
      // tool-approval continuation (assistant-last) still carries its turn.
      // NOTE: this assumes no provider needs the full transcript per turn — true
      // today (codex's full-history `stateless` threadMode is never enabled). If
      // that changes, source the transcript from dbHistory on the server instead.
      let turnStart = 0
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
          turnStart = i
          break
        }
      }
      const outboundMessages = messages
        .slice(turnStart)
        .map((message) => normalizeOutboundMessagePaths(message as UIMessage))
        .filter(Boolean) as UIMessage[]

      return {
        api: `${baseUrl}/ai/chat`,
        body: {
          ...chatBody(),
          // Per-call body (e.g. { asGoal: true }) overrides session defaults.
          ...(body ?? {}),
          chatId: dbChatId(),
          sshEnvironmentId: isNew ? draftSshEnvironmentId : undefined,
          localEnvironmentCwd: isNew ? draftLocalDir : undefined,
          additionalSshEnvironmentIds: isNew ? draftAdditionalSshEnvironmentIds : undefined,
          frontendChatId: chatId,
          messages: outboundMessages,
          tp: isSubAgent ? 'subagent' : undefined,
        },
      }
    },
  })
  const chat: ReplyChat = new ReplyChat({
    id,
    transport: {
      sendMessages: (options) => transport.sendMessages(options),
      reconnectToStream: async (options) => {
        const { loadParts } = context
        const stream = await transport.reconnectToStream(options)
        if (!stream) return null
        return chat.follow(stream, {
          loadParts,
          openWhole: () => transport.reconnectToStream({ ...options, metadata: WHOLE_REPLY }),
        })
      },
    },
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onError: (error) => context.onError(error),
    onFinish: (result) => context.onFinish(result),
  })
  return {
    chat,
    follow: (next: TurnRequestContext) => {
      context = next
    },
  }
}

export function useChatRuntime({
  chatId,
  refreshOnForeground = false,
  isSubAgent,
  dbChatId,
  providerId,
  selectedModelProviderId,
  selectedModelId,
  supportsDynamicSwitch,
  model,
  currentMode,
  planMode,
  forcedModeId,
  currentServiceTier,
  thinkingEffort,
  thinkingEffortValues,
  defaultThinkingEffort,
  currentWorkspaceId,
  draftSshEnvironmentId,
  draftAdditionalSshEnvironmentIds,
  draftLocalDir,
  autoRun,
  setTabChatId,
}: {
  chatId: string
  refreshOnForeground?: boolean
  isSubAgent?: boolean
  dbChatId?: number
  providerId?: string
  selectedModelProviderId?: string
  selectedModelId?: string
  /** Provider declares `features.dynamicSwitch` — see `canDynamicSwitch` below. */
  supportsDynamicSwitch?: boolean
  model: string
  currentMode: string
  planMode?: boolean
  /**
   * Mode this tab must run in regardless of the picker (spawned sub-agent tabs).
   *
   * Takes precedence over `currentMode` because that one is UI state which the
   * provider-config load overwrites with the provider default — a sub-agent tab
   * that raced that load would silently send the ask-before-everything mode and
   * then stall with nobody watching it.
   */
  forcedModeId?: string
  currentServiceTier: string
  thinkingEffort: string
  /** Effort levels valid for the selected model (capability-filtered). */
  /** Levels the selected model has; undefined when that isn't known yet, and the effort goes as it is. */
  thinkingEffortValues?: string[]
  defaultThinkingEffort?: string
  currentWorkspaceId: number | null
  draftLocalDir?: string
  draftAdditionalSshEnvironmentIds?: string[]
  draftSshEnvironmentId?: string
  autoRun?: boolean
  setTabChatId: (tabId: string, chatId: number) => void
}) {
  const api = useChatApi()
  // The machine this tab's chat lives on: stream, reconnect and cancel go there too.
  const backend = useChatTransport()
  const nodeId = backend.nodeId
  const [historyDbChatId, setHistoryDbChatId] = useState(dbChatId)
  const dbChatIdRef = useRef<number | undefined>(dbChatId)
  /** The id a new chat was just given, until the tab reports it as `dbChatId`. */
  const [assignedChatId, setAssignedChatId, resetAssignedChatId] = useResettableState<number>()

  // Turn bookkeeping, used by the attach rule further down.
  /** The turn whose stream this surface holds, from X-Turn-Id on the POST or GET that brought it. */
  const heldTurnRef = useRef<string | null>(null)
  /** The last turn the status stream announced that this surface tried to attach to (one try each). */
  const triedTurnRef = useRef<string | null>(null)
  /** The stream this surface held was cut off before the turn ended. */
  const lostTurnRef = useRef(false)
  /** The latest turn status the node reported for this chat. */
  const turnStatusRef = useRef<ChatTurnStatus | null>(null)
  /** Initial history has settled; attaching earlier would let that page land on the streamed reply. */
  const historyReadyRef = useRef(false)
  /** The page just loaded is current, so the first attach need not fetch it again. */
  const historyFreshRef = useRef(false)
  /** The last turn-stream GET answered 204: nothing is running. */
  const emptyAttachRef = useRef(false)
  /** `reconcile` below, for what is defined before it. */
  const reconcileRef = useRef(() => {})

  /**
   * Does the *node* have a turn running for this chat? `null` until the status stream
   * answers.
   *
   * Local `status` cannot answer this after a remount: `useChat` starts fresh at
   * 'ready' and only flips to 'streaming' once resume has reattached, so a chat
   * reopened mid-turn looks finished for a moment. Anything that keys off "the
   * turn is over" has to wait for this instead.
   */
  const [nodeTurnActive, setNodeTurnActive, resetNodeTurnActive] = useResettableState<boolean | null>(null)

  const [shownDbChatId, setShownDbChatId] = useState(dbChatId)
  if (shownDbChatId !== dbChatId) {
    setShownDbChatId(dbChatId)
    resetAssignedChatId(undefined)
    resetNodeTurnActive(null)
    // Not for the id a new chat gets with its first message: there is no history to load.
    if (dbChatId === undefined || historyDbChatId !== undefined) setHistoryDbChatId(dbChatId)
  }

  useEffect(() => {
    dbChatIdRef.current = dbChatId
  }, [dbChatId])

  // Reset only when the history request will actually re-run — it keys off
  // `historyDbChatId`, not `dbChatId`. Resetting on every `dbChatId` change
  // stranded brand-new chats: their id arrives from the first POST while
  // `historyDbChatId` deliberately stays undefined, so no history request
  // follows, `onHistoryLoaded` is never called again, and this stayed false
  // forever — ignoring every turn the node started (a delivered workflow
  // result, a peer window's turn) instead of attaching to it.
  useEffect(() => {
    historyReadyRef.current = false
  }, [historyDbChatId])

  // Clamp the thinking level to what the selected model actually supports, in
  // case the UI state is stale between a model switch and the reset effect in
  // ChatPanel. When the model has no effort levels (e.g. Haiku), send nothing.
  const normalizedThinkingLevel = (() => {
    if (!thinkingEffort) return undefined
    if (!thinkingEffortValues) return thinkingEffort
    return pickEffort(thinkingEffortValues, thinkingEffort, defaultThinkingEffort)
  })()

  const chatBodyRef = useLatest<Partial<VoiceDraft> & { skipSnapshot?: boolean; planMode?: boolean }>({
    providerId: selectedModelProviderId ?? providerId,
    modelId: model || undefined,
    modeId: forcedModeId || currentMode || undefined,
    ...(planMode !== undefined && { planMode }),
    serviceTier: currentServiceTier || undefined,
    thinkingLevel: normalizedThinkingLevel,
    workspaceId: currentWorkspaceId ?? undefined,
    ...(autoRun ? { skipSnapshot: true } : {}),
  })

  /** Gives a new chat its id: from the reply to its first message, a call, or a message left for later. */
  const assignChatId = useCallback(
    (id: number) => {
      dbChatIdRef.current = id
      setAssignedChatId(id)
      setTabChatId(chatId, id)
    },
    [chatId, setAssignedChatId, setTabChatId],
  )

  const [{ chat, follow }] = useState(() => createTurnChat(chatId))

  /**
   * When the turn currently on screen started, or null if none is ours to time.
   *
   * The existing events only record that a message was *sent*; nothing recorded
   * whether the agent got anywhere, which left success rate and turn duration
   * unanswerable. A turn we did not start (a resumed one, on a surface that
   * joined mid-stream) stays null so it cannot report a fabricated duration.
   */
  const turnStartedAtRef = useRef<number | null>(null)

  /**
   * Bumped by every request failure, the resume GET included. The retry below
   * keys off it because a failed resume leaves nothing else changed: the SDK
   * ignores a status write equal to the current one, so `status` stays 'error'
   * and `error` keeps the object of the original drop.
   */
  const [requestFailures, setRequestFailures] = useState(0)

  const trackTurnFinished = useCallback(
    (outcome: 'completed' | 'disconnected' | 'error' | 'stopped') => {
      const startedAt = turnStartedAtRef.current
      if (startedAt === null) return
      turnStartedAtRef.current = null
      trackEvent('agent_turn_finished', {
        outcome,
        provider_id: providerId,
        duration_ms: Math.round(performance.now() - startedAt),
      })
    },
    [providerId],
  )

  const {
    messages,
    status,
    error: chatError,
    sendMessage,
    stop: rawStop,
    setMessages,
    resumeStream,
    addToolApprovalResponse,
  } = useChat({ chat, throttle: 50 })
  useInsertionEffect(() => {
    follow({
      chatId,
      backend,
      isSubAgent,
      draftLocalDir,
      draftSshEnvironmentId,
      draftAdditionalSshEnvironmentIds,
      body: () => chatBodyRef.current,
      dbChatId: () => dbChatIdRef.current,
      onChatId: assignChatId,
      onTurnId: (turnId) => {
        heldTurnRef.current = turnId
      },
      onNothingRunning: () => {
        emptyAttachRef.current = true
      },
      loadParts: async (messageId, positions) => {
        const id = dbChatIdRef.current
        if (id === undefined) return []
        // Refused is as good as not there: the caller reads the whole reply from the stream instead.
        const found = await withTimeout(api.chatMessageParts(id, messageId, positions), LOAD_PARTS_TIMEOUT_MS).catch(
          (error: unknown) => {
            if (error instanceof ApiError) return []
            throw error
          },
        )
        const { parts } = await normalizeMessageAttachments(
          { id: messageId, role: 'assistant', parts: found.map(({ part }) => part) },
          api,
        )
        return found.map(({ position }, i) => ({ position, part: parts[i] }))
      },
      onError: (error) => {
        console.error('Chat error:', error)
        trackTurnFinished('error')
        setRequestFailures((count) => count + 1)
        // A dropped connection (fetch "Load failed" and friends) is not the turn
        // failing: it keeps running on the node, so this surface rejoins it.
        if (isNetworkError(error)) {
          lostTurnRef.current = true
          heldTurnRef.current = null
        }
      },
      onFinish: ({ isDisconnect, isAbort }) => {
        trackTurnFinished(isDisconnect || isAbort ? 'disconnected' : 'completed')
        if (isDisconnect) {
          lostTurnRef.current = true
          heldTurnRef.current = null
        }
      },
    })
  })

  // Start the clock when a turn we own begins. `submitted` is the first status
  // after send; a turn joined mid-stream never passes through it.
  useEffect(() => {
    if (status === 'submitted' && turnStartedAtRef.current === null) {
      turnStartedAtRef.current = performance.now()
    }
  }, [status])

  const statusRef = useLatest(status)
  const messagesRef = useLatest(messages)

  /** True from a Stop click until the node confirms the turn is fully persisted. */
  const [turnSettling, setTurnSettling] = useState(false)

  // The ONLY thing that should kill the node's generation is a deliberate Stop.
  // The node no longer ties a turn's life to the request that started it (other
  // surfaces attach to the same turn stream, and the requester itself can
  // re-attach), so a real stop must be signalled out-of-band. Everything else —
  // unmounting the panel (mobile back / tab switch), a network blip,
  // backgrounding, closing the window that sent the message — leaves the turn
  // running so it can be resumed or simply finishes on its own.
  const stop = useCallback(() => {
    trackTurnFinished('stopped')
    const id = dbChatIdRef.current
    if (id !== undefined) {
      // Stop cuts the local stream the instant it is clicked, but the node still
      // has to wind the turn down and write the partial reply. Until that write
      // lands, chat history is BEHIND what is on screen, so anything that
      // reconciles the transcript against the server in that window deletes the
      // reply the user just watched stream in (the steer sync in useTranscriptSync did
      // exactly that). `/ai/abort` only answers once the write has landed, so
      // awaiting it is what gives the flag its meaning; the timeout is a floor
      // under a request that never comes back (dropped tunnel), so the sync is
      // delayed rather than disabled for the rest of the chat.
      setTurnSettling(true)
      void Promise.race([
        api.aiAbort(id).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, ABORT_SETTLE_TIMEOUT_MS)),
      ]).finally(() => setTurnSettling(false))
    }
    return rawStop()
  }, [api, rawStop, trackTurnFinished])

  // ---- Following the chat's turn on the node ----
  //
  // The node runs every turn whoever is watching, and serves it to any surface
  // from GET /ai/chat/stream/:chatId: the steps of the reply history does not have
  // yet, then the rest, on one response. So this surface only decides WHEN to attach, by one rule that
  // covers every case — a turn a peer (or the node itself) started, our own
  // stream cut by a network drop, a chat reopened mid-turn:
  //
  //   attach once history is loaded and no stream is in flight here, when the
  //   node reports a turn this surface does not hold, or the stream this
  //   surface held was lost.
  //
  // Attaching is the same each time: refresh the history tail when the turn
  // may have brought messages this surface never saw (a peer's prompt), then
  // resume. `ReplyChat` joins the stream to the steps already here, reading the
  // ones saved meanwhile; a 204 means the turn is over and history has the reply.

  const reloadHistoryFromServer = useCallback(
    async (isCurrent: (current: UIMessage[]) => boolean) => {
      const id = dbChatIdRef.current
      if (id === undefined) return
      const reload = async () => {
        const result = await api.chatHistoryGet(id, { limit: TAIL_SYNC_SIZE })
        const normalized = await normalizeHistoryMessages(result?.messages ?? [], api)
        if (dbChatIdRef.current !== id) return
        // Merged rather than assigned: this runs on every reconnect, and reconnects
        // are routine on mobile (backgrounding, screen lock, network switches).
        // Assigning the page dropped whatever older messages the user had scrolled
        // up to load, which read as the app silently losing history.
        setMessages((current) => (isCurrent(current) ? mergeServerTail(current, normalized) : current))
      }
      await reload().catch((err: unknown) => console.error('[chat-turn] history refresh failed:', err))
    },
    [api, setMessages],
  )

  const attachingRef = useRef(false)
  // The SDK goes briefly idle between detaching the old reader and receiving
  // the new one. Keep the composer in its running state across that gap.
  const [replacingStream, setReplacingStream] = useState(false)
  /** Bumped per attach, so a superseded one cannot clear the flag of the one that replaced it. */
  const attachGenerationRef = useRef(0)
  /**
   * `force`: start over even if an attach is in flight. For a wake or a manual
   * retry, where the one in flight may be a request sent just before the app was
   * suspended that will never settle. A new `resumeStream()` aborts the SDK's
   * previous resume request, so the two do not race.
   */
  const attach = useCallback(
    async ({ refreshHistory, force = false }: { refreshHistory: boolean; force?: boolean }) => {
      if ((attachingRef.current && !force) || dbChatIdRef.current === undefined) return
      const generation = ++attachGenerationRef.current
      const isCurrent = () => generation === attachGenerationRef.current
      attachingRef.current = true
      lostTurnRef.current = false
      emptyAttachRef.current = false
      const catchUp = async () => {
        if (refreshHistory) await reloadHistoryFromServer(isCurrent)
        if (!isCurrent()) return
        await resumeStream()
        if (!isCurrent()) return
        // Nothing running: the turn ended while we were away, and its reply is saved.
        if (emptyAttachRef.current && !refreshHistory) await reloadHistoryFromServer(isCurrent)
      }
      await catchUp().catch((err: unknown) => console.error('[chat-turn] attach failed:', err))
      if (!isCurrent()) return
      attachingRef.current = false
      setReplacingStream(false)
      // The node may have moved on while we attached (a newer turn started).
      reconcileRef.current()
    },
    [resumeStream, reloadHistoryFromServer],
  )

  /** Apply the rule above to where things stand now. Safe to call any time. */
  const reconcile = useCallback(() => {
    if (!historyReadyRef.current || attachingRef.current) return
    if (dbChatIdRef.current === undefined) return
    const current = statusRef.current
    if (current === 'submitted' || current === 'streaming') return // decided once our stream settles
    // A dropped stream still on screen as an error retries on its own schedule (below).
    if (current === 'error' && lostTurnRef.current) return

    const turnStatus = turnStatusRef.current
    const nodeTurnId = turnStatus?.active ? turnStatus.turnId : null
    if (nodeTurnId && nodeTurnId !== heldTurnRef.current && nodeTurnId !== triedTurnRef.current) {
      triedTurnRef.current = nodeTurnId // one try per turn: a 204 must not loop
      void attach({ refreshHistory: !historyFreshRef.current })
      historyFreshRef.current = false
      return
    }
    if (lostTurnRef.current && !unreachable()) void attach({ refreshHistory: false })
  }, [attach, statusRef])
  useInsertionEffect(() => {
    reconcileRef.current = reconcile
  })

  // Our own stream settling is when a turn noticed meanwhile can be decided.
  useEffect(() => {
    reconcileRef.current()
  }, [status])

  /**
   * ChatPanel calls this once the initial history request settles: attaching
   * before it would let that page land on top of the streamed reply.
   */
  const onHistoryLoaded = useCallback(() => {
    historyReadyRef.current = true
    // A page that failed to load is no reason to skip refreshing before attach.
    historyFreshRef.current = messagesRef.current.length > 0 && turnStatusRef.current?.active === true
    // The transcript ends on a prompt with no reply: a turn may be running that
    // the status stream has not reported yet. Asking costs one request (204 if not).
    if (messagesRef.current.at(-1)?.role === 'user') lostTurnRef.current = true
    reconcileRef.current()
  }, [messagesRef])

  useEffect(() => {
    const id = dbChatId
    if (id === undefined || id <= 0) return
    turnStatusRef.current = null
    // Every chat's status arrives on ONE shared stream — this used to open an
    // SSE connection per conversation, and those are what exhausted the
    // renderer's 6-socket-per-origin budget. See `lib/chat-status-events.ts`.
    const unsubscribe = subscribeChatTurnStatus(nodeId ? { nodeId, chatId: id } : { chatId: id }, {
      onStatus: (event) => {
        turnStatusRef.current = event
        setNodeTurnActive(event.active === true)
        reconcileRef.current()
      },
      // The status stream never answered (offline, tunnel down): report "no turn" so
      // consumers fall back to local status instead of waiting forever. A drop
      // *after* an answer keeps it — losing the connection mid-turn is not
      // evidence the turn ended, and the shared stream reconnects with the truth.
      onError: () => setNodeTurnActive((prev) => (prev === null ? false : prev)),
    })
    return unsubscribe
  }, [dbChatId, nodeId, setNodeTurnActive])

  // A dropped stream shows as a network error. Retry with a short backoff (the
  // network is often not usable in the first second after a wake), bounded per
  // drop; offline or backgrounded, wait for the wake below instead. While these
  // attempts are pending the panel shows "Reconnecting…" rather than the raw
  // fetch message; a non-network error is left on screen.
  //
  // Each failed attempt schedules the next through `requestFailures`. The drop's
  // `status`/`chatError` cannot: a resume that fails before any stream arrives
  // leaves both exactly as they were, and keying off them alone ran one attempt
  // and then sat on "Reconnecting…" for good — typically after a wake, when the
  // first attempt lands before the network is back.
  const resumeAttemptsRef = useRef(0)
  /** The error whose automatic attempts are all used up. */
  const [reconnectGaveUpOn, setReconnectGaveUpOn] = useState<Error | null>(null)
  const networkDropped = status === 'error' && dbChatId !== undefined && isNetworkError(chatError)
  useEffect(() => {
    if (!networkDropped) {
      resumeAttemptsRef.current = 0
      return
    }
    if (unreachable()) return
    const attempt = resumeAttemptsRef.current
    if (attempt >= RESUME_RETRY_DELAYS_MS.length) {
      setReconnectGaveUpOn(chatError ?? null)
      return
    }
    // Counted when the attempt actually runs, so a re-render that clears the
    // timer doesn't burn an attempt that never happened.
    const timer = setTimeout(() => {
      resumeAttemptsRef.current = attempt + 1
      void attach({ refreshHistory: false })
    }, RESUME_RETRY_DELAYS_MS[attempt])
    return () => clearTimeout(timer)
  }, [networkDropped, chatError, requestFailures, attach])

  const networkDroppedRef = useLatest(networkDropped)
  /** Bumped on every wake, to restart the banner's clock below. */
  const [wakeCount, setWakeCount] = useState(0)

  // Back online / in front again: pick a lost stream up now. If this attempt
  // fails too, the backoff above takes over from attempt one.
  //
  // A drop still on screen counts even when `lostTurnRef` is already cleared:
  // an attempt that started just before the app was suspended cleared it, and
  // that attempt may never settle. Forcing replaces it.
  useEffect(() => {
    const resumeDropped = () => {
      const dropped = statusRef.current === 'error' && networkDroppedRef.current
      if (!lostTurnRef.current && !dropped) return
      resumeAttemptsRef.current = 0
      setReconnectGaveUpOn(null)
      setWakeCount((count) => count + 1)
      if (statusRef.current === 'error') void attach({ refreshHistory: false, force: true })
      else reconcileRef.current()
    }
    const onWake = () => {
      if (!unreachable()) resumeDropped()
    }
    let readVersion = 0
    const onReturn = (awayMs: number) => {
      // Native activation may precede the WebView's visibility update.
      if (lostTurnRef.current || networkDroppedRef.current) return resumeDropped()
      if (awayMs < MOBILE_REFRESH_AFTER_MS || !historyReadyRef.current || !dbChatId || turnSettling) return
      if (statusRef.current === 'streaming') {
        // A suspended WebView can keep a dead stream looking live indefinitely.
        // Detach only the SDK reader. The node keeps running until an explicit Stop.
        setReplacingStream(true)
        void rawStop()
        void attach({ refreshHistory: false, force: true })
        return
      }
      if (statusRef.current !== 'ready' || attachingRef.current) return
      // A peer can start AND finish a turn while we are away, so the fresh
      // status snapshot will still say idle. Never overwrite a newer send.
      readVersion += 1
      const request = readVersion
      const generation = attachGenerationRef.current
      const last = messagesRef.current.at(-1)
      void reloadHistoryFromServer(
        (current) =>
          request === readVersion &&
          generation === attachGenerationRef.current &&
          statusRef.current === 'ready' &&
          current.at(-1) === last,
      )
    }
    const unsubscribe = refreshOnForeground ? onAppForeground(onReturn) : undefined
    window.addEventListener('online', onWake)
    if (__APP_NATIVE__) window.addEventListener('operon:network-change', onWake)
    if (!refreshOnForeground) document.addEventListener('visibilitychange', onWake)
    return () => {
      readVersion += 1
      unsubscribe?.()
      window.removeEventListener('online', onWake)
      if (__APP_NATIVE__) window.removeEventListener('operon:network-change', onWake)
      if (!refreshOnForeground) document.removeEventListener('visibilitychange', onWake)
    }
  }, [
    attach,
    dbChatId,
    messagesRef,
    networkDroppedRef,
    rawStop,
    refreshOnForeground,
    reloadHistoryFromServer,
    statusRef,
    turnSettling,
  ])

  /** A network drop we are still trying to recover from. */
  const reconnecting = networkDropped && reconnectGaveUpOn !== chatError
  /** A network drop the automatic attempts could not recover; offer a manual retry. */
  const reconnectFailed = networkDropped && reconnectGaveUpOn === chatError

  // However it gets stuck, "Reconnecting…" ends: past the limit the panel offers
  // Retry. The clock runs only in front (restarted on each wake), since timers
  // held over a suspension can fire the moment the app comes back.
  const chatErrorRef = useLatest(chatError)
  useEffect(() => {
    if (!reconnecting || unreachable()) return
    const timer = setTimeout(() => {
      resumeAttemptsRef.current = RESUME_RETRY_DELAYS_MS.length
      setReconnectGaveUpOn(chatErrorRef.current ?? null)
    }, RECONNECT_BANNER_MAX_MS)
    const onHide = () => {
      if (document.visibilityState === 'hidden') clearTimeout(timer)
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [chatErrorRef, reconnecting, wakeCount])

  /** Manual retry after the automatic attempts gave up. */
  const retryReconnect = useCallback(() => {
    resumeAttemptsRef.current = 0
    setReconnectGaveUpOn(null)
    void attach({ refreshHistory: false, force: true })
  }, [attach])

  const isGenerating = replacingStream || status === 'submitted' || status === 'streaming'
  const lastMessage = messages[messages.length - 1]
  const hasStepStarted =
    status === 'streaming' &&
    lastMessage?.role === 'assistant' &&
    lastMessage.parts?.some((part) => part.type === 'step-start')
  // Driven by the provider's declared capability rather than a hardcoded id: every
  // provider implementing `dynamicSet` can take a model/mode change mid-turn, and
  // the engine applies it at the next turn boundary.
  const canDynamicSwitch = hasStepStarted && supportsDynamicSwitch === true

  return {
    historyDbChatId,
    dbChatIdRef,
    /** The saved chat's id, known from the moment the first send is answered. */
    liveChatId: dbChatId ?? assignedChatId,
    assignChatId,
    chatBodyRef,
    messages,
    status,
    chatError,
    reconnecting,
    reconnectFailed,
    retryReconnect,
    sendMessage,
    stop,
    setMessages,
    addToolApprovalResponse,
    onHistoryLoaded,
    nodeTurnActive,
    isGenerating,
    turnSettling,
    lastMessage,
    hasStepStarted,
    canDynamicSwitch,
    selectedModelId,
  }
}

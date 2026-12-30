import { parseWslPath } from '../../local-cli.js'
import { claudeLauncher } from './launcher.js'
import { SessionIdEvents } from '../../session-id.js'
import type {
  HookCallback,
  Options,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  Query,
  McpServerStatus,
  SDKMessage,
  SDKRateLimitEvent,
  SDKSystemMessage,
  SDKUserMessage,
  SlashCommand,
} from '@anthropic-ai/claude-agent-sdk'
import { deleteSession, query } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import type {
  AgentInput,
  AgentSession,
  DetailedContextUsage,
  McpControl,
  McpServerInfo,
  PermissionDecision,
  RuntimeBackgroundEvent,
  SendOptions,
  SessionCloseReason,
  SessionOptions,
  SessionPatch,
  SessionPatchApplied,
  RuntimeStreamPart,
  RuntimeToolHook,
  SlashCommandItem,
  TaskControl,
} from '../../types.js'
import type { ModelMessage } from 'ai'
import { toUserMessages, inputText } from '../../utils/agent-input.js'
import { RuntimeInjectionUnavailableError, type InjectOptions } from '../../types.js'
import { readStreamAsAsyncIterable } from '../../utils/read-stream.js'
import { PersistentInputQueue } from '../../utils/persistent-input-queue.js'
import { STOPPED_EXECUTION_WAIT_MS, settledWithin } from '../../utils/settled-within.js'
import { coordinationTools } from '../../utils/coordination-tools.js'
import { buildClaudeRuntimeSettings } from './config.js'
import type { RuntimeContext } from '../../context.js'
import { convertToClaudeMessages } from './message-mapper.js'
import { ClaudeTextStreamBuilder } from './text-stream-builder.js'
import { ClaudeTaskTracker, isTaskMessage } from './task-tracker.js'
import { applyClaudeUsagePush, peekClaudeAccountUsage } from './usage-probe.js'
import type { ClaudeRuntimeSettings, PendingApproval } from './types.js'
import { CLAUDE_DONT_ASK_AGAIN, claudeApprovalOptions } from './approval-options.js'
import { chooseApprovalOption } from '../../approval-options.js'
import { createRuntimeLogger } from '../../logger.js'
import { logProviderRaw } from '../../provider-raw-log.js'
import { SIDE_CHAT_BOUNDARY_PROMPT } from '../../side-chat-prompt.js'

const MCP_READY_TIMEOUT_MS = 15_000
const MCP_STATUS_POLL_INTERVAL_MS = 200

function isAbortError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const candidate = error as { name?: unknown; code?: unknown }
    if (candidate.name === 'AbortError') return true
    if (typeof candidate.code === 'string' && candidate.code.toUpperCase() === 'ABORT_ERR') return true
  }
  return false
}

/** On the SDK's query object but missing from its typings. */
interface QueuedMessageControls {
  /** False once the CLI has taken the message in. */
  cancelAsyncMessage(uuid: string): Promise<boolean>
  /**
   * Makes the running turn give way to a queued message: the CLI moves what the turn
   * waits on to the background, or aborts the turn (an `error_during_execution` result).
   */
  sendQueuedNow(uuid: string): Promise<string | undefined>
}

/**
 * `cancelQueued` exists at runtime (control protocol capability
 * `interrupt_cancel_queued_v1`) but is not on `Query['interrupt']`'s declared type.
 */
type InterruptCancellingQueued = (options: { cancelQueued: true }) => Promise<{ still_queued?: string[] } | undefined>

// ---------------------------------------------------------------------------
// Per-turn state — created for each stream() call, replaced on next turn
// ---------------------------------------------------------------------------

interface TurnState {
  builder: ClaudeTextStreamBuilder
  controller: ReadableStreamDefaultController<import('../../types.js').RuntimeStreamPart>
  done: () => void
  /** Resolves once this turn's stream has closed. */
  finished: Promise<void>
  /** `abort()` was called; its final result is on the way. */
  aborted?: boolean
  /** Started by the agent itself (see `openBackgroundTurn`), not by a `stream()` call. */
  background?: { finished: Promise<void> }
}

// ---------------------------------------------------------------------------
// buildQueryOptions
// ---------------------------------------------------------------------------

function buildQueryOptions(
  settings: ClaudeRuntimeSettings,
  abortController: AbortController,
  canUseTool: Options['canUseTool'],
  forkSession = false,
): Options {
  return {
    model: settings.modelId,
    abortController,
    cwd: settings.cwd,
    additionalDirectories: settings.additionalDirectories,
    resume: settings.resume,
    // With `resume`, branches the conversation into a new session id instead of
    // continuing the resumed one — the parent is left untouched. Only ever set
    // on a side chat's first turn; see `ensureWarmQuery`.
    forkSession,
    permissionMode: settings.permissionMode,
    effort: settings.thinkingLevel,
    // Fast mode lives in the settings (flag) layer, not as a top-level option.
    // Unspecified respects user settings; an explicit off survives query restarts.
    settings: settings.fastMode !== undefined ? { fastMode: settings.fastMode } : undefined,
    ...claudeLauncher(settings.pathToClaudeCodeExecutable, settings.cwd),
    settingSources: settings.settingSources,
    includePartialMessages: settings.includePartialMessages,
    persistSession: settings.persistSession,
    enableFileCheckpointing: settings.enableFileCheckpointing,
    allowDangerouslySkipPermissions: settings.allowDangerouslySkipPermissions,
    allowedTools: settings.allowedTools,
    ...(settings.coordinationOnly ? { tools: coordinationTools(settings.allowFileTools), strictMcpConfig: true } : {}),
    // A running sub-agent's card shows what it is doing; the summary is a cheap
    // fork on the sub-agent's own prompt cache, roughly every 30s.
    agentProgressSummaries: true,
    // After each turn the CLI predicts the user's next prompt (the grey hint the
    // Claude apps show in an empty composer). It rides on the turn's prompt cache,
    // so it is nearly free; it arrives after `result` — see runMessageLoop.
    promptSuggestions: true,
    disallowedTools: settings.disallowedTools,
    mcpServers: settings.mcpServers,
    env: settings.env,
    systemPrompt: settings.systemPrompt,
    extraArgs: settings.extraArgs,
    canUseTool,
    hooks: settings.toolHook && toolHooks(settings.toolHook),
  }
}

/** Runs beside the user's own hooks, and before the permission prompt. */
export function toolHooks(hook: RuntimeToolHook): Options['hooks'] {
  const after: HookCallback = async (input) => {
    if (input.hook_event_name === 'PostToolUse') hook.after(input.tool_use_id, input.tool_response)
    else if (input.hook_event_name === 'PostToolUseFailure') hook.after(input.tool_use_id)
    return {}
  }
  return {
    PreToolUse: [
      {
        hooks: [
          async (input) => {
            if (input.hook_event_name === 'PreToolUse') {
              await hook.before({ id: input.tool_use_id, name: input.tool_name, input: input.tool_input })
            }
            return {}
          },
        ],
      },
    ],
    PostToolUse: [{ hooks: [after] }],
    PostToolUseFailure: [{ hooks: [after] }],
  }
}

// ---------------------------------------------------------------------------
// ClaudeRuntimeSession — warm-session model (single query across turns)
// ---------------------------------------------------------------------------

/** What only Claude Code sessions offer. */
export interface ClaudeSessionNative {
  mcp: McpControl
  tasks: TaskControl
}

export class ClaudeRuntimeSession implements AgentSession<ClaudeSessionNative> {
  private readonly logger = createRuntimeLogger('claude-runtime')
  private readonly settings: ClaudeRuntimeSettings
  private currentModelId: string
  private currentModeId: string
  private currentThinkingLevel: string
  private readonly sessionIds = new SessionIdEvents()
  readonly onSessionId = this.sessionIds.subscribe
  private sessionId: string | undefined

  // Warm session state — lives across all turns
  private activeQuery: Query | null = null
  private inputQueue: PersistentInputQueue<SDKUserMessage> | null = null
  private abortController: AbortController | null = null
  private messageLoopPromise: Promise<void> | null = null
  private messageLoopDead = false
  private mcpReadyPromise: Promise<void> | null = null

  // Per-turn state — swapped on each stream() call
  private turn: TurnState | null = null
  /**
   * Messages added with `inject` that the CLI has not taken in yet, by the uuid
   * they were sent with. `replay-user-messages` makes the CLI echo each one back
   * (`isReplay`) at the moment it enters the conversation — that echo is where
   * the message goes in the stream.
   */
  private readonly pendingFollowups = new Set<string>()
  private pendingInjections = new Map<string, { id: string; text: string }>()

  private readonly pendingApprovals = new Map<string, PendingApproval>()

  // Between-turn output (the task list, replies the agent starts itself)
  private backgroundListener: ((event: RuntimeBackgroundEvent) => void) | null = null
  private readonly tasks = new ClaudeTaskTracker((tasks) => this.backgroundListener?.({ type: 'tasks', tasks }))
  private cachedInitData: Record<string, unknown> | null = null

  // Side chat state. `boundaryPending` is true only until the branch's first
  // user message carries the boundary marker — see `stream()`.
  private boundaryPending: boolean

  constructor(
    params: SessionOptions,
    private readonly ctx: RuntimeContext,
  ) {
    this.settings = buildClaudeRuntimeSettings(params, ctx)
    this.currentModelId = this.settings.modelId
    this.currentModeId = this.settings.permissionMode
    this.currentThinkingLevel = this.settings.thinkingLevel
    this.sessionId = this.settings.resume
    // A side chat that already has a session id forked on an earlier turn; only
    // a branch that has not run yet still owes its boundary marker.
    this.boundaryPending = this.settings.forkFrom != null && !this.settings.resume
    this.logger.info(
      `Runtime settings entrypoint env=${this.settings.env?.CLAUDE_CODE_ENTRYPOINT ?? '<unset>'}, process env=${process.env.CLAUDE_CODE_ENTRYPOINT ?? '<unset>'}, cwd=${this.settings.cwd}`,
    )
  }

  // -----------------------------------------------------------------------
  // Warm query lifecycle
  // -----------------------------------------------------------------------

  private ensureWarmQuery(): void {
    if (this.activeQuery && !this.messageLoopDead) return

    this.inputQueue = new PersistentInputQueue<SDKUserMessage>()
    // Whatever the last CLI process never took in died with it.
    this.pendingInjections.clear()
    this.pendingFollowups.clear()
    this.abortController = new AbortController()

    // A side chat branches off its parent exactly once: while it has no session
    // id of its own, resume the parent *and* fork. The CLI reports the branch's
    // new id on the init message, and from the next warm query on this resumes
    // that id like any other conversation — so a dropped CLI process reconnects
    // to the branch rather than forking the parent a second time.
    const forkingNow = !this.sessionId && this.settings.forkFrom != null
    const resume = forkingNow ? this.settings.forkFrom!.from : this.sessionId

    const queryOptions = buildQueryOptions(
      {
        ...this.settings,
        modelId: this.currentModelId,
        permissionMode: this.currentModeId as PermissionMode,
        thinkingLevel: this.currentThinkingLevel as ClaudeRuntimeSettings['thinkingLevel'],
        resume,
      },
      this.abortController,
      async (toolName, input, context) =>
        new Promise<PermissionResult>((resolve) => {
          const toolCallId = context.toolUseID
          const { signal: _signal, ...rawContext } = context
          logProviderRaw('claude', { dir: 'request', method: 'canUseTool', toolName, input, context: rawContext })
          const suggestions = context.suggestions as PermissionUpdate[] | undefined
          const options = claudeApprovalOptions(suggestions, '.claude')
          this.pendingApprovals.set(toolCallId, { toolCallId, toolName, input, suggestions, options, resolve })
          this.turn?.builder.queueApprovalRequest(toolCallId, toolName, input, context.agentID ?? null, options)
        }),
      forkingNow,
    )

    this.logger.info(
      `SDK query options entrypoint env=${queryOptions.env?.CLAUDE_CODE_ENTRYPOINT ?? '<unset>'}, resume=${resume ?? '<new>'}${forkingNow ? ' (fork)' : ''}`,
    )

    const response = query({
      prompt: this.inputQueue,
      options: queryOptions,
    })
    this.activeQuery = response
    this.messageLoopDead = false
    this.logger.info(
      forkingNow
        ? `Warm query created (forking ${resume} for a side chat)`
        : `Warm query created${resume ? ` (resume ${resume})` : ''}`,
    )

    this.messageLoopPromise = this.runMessageLoop()
    this.mcpReadyPromise = this.waitForMcpReady(response)
  }

  private async waitForMcpReady(activeQuery: Query, timeoutMs = MCP_READY_TIMEOUT_MS): Promise<void> {
    let cancelled = false
    let lastStatuses: McpServerStatus[] = []
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined

    const readinessProbe = async (): Promise<void> => {
      await activeQuery.initializationResult()

      while (!cancelled) {
        const statuses = await activeQuery.mcpServerStatus()
        if (cancelled) return

        lastStatuses = statuses
        const pendingServers = statuses.filter((server) => server.status === 'pending')
        if (pendingServers.length === 0) {
          const summary =
            statuses.length > 0
              ? statuses.map((server) => `${server.name}=${server.status}`).join(', ')
              : 'none configured'
          this.logger.info(`MCP ready: ${summary}`)
          return
        }

        await new Promise<void>((resolve) => {
          setTimeout(resolve, MCP_STATUS_POLL_INTERVAL_MS)
        })
      }
    }

    const timeout = new Promise<'timeout'>((resolve) => {
      timeoutHandle = setTimeout(() => resolve('timeout'), timeoutMs)
    })

    try {
      const outcome = await Promise.race([readinessProbe().then(() => 'ready' as const), timeout])
      if (outcome === 'timeout') {
        cancelled = true
        const pendingNames = lastStatuses.filter((server) => server.status === 'pending').map((server) => server.name)
        const detail = pendingNames.length > 0 ? ` (${pendingNames.join(', ')})` : ''
        this.logger.warn(`MCP still pending after ${timeoutMs}ms${detail}; proceeding`)
      }
    } catch (error) {
      cancelled = true
      this.logger.warn(
        `MCP readiness probe failed: ${error instanceof Error ? error.message : String(error)}; proceeding`,
      )
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle)
    }
  }

  // -----------------------------------------------------------------------
  // Background message loop — reads from query, routes to current turn
  // -----------------------------------------------------------------------

  private async runMessageLoop(): Promise<void> {
    try {
      for await (const message of this.activeQuery as AsyncIterable<SDKMessage>) {
        logProviderRaw('claude', message)

        // Quota moved. The event carries a full `unifiedWindows` snapshot (not
        // just the window `rateLimitType` names), so it both updates the shared
        // account snapshot the polling endpoint serves and goes straight to the
        // client — a push lands the moment usage steps 1%, where the poll is a
        // periodic sweep. Polling stays for what a push cannot see: spend by
        // other clients, and windows resetting while this app sends nothing.
        if (message.type === 'rate_limit_event') {
          this.handleRateLimitEvent(message)
          continue
        }

        // Comes after the turn's `result`, when its stream is already closed.
        if (message.type === 'prompt_suggestion') {
          const text = message.suggestion.trim()
          if (text) this.backgroundListener?.({ type: 'prompt-suggestion', text })
          continue
        }

        // Every message, sub-agents' included: a task's command and output ride
        // on the tool calls around it.
        this.tasks.observeToolBlocks(message)
        if (isTaskMessage(message)) {
          this.tasks.handle(message)
          continue
        }

        // A sub-agent's step belongs to the card of the Agent call that spawned
        // it. A background agent outlives the turn that launched it, so its steps
        // arrive between turns or inside a later turn whose message has no such
        // card — feeding them to that turn would hang them off nothing. The card
        // reads those from the sub-agent's transcript instead.
        if (
          (message.type === 'assistant' || message.type === 'user' || message.type === 'stream_event') &&
          message.parent_tool_use_id &&
          !this.turn?.builder.hasTool(message.parent_tool_use_id)
        ) {
          continue
        }

        // The agent is replying without having been asked: Claude Code answers a
        // background agent that just finished. Open a turn for it so the reply is
        // not lost.
        // An injected message the CLI only took in after the turn ended (nothing to
        // break into, so it starts the next one) opens that turn too: it is the
        // first thing in it.
        if (
          !this.turn &&
          this.backgroundListener &&
          (message.type === 'assistant' || message.type === 'stream_event' || this.pendingInjectionOf(message))
        ) {
          this.openBackgroundTurn()
        }

        const turn = this.turn
        if (!turn) {
          // Messages arriving without an active turn (e.g. system:init before
          // user message is enqueued). Handle system messages directly.
          if (message.type === 'system') {
            this.handleSystemInit(message as SDKSystemMessage)
          }
          continue
        }

        if (message.type === 'stream_event') {
          turn.builder.handleStreamEvent(message, false)
          continue
        }

        if (message.type === 'assistant') {
          turn.builder.handleAssistantMessage(message, false)
          continue
        }

        if (message.type === 'user') {
          const injected = this.pendingInjectionOf(message)
          if (injected) {
            this.pendingInjections.delete(injected.uuid)
            this.pendingFollowups.delete(injected.uuid)
            turn.builder.handleInjectedInput(injected.id, injected.text)
            continue
          }
          turn.builder.handleUserMessage(message)
          continue
        }

        if (message.type === 'system') {
          this.handleSystemInit(message as SDKSystemMessage, turn.builder)
          continue
        }

        if (message.type === 'result') {
          this.sessionId = message.session_id
          this.sessionIds.emit(this.sessionId)
          this.logger.info(`Turn result received (session ${this.sessionId})`)

          turn.builder.handleResult(message, false, this.pendingFollowups.size === 0)
          if (this.pendingFollowups.size > 0) continue
          turn.controller.close()
          turn.done()
          this.turn = null
          // Don't break — keep the loop alive for the next turn
          continue
        }
      }
    } catch (error) {
      if (!isAbortError(error)) {
        this.logger.error(`Message loop failed: ${error instanceof Error ? error.message : String(error)}`)
        this.turn?.builder.emitError(error)
        this.turn?.controller.close()
        this.turn?.done()
        this.turn = null
      } else {
        this.logger.info('Message loop aborted')
        // On abort during active turn, close the stream cleanly
        if (this.turn) {
          this.turn.controller.close()
          this.turn.done()
          this.turn = null
        }
      }
    } finally {
      this.messageLoopDead = true
    }
  }

  /** The `inject` call this message is the CLI's echo of, if any. */
  private pendingInjectionOf(message: SDKMessage): { uuid: string; id: string; text: string } | undefined {
    if (message.type !== 'user' || !('isReplay' in message) || !message.isReplay || !message.uuid) return undefined
    const pending = this.pendingInjections.get(message.uuid)
    return pending ? { uuid: message.uuid, ...pending } : undefined
  }

  onBackground(listener: (event: RuntimeBackgroundEvent) => void): () => void {
    this.backgroundListener = listener
    return () => {
      if (this.backgroundListener === listener) this.backgroundListener = null
    }
  }

  /**
   * Give a reply the agent started on its own a turn of its own, handed to the
   * background listener as a stream. It closes on the reply's `result` like any
   * other turn; `stream()` waits for that before starting the user's.
   */
  private openBackgroundTurn(): void {
    const listener = this.backgroundListener
    if (!listener) return
    let turnDone!: () => void
    const finished = new Promise<void>((resolve) => {
      turnDone = resolve
    })
    const partsStream = new ReadableStream<import('../../types.js').RuntimeStreamPart>({
      start: (controller) => {
        const builder = new ClaudeTextStreamBuilder({
          controller,
          modelId: this.currentModelId,
          requestBody: { prompt: '' },
          warnings: [],
          getSessionId: () => this.sessionId,
        })
        builder.emitStart()
        this.turn = { builder, controller, done: turnDone, finished, background: { finished } }
      },
    })
    this.logger.info('Agent started a turn on its own; routing it to the background listener')
    listener({ type: 'turn', parts: readStreamAsAsyncIterable(partsStream) })
  }

  /**
   * Record pushed quota and, when a turn is streaming, hand it to the client.
   *
   * The snapshot update is unconditional because quota is account-scoped — it
   * is worth keeping even when this event arrives between turns and there is no
   * stream to put it on.
   */
  private handleRateLimitEvent(message: SDKRateLimitEvent): void {
    if (!applyClaudeUsagePush(this.ctx, message.rate_limit_info)) return
    const usage = peekClaudeAccountUsage(this.ctx)
    if (usage) this.turn?.builder.emitRateLimits(usage)
  }

  private handleSystemInit(message: SDKSystemMessage, builder?: ClaudeTextStreamBuilder): void {
    // Use the provided builder (if in a turn) or handle session-level data directly
    if (builder) {
      const systemInfo = builder.handleSystemMessage(message)
      if (systemInfo?.sessionId) {
        this.sessionId = systemInfo.sessionId
        this.sessionIds.emit(this.sessionId)
        this.logger.info(`Session ID updated to ${systemInfo.sessionId}`)
      }
      if (systemInfo?.initData) this.cachedInitData = systemInfo.initData
    } else {
      // Minimal handling outside a turn — just capture session ID and init data
      if (message.subtype === 'init') {
        if (message.session_id) {
          this.sessionId = message.session_id
          this.sessionIds.emit(this.sessionId)
          this.logger.info(`Session ID updated to ${message.session_id} (pre-turn)`)
        }
        this.cachedInitData = {
          session_id: message.session_id,
          slash_commands: message.slash_commands ?? [],
          skills: message.skills ?? [],
          tools: message.tools ?? [],
          mcp_servers: message.mcp_servers ?? [],
          model: message.model,
          agents: message.agents,
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // stream() — enqueues a user message and returns the output for one turn
  // -----------------------------------------------------------------------

  send(input: AgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart> {
    return this.runTurn(toUserMessages(input), options?.signal)
  }

  private async *runTurn(messages: ModelMessage[], signal: AbortSignal | undefined) {
    this.logger.info(`Starting stream with model ${this.currentModelId} in mode ${this.currentModeId}`)

    // The agent may be mid-way through a reply it started itself. The CLI answers
    // one input at a time anyway, so let that reply finish on its own stream
    // rather than having its tail land in this one.
    const backgroundTurn = this.turn?.background
    if (backgroundTurn) await backgroundTurn.finished

    // A stopped turn still owns `this.turn` until its final result arrives; taking
    // the slot sooner would let that result close the new turn.
    const stopping = this.turn
    if (
      stopping?.aborted &&
      !(await settledWithin(stopping.finished, STOPPED_EXECUTION_WAIT_MS)) &&
      this.turn === stopping
    ) {
      this.logger.warn('Stopped turn did not finish in time; closing it')
      stopping.controller.close()
      stopping.done()
      this.turn = null
    }

    const converted = convertToClaudeMessages(messages)
    const warnings = (converted.warnings ?? []).map((message) => ({ type: 'other' as const, message }))

    // Promise that resolves when this turn's result is received
    let turnDone!: () => void
    const turnFinished = new Promise<void>((resolve) => {
      turnDone = resolve
    })

    const partsStream = new ReadableStream({
      start: (controller) => {
        const builder = new ClaudeTextStreamBuilder({
          controller,
          modelId: this.currentModelId,
          requestBody: { prompt: converted.messagesPrompt },
          warnings,
          getSessionId: () => this.sessionId,
        })
        builder.emitStart()

        // Install per-turn state so the message loop routes output here
        this.turn = { builder, controller, done: turnDone, finished: turnFinished }

        // Connect external abort signal
        if (signal) {
          signal.addEventListener('abort', () => this.abort(), { once: true })
        }

        // Ensure the warm query is alive
        this.ensureWarmQuery()

        const activeQuery = this.activeQuery
        const inputQueue = this.inputQueue

        void (async () => {
          await this.mcpReadyPromise

          if (
            !activeQuery ||
            !inputQueue ||
            this.activeQuery !== activeQuery ||
            this.inputQueue !== inputQueue ||
            this.messageLoopDead
          ) {
            if (this.turn?.builder === builder) {
              controller.close()
              turnDone()
              this.turn = null
            }
            return
          }

          // Build the user message only after the query's MCP list is stable.
          const body: SDKUserMessage['message']['content'] =
            converted.streamingContentParts.length > 0
              ? converted.streamingContentParts
              : [{ type: 'text', text: converted.messagesPrompt }]

          // A side chat's first message opens with the boundary marker: the fork
          // carries the parent's whole transcript, and without this the model
          // reads it as its own unfinished task. Claude Code has no API for
          // appending a standalone item to a session's history, so it rides at
          // the head of the first user message — which puts it in the same place
          // relative to the inherited history, after the cached prefix the fork
          // shares with its parent.
          let content = body
          if (this.boundaryPending) {
            this.boundaryPending = false
            content =
              typeof body === 'string'
                ? `${SIDE_CHAT_BOUNDARY_PROMPT}\n\n${body}`
                : [{ type: 'text', text: SIDE_CHAT_BOUNDARY_PROMPT }, ...body]
          }

          inputQueue.enqueue({
            type: 'user',
            message: { role: 'user', content },
            parent_tool_use_id: null,
            session_id: this.sessionId ?? '',
          })
        })().catch((error: unknown) => {
          builder.emitError(error)
          controller.close()
          turnDone()
          if (this.turn?.builder === builder) this.turn = null
        })
      },
    })

    // Yield parts from the ReadableStream. The stream closes when the
    // message loop receives a result for this turn.
    yield* readStreamAsAsyncIterable(partsStream)

    // Wait for cleanup to complete (guards against stream reader finishing
    // before the controller.close() call propagates)
    await turnFinished
  }

  // -----------------------------------------------------------------------
  // abort — interrupts the current turn but keeps the warm session alive
  // -----------------------------------------------------------------------

  abort(): void {
    this.logger.info('Abort requested (interrupt)')
    if (this.turn) this.turn.aborted = true
    const hadFollowups = this.pendingFollowups.size > 0
    this.pendingFollowups.clear()
    this.pendingInjections.clear()
    void this.interruptCancellingQueued(hadFollowups).catch(() => {})
  }

  /** Stops the generation and whatever input is queued behind it; cli.js stays alive. */
  private async interruptCancellingQueued(hadFollowups: boolean): Promise<void> {
    const activeQuery = this.activeQuery
    if (!activeQuery) return
    const interrupt = activeQuery.interrupt as unknown as InterruptCancellingQueued
    const receipt = await interrupt.call(activeQuery, { cancelQueued: true })
    if (hadFollowups && (!receipt || receipt.still_queued?.length)) {
      this.logger.warn('CLI did not confirm cancelling queued followups; they may still run')
    }
  }

  // -----------------------------------------------------------------------
  // dispose — tears down the entire warm session
  // -----------------------------------------------------------------------

  async close(reason: SessionCloseReason = 'discard'): Promise<void> {
    this.logger.info('Disposing warm session')
    this.inputQueue?.close()
    this.inputQueue = null
    this.abortController?.abort()
    this.abortController = null
    void this.activeQuery?.interrupt().catch(() => {})
    this.activeQuery = null
    this.pendingApprovals.clear()
    if (this.turn) {
      this.turn.controller.close()
      this.turn.done()
      this.turn = null
    }
    await this.messageLoopPromise?.catch(() => {})
    this.messageLoopPromise = null
    this.mcpReadyPromise = null
    // A 'rebuild' is the same conversation getting a fresh warm query (e.g. its
    // MCP map changed), so the fork has to outlive it — the new query
    // resumes it by id.
    if (reason === 'discard') await this.discardEphemeralFork()
  }

  /**
   * Delete the branch a side chat forked for itself.
   *
   * Codex's forks are ephemeral by construction — they never touch disk — but
   * Claude Code's are ordinary session files, so an abandoned side chat would
   * leave one in the projects dir and in the `/resume` picker forever. Disposal
   * is where a side chat ends (the chat row goes with it), so this is the last
   * chance to clean up.
   *
   * The id compared against is the parent's, so this can only ever delete a
   * branch this session forked, never the conversation it came from.
   */
  private async discardEphemeralFork(): Promise<void> {
    const source = this.settings.forkFrom
    if (!source || source.ephemeral === false) return
    // The SDK's deleteSession uses the host's ~/.claude. It cannot safely
    // remove a file owned by the CLI inside another distribution.
    if (parseWslPath(this.settings.pathToClaudeCodeExecutable)) return
    const forkedId = this.sessionId
    if (!forkedId || forkedId === source.from) return
    this.sessionId = undefined
    try {
      await deleteSession(forkedId, { dir: this.settings.cwd })
      this.logger.info(`Deleted side chat fork ${forkedId}`)
    } catch (error) {
      this.logger.warn(`Failed to delete side chat fork ${forkedId}: ${String(error)}`)
    }
  }

  // -----------------------------------------------------------------------
  // Permission handling
  // -----------------------------------------------------------------------

  respond(approvalId: string, decision: PermissionDecision): boolean {
    const pending = this.pendingApprovals.get(approvalId)
    if (!pending) return false
    this.pendingApprovals.delete(approvalId)

    // The CLI applies its own suggestions as the "don't ask again"; telling it
    // which answer this was keeps its record of who allowed what right.
    const option = chooseApprovalOption(pending.options, decision)
    if (decision.type === 'deny') {
      pending.resolve({
        behavior: 'deny',
        message: decision.reason ?? 'Permission denied by user',
        toolUseID: pending.toolCallId,
        decisionClassification: 'user_reject',
      })
      return true
    }
    const lasting = option?.id === CLAUDE_DONT_ASK_AGAIN
    pending.resolve({
      behavior: 'allow',
      updatedInput: decision.updatedInput ?? pending.input,
      toolUseID: pending.toolCallId,
      ...(lasting ? { updatedPermissions: pending.suggestions ?? [] } : {}),
      decisionClassification: lasting ? 'user_permanent' : 'user_temporary',
    })
    return true
  }

  // -----------------------------------------------------------------------
  // Inject — enqueue a follow-up message into the current turn
  // -----------------------------------------------------------------------

  async steer(content: AgentInput, options?: InjectOptions) {
    await this.deliverInput(content, options, 'next')
    return { delivery: 'accepted' as const, mode: 'steer' as const, ...(options?.id ? { id: options.id } : {}) }
  }

  async followup(content: AgentInput, options?: InjectOptions) {
    await this.deliverInput(content, options, 'later')
    return { delivery: 'accepted' as const, mode: 'followup' as const, ...(options?.id ? { id: options.id } : {}) }
  }

  async inject(content: string, options?: InjectOptions): Promise<void> {
    await this.steer(content, options)
  }

  /** The uuid a steer went out with, while the CLI has not read it. */
  private waitingSteer(id: string): string | undefined {
    for (const [uuid, pending] of this.pendingInjections) {
      if (pending.id === id) return uuid
    }
    return undefined
  }

  private queuedMessages(): QueuedMessageControls {
    return this.liveQuery() as unknown as QueuedMessageControls
  }

  async withdrawSteer(id: string): Promise<boolean> {
    const uuid = this.waitingSteer(id)
    // In `pendingFollowups` the stream is being held open for it: it is on its way in.
    if (!uuid || this.pendingFollowups.has(uuid)) return false
    if (!(await this.queuedMessages().cancelAsyncMessage(uuid))) return false
    this.pendingInjections.delete(uuid)
    return true
  }

  async sendSteerNow(id: string): Promise<boolean> {
    const uuid = this.waitingSteer(id)
    if (!uuid) return false
    if (this.pendingFollowups.has(uuid)) return true
    // The interrupted turn ends with a result of its own. Holding the stream open until
    // the CLI reads this message keeps its answer in the reply the user is looking at.
    this.pendingFollowups.add(uuid)
    try {
      await this.queuedMessages().sendQueuedNow(uuid)
    } catch (error) {
      this.pendingFollowups.delete(uuid)
      throw error
    }
    return true
  }

  private async deliverInput(
    content: AgentInput,
    options: InjectOptions | undefined,
    priority: 'next' | 'later',
  ): Promise<void> {
    const activeQuery = this.activeQuery
    const inputQueue = this.inputQueue
    await this.mcpReadyPromise

    if (
      !this.turn ||
      !activeQuery ||
      !inputQueue ||
      this.activeQuery !== activeQuery ||
      this.inputQueue !== inputQueue ||
      this.messageLoopDead
    ) {
      throw new RuntimeInjectionUnavailableError('No active Claude Code session to inject into')
    }
    this.logger.info('Injecting follow-up into warm session')
    const uuid = randomUUID()
    if (priority === 'later') this.pendingFollowups.add(uuid)
    this.pendingInjections.set(uuid, { id: options?.id ?? uuid, text: inputText(content) })
    inputQueue.enqueue({
      type: 'user',
      uuid,
      // Taken in at the next point the agent stops to look (a tool result), or
      // after the reply it is writing — never cutting that reply off ('now' would).
      priority,
      message: {
        role: 'user',
        content:
          typeof content === 'string'
            ? [{ type: 'text' as const, text: content }]
            : convertToClaudeMessages(toUserMessages(content)).streamingContentParts,
      },
      parent_tool_use_id: null,
      session_id: this.sessionId ?? '',
    })
  }

  readonly native: ClaudeSessionNative = {
    mcp: {
      list: () => this.listMcpServers(),
      reconnect: (name) => this.mutateMcp(true, (query) => query.reconnectMcpServer(name)),
      toggle: (name, enabled) => this.mutateMcp(enabled, (query) => query.toggleMcpServer(name, enabled)),
    },
    tasks: {
      stop: (taskId) => this.liveQuery().stopTask(taskId),
      output: (taskId) => this.tasks.output(taskId),
      clearFinished: () => this.tasks.clearFinished(),
    },
  }

  private liveQuery(): Query {
    const activeQuery = this.activeQuery
    if (!activeQuery || this.messageLoopDead) {
      throw new Error('No active Claude Code session')
    }
    return activeQuery
  }

  private async listMcpServers(): Promise<McpServerInfo[]> {
    const servers = await this.liveQuery().mcpServerStatus()
    return servers.map((server) => {
      const config = server.config
      const transport =
        config && 'type' in config && typeof config.type === 'string'
          ? config.type
          : config && 'command' in config
            ? 'stdio'
            : undefined

      return {
        name: server.name,
        status: server.status,
        ...(transport ? { transport } : {}),
        ...(server.error ? { error: server.error } : {}),
        ...(server.tools ? { toolCount: server.tools.length } : {}),
      }
    })
  }

  private async mutateMcp(waitForConnection: boolean, run: (query: Query) => Promise<void>): Promise<void> {
    const activeQuery = this.liveQuery()
    const mutation = run(activeQuery)
    this.gateMessagesOnMcpMutation(activeQuery, mutation, waitForConnection)
    await mutation
  }

  private gateMessagesOnMcpMutation(activeQuery: Query, mutation: Promise<void>, waitForConnection: boolean): void {
    this.mcpReadyPromise = mutation
      .then(() => (waitForConnection ? this.waitForMcpReady(activeQuery) : undefined))
      .catch((error: unknown) => {
        this.logger.warn(
          `MCP control failed before readiness check: ${error instanceof Error ? error.message : String(error)}; proceeding`,
        )
      })
  }

  // -----------------------------------------------------------------------
  // Session info
  // -----------------------------------------------------------------------

  get id(): string | undefined {
    return this.sessionId
  }

  /**
   * The SDK response is projected field-by-field rather than returned as-is.
   *
   * `SDKControlGetContextUsageResponse` assigns to `DetailedContextUsage` unchanged,
   * so returning it type-checks — but the extra fields survive into the JSON the
   * route serialises. `gridRows` alone (a per-square 2-D array the panel never
   * renders) was ~50KB of every response on a poll the client runs every few
   * seconds during a turn, all of it crossing the tunnel to the browser.
   */
  async contextUsage(): Promise<DetailedContextUsage | null> {
    if (!this.activeQuery) return null
    try {
      const usage = await this.activeQuery.getContextUsage()
      if (!usage) return null
      return {
        categories: usage.categories,
        totalTokens: usage.totalTokens,
        maxTokens: usage.maxTokens,
        rawMaxTokens: usage.rawMaxTokens,
        percentage: usage.percentage,
        model: usage.model,
        memoryFiles: usage.memoryFiles,
        isAutoCompactEnabled: usage.isAutoCompactEnabled,
        autoCompactThreshold: usage.autoCompactThreshold,
        apiUsage: usage.apiUsage,
      }
    } catch (error) {
      this.logger.error(`getContextUsage failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /** Update the warm query in place; keep the same values if its process restarts. */
  async set(patch: SessionPatch): Promise<SessionPatchApplied> {
    const applied: SessionPatchApplied = []
    const activeQuery = this.messageLoopDead ? null : this.activeQuery
    if (patch.model) {
      this.logger.info(`Switching model to ${patch.model}`)
      await activeQuery?.setModel(patch.model)
      this.currentModelId = patch.model
      applied.push('model')
    }
    if (patch.mode) {
      this.logger.info(`Switching permission mode to ${patch.mode}`)
      await activeQuery?.setPermissionMode(patch.mode as PermissionMode)
      this.currentModeId = patch.mode
      applied.push('mode')
    }
    const flagSettings: Parameters<Query['applyFlagSettings']>[0] = {}
    if (patch.effort) {
      flagSettings.effortLevel = patch.effort as ClaudeRuntimeSettings['thinkingLevel']
    }
    if ('serviceTier' in patch) {
      flagSettings.fastMode = patch.serviceTier === 'fast'
    }
    if (Object.keys(flagSettings).length > 0) {
      await activeQuery?.applyFlagSettings(flagSettings)
      if (patch.effort) {
        this.currentThinkingLevel = patch.effort
        applied.push('effort')
      }
      if ('serviceTier' in patch) {
        this.settings.fastMode = patch.serviceTier === 'fast'
        applied.push('serviceTier')
      }
    }
    return applied
  }

  private getSupportedCommands(): SlashCommand[] | undefined {
    const slashCommands = this.cachedInitData?.slash_commands
    return Array.isArray(slashCommands)
      ? slashCommands.filter((command): command is SlashCommand => typeof command === 'object' && command !== null)
      : undefined
  }

  state(): {
    currentModelId: string
    currentModeId: string
    currentThinkingLevel: string
    slashCommands?: SlashCommandItem[]
  } {
    const skills = Array.isArray(this.cachedInitData?.skills)
      ? this.cachedInitData.skills.filter((skill): skill is string => typeof skill === 'string' && skill.length > 0)
      : []
    const commands = this.getSupportedCommands() ?? []
    const seen = new Set<string>()
    const slashCommands: SlashCommandItem[] = []

    for (const name of skills) {
      if (seen.has(name)) continue
      seen.add(name)
      slashCommands.push({ name, description: '', type: 'skill' })
    }

    for (const command of commands) {
      const name = typeof command.name === 'string' ? command.name : ''
      if (!name || seen.has(name)) continue
      seen.add(name)
      slashCommands.push({
        name,
        description: typeof command.description === 'string' ? command.description : '',
        type: 'command',
      })
    }

    return {
      currentModelId: this.currentModelId,
      currentModeId: this.currentModeId,
      currentThinkingLevel: this.currentThinkingLevel,
      ...(slashCommands.length > 0 ? { slashCommands } : {}),
    }
  }
}

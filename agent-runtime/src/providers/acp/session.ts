import { SessionIdEvents } from '../../session-id.js'
import { QueuedFollowup } from '../../queued-followup.js'
import { randomUUID } from 'node:crypto'
import { RequestError } from '@agentclientprotocol/sdk/unstable'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { RuntimeContext } from '../../context.js'
import { parseWslPath } from '../../local-cli.js'
import { createRuntimeLogger } from '../../logger.js'
import type {
  AgentInput,
  AgentSession,
  DetailedContextUsage,
  InjectOptions,
  InputDeliveryReceipt,
  McpServerInfo,
  McpStatusControl,
  PermissionDecision,
  SessionState,
  RuntimeMcpServers,
  RuntimeStreamPart,
  SendOptions,
  SessionOptions,
  SessionPatch,
  SessionPatchApplied,
  SlashCommandItem,
} from '../../types.js'
import { RuntimeInjectionUnavailableError, UserFacingRuntimeError } from '../../types.js'
import { inputText, toUserMessages } from '../../utils/agent-input.js'
import { AsyncQueue } from './async-queue.js'
import { toSlashCommands } from './commands.js'
import { configValues, findConfigOption, thinkingConfig } from './config-options.js'
import type { AcpConnection, AcpSessionCallbacks } from './connection.js'
import { acquireAcpConnection, disposeAllAcpConnections, isRetiredConnection } from './connection-registry.js'
import { AcpEventMapper } from './event-mapper.js'
import { convertToAcpPrompt, prependTextToPrompt } from './message-mapper.js'
import { elicitationResponse, parseElicitationForm, type ElicitationForm } from './elicitation.js'
import { acpApprovalOptions, choiceAnswer, isChoiceRequest, selectChoiceOption } from './permission-choice.js'
import { chooseApprovalOption } from '../../approval-options.js'
import { SteerReadTracker } from './steer-read-tracker.js'
import type { AcpProviderConfig, AcpRetryState, AcpSteering } from './types.js'

type PendingDecision =
  | {
      kind: 'permission'
      resolve: (response: acp.RequestPermissionResponse) => void
      options: acp.PermissionOption[]
      toolCallId: string
      /** Asked as a question rather than Allow/Deny (see ./permission-choice.ts). */
      choice: boolean
    }
  | {
      kind: 'elicitation'
      resolve: (response: acp.CreateElicitationResponse) => void
      toolCallId: string
      form: ElicitationForm
    }

/**
 * How long a steer sent as a second `session/prompt` waits to hear that the agent
 * took it (the earlier prompt is answered) or refused it, before it counts as taken.
 */
const STEER_ACK_WAIT_MS = 1_000

/** How long a turn stays open for the one an agent is about to start itself (`AcpSteering.ownTurn`). */
const OWN_TURN_WAIT_MS = 2_000

type PromptOutcome =
  | { ok: true; stopReason: acp.StopReason; meta?: Record<string, unknown>; usage?: acp.PromptResponse['usage'] }
  | { ok: false; error: Error }

interface ActiveTurn {
  queue: AsyncQueue<RuntimeStreamPart>
  mapper: AcpEventMapper
  reads: SteerReadTracker
  /** What keeps the turn open: prompts, deliveries and the agent's own turns not over yet. */
  inFlight: number
  /** Prompts (ours or the agent's own) still running, out of `inFlight`. */
  prompts: number
  /** How the latest prompt to end did; the turn ends that way once nothing is in flight. */
  outcome: PromptOutcome | undefined
  aborted: boolean
  /** FIFO waiters notified when an earlier prompt resolves (turn handoff). */
  handoffWaiters: Array<() => void>
  ownTurns: Set<string>
  /** How many of those ever started. */
  ownTurnCount: number
  /** Set while the turn is held open for the agent's own turn to start. */
  ownTurnTimer: ReturnType<typeof setTimeout> | undefined
  settled: Promise<void>
  resolveSettled: () => void
  /** A retry is on screen, to be cleared once the model answers again. */
  retrying: boolean
}

/** Updates that mean the model is answering again, so a retry status is over. */
const ANSWERING_UPDATES = new Set<string>([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
])

/** Convert the host's transport-agnostic MCP map into ACP `McpServer[]`. */
export function toAcpMcpServers(servers?: RuntimeMcpServers): acp.McpServer[] {
  if (!servers) return []
  const out: acp.McpServer[] = []
  for (const [name, entry] of Object.entries(servers)) {
    if (!entry.type || entry.type === 'stdio') {
      out.push({
        name,
        command: entry.command,
        args: entry.args ?? [],
        env: Object.entries(entry.env ?? {}).map(([envName, value]) => ({ name: envName, value })),
      })
    } else if (entry.type === 'http') {
      out.push({
        name,
        type: 'http',
        url: entry.url,
        headers: Object.entries(entry.headers ?? {}).map(([headerName, value]) => ({ name: headerName, value })),
      })
    } else if (entry.type === 'sse') {
      out.push({
        name,
        type: 'sse',
        url: entry.url,
        headers: Object.entries(entry.headers ?? {}).map(([headerName, value]) => ({ name: headerName, value })),
      })
    }
  }
  return out
}

/** The ACP optionId a decision picks among the agent's options (see `acpApprovalOptions`). */
function selectPermissionOption(options: acp.PermissionOption[], decision: PermissionDecision): string | undefined {
  return chooseApprovalOption(acpApprovalOptions(options), decision)?.id
}

/**
 * The reason a JSON-RPC error carries in `data.message`. Agents answer a failed
 * request with the generic code text ("Internal error") on top and put what
 * actually went wrong there — Grok's spent quota arrives as
 * `{ message: 'Internal error', data: { message: 'API error (status 402 …): Grok Build usage balance exhausted' } }`.
 */
function errorDataMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('data' in error)) return undefined
  const data = error.data
  if (!data || typeof data !== 'object' || !('message' in data)) return undefined
  const message = data.message
  return typeof message === 'string' && message.trim() ? message : undefined
}

function describeError(error: unknown): string {
  const detail = errorDataMessage(error)
  if (detail) return detail
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    const message = error.message
    if (typeof message === 'string' && message.trim()) return message
  }
  if (error && typeof error === 'object') {
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error)
}

export function normalizeAcpError(error: unknown): Error {
  const detail = errorDataMessage(error)
  // Still a RequestError: callers tell an agent's refusal from a crash by its class.
  if (error instanceof RequestError && detail && detail !== error.message) {
    const surfaced = new RequestError(error.code, detail, error.data)
    surfaced.cause = error
    return surfaced
  }
  return error instanceof Error ? error : new Error(describeError(error))
}

/**
 * ACP's `auth_required` error: the agent has no usable sign-in. The code alone
 * is not enough — -32000 is also JSON-RPC's generic server error.
 */
export function isAuthRequired(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === -32000 &&
    /auth/i.test(describeError(error))
  )
}

/** What only ACP sessions offer, beside the common session surface. */
export interface AcpSessionNative {
  /** The MCP servers handed to the agent (see `listMcpServers`). */
  readonly mcp: McpStatusControl
}

export class AcpRuntimeSession implements AgentSession<AcpSessionNative> {
  private readonly logger
  private readonly cwd: string
  private readonly env: Record<string, string>
  private readonly toolHookCommand: string | undefined
  private readonly mcpServers: acp.McpServer[]
  private readonly mcpAutoApprove: NonNullable<SessionOptions['mcpAutoApprove']>
  private currentModelId: string
  private currentModeId: string
  private configOptions: acp.SessionConfigOption[] | undefined
  /** What the host last selected; (re)applied whenever the agent session is opened. */
  private readonly selected: Pick<SessionOptions, 'model' | 'mode' | 'effort'>
  /** Session instructions (persona) from the host — prepended to the first prompt. */
  private readonly instructions: string | undefined

  private connection: AcpConnection | null = null
  /** Detaches this conversation's callbacks from the shared connection. */
  private unregisterSession: (() => void) | null = null
  /** Releases this session's hold on the shared agent process. */
  private connectionLease: (() => void) | null = null
  private canCloseSession = false
  private readonly sessionIds = new SessionIdEvents()
  readonly onSessionId = this.sessionIds.subscribe
  private sessionId: string | undefined
  private initPromise: Promise<void> | null = null
  /** The turn waiting for the agent to connect: too early for `activeTurn`, but it can already be stopped. */
  private startingTurn: { aborted: boolean } | null = null
  private activeTurn: ActiveTurn | null = null
  private didPrependInstructions = false
  /** The instructions went with the session request (system prompt), not the first prompt. */
  private instructionsInSession = false
  private readonly pendingDecisions = new Map<string, PendingDecision>()
  /** The agent can publish its window before the first turn, or while switching models. */
  private latestUsageUpdate?: Extract<acp.SessionNotification['update'], { sessionUpdate: 'usage_update' }>
  /** Advertised context window per model id, read off the initialize handshake. */
  private contextWindows = new Map<string, number>()
  /** Latest `available_commands_update`, surfaced through getDescriptorPatch. */
  private slashCommands: SlashCommandItem[] = []

  readonly steer?: (input: AgentInput, options?: InjectOptions) => Promise<InputDeliveryReceipt>
  readonly inject?: (text: string, options?: InjectOptions) => Promise<void>

  constructor(
    params: SessionOptions,
    private readonly config: AcpProviderConfig,
    private readonly ctx: RuntimeContext,
  ) {
    this.logger = createRuntimeLogger(`${config.providerId}-runtime`)
    this.selected = { model: params.model, mode: this.resolveMode(params.mode), effort: params.effort }
    this.cwd = params.cwd
    this.env = ctx.env(params.env)
    this.toolHookCommand = params.toolHook?.command
    this.mcpServers = toAcpMcpServers(params.mcpServers)
    this.mcpAutoApprove = (params.mcpAutoApprove ?? []).filter((rule) =>
      this.mcpServers.some((s) => s.name === rule.server),
    )
    this.currentModelId = params.model ?? config.defaultModelId
    this.currentModeId = this.selected.mode ?? config.defaultModeId
    this.instructions = params.instructions?.trim() || undefined
    // The host stores whatever `getSessionId()` reported for a chat and hands it
    // back here on the next run. Holding it before `connect()` is what lets the
    // session resume the agent's own history instead of starting a blank one.
    this.sessionId = params.resume
    // Only expose `steer` on providers that genuinely support non-interrupting
    // mid-turn steering — hosts inspect `session.steer` to choose steer vs followup.
    if (config.features.steer && config.steering) {
      this.steer = (input, options) => this.sendSteer(input, options)
      this.inject = async (text, options) => {
        await this.sendSteer(text, options)
      }
    }
  }

  get id(): string | undefined {
    return this.sessionId
  }

  readonly native: AcpSessionNative = {
    mcp: { list: () => this.listMcpServers() },
  }

  /**
   * The MCP servers this session handed the agent on `session/new` (or resume).
   *
   * ACP has no way to ask an agent how its servers are doing — the agent
   * connects them itself and never reports back — so each is listed as
   * `configured`, which says exactly what we know: it was passed along.
   */
  private async listMcpServers(): Promise<McpServerInfo[]> {
    if (!this.connection || !this.sessionId) throw new Error('No active session')
    return this.mcpServers.map((server) => ({
      name: server.name,
      status: 'configured',
      transport: 'type' in server && typeof server.type === 'string' ? server.type : 'stdio',
    }))
  }

  private get bypassActive(): boolean {
    const bypass = this.config.hostBypassMode
    return !!bypass && this.selected.mode === bypass.id && this.currentModeId === this.config.defaultModeId
  }

  private get displayModeId(): string {
    if (this.config.hostBypassMode) return this.bypassActive ? this.config.hostBypassMode.id : this.currentModeId
    return (
      findConfigOption(this.configOptions ?? [], 'mode')?.currentValue ??
      this.activeTurn?.mapper.getCurrentModeId() ??
      this.currentModeId
    )
  }

  state(): SessionState {
    return {
      ...(this.configOptions !== undefined ? thinkingConfig(this.configOptions) : {}),
      currentModelId: this.currentModelId,
      currentModeId: this.displayModeId,
      // Only override the descriptor's static list once the agent has actually
      // told us its commands; an empty patch would blank the menu.
      ...(this.slashCommands.length > 0 ? { slashCommands: this.slashCommands } : {}),
    }
  }

  private readonly followups = new QueuedFollowup()

  async followup(text: AgentInput, options?: InjectOptions) {
    return this.followups.accept(text, options)
  }

  send(input: AgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart> {
    return this.followups.run(input, options, (next, opts) => this.runTurn(next, opts?.signal))
  }

  private async sendSteer(input: AgentInput, options?: InjectOptions): Promise<InputDeliveryReceipt> {
    const turn = this.activeTurn
    const { connection, sessionId } = this
    if (!turn || turn.aborted || !connection || !sessionId) {
      throw new RuntimeInjectionUnavailableError(`No active ${this.config.label} turn to steer`)
    }

    const id = options?.id ?? randomUUID()
    const conversion = convertToAcpPrompt(toUserMessages(input))
    for (const warning of conversion.warnings) this.logger.warn(`[message-mapper] ${warning.message}`)

    const { deliver } = this.config.steering ?? {}
    const texts = conversion.prompt.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    // An agent's own steering method takes text; anything else waits for the turn to end.
    if (deliver && texts.length < conversion.prompt.length) return this.followup(input, options)

    // Only a caller that named the message can match the marker to it.
    if (options?.id) turn.reads.accept({ id, text: inputText(input) })
    if (deliver) await this.steerWith(deliver, turn, connection, { sessionId, text: texts.join('\n\n'), id })
    else await this.steerWithPrompt(turn, conversion.prompt, id, input, options)

    return { delivery: 'accepted', mode: 'steer', ...(options?.id ? { id: options.id } : {}) }
  }

  private async steerWith(
    deliver: NonNullable<AcpSteering['deliver']>,
    turn: ActiveTurn,
    connection: AcpConnection,
    message: { sessionId: string; text: string; id: string },
  ): Promise<void> {
    // Held open until the agent answers: the prompt may end meanwhile.
    turn.inFlight += 1
    const ownTurnsBefore = turn.ownTurnCount
    try {
      await deliver((method, params) => connection.agent.request<unknown>(method, params), message)
      // Taken once the turn's prompt had already ended, it gets a turn of its own.
      if (turn.prompts === 0 && turn.ownTurnCount === ownTurnsBefore) this.awaitOwnTurn(turn)
    } catch (error) {
      turn.reads.forget(message.id)
      throw this.steerRefusal(error)
    } finally {
      this.release(turn)
    }
  }

  private async steerWithPrompt(
    turn: ActiveTurn,
    prompt: acp.ContentBlock[],
    id: string,
    input: AgentInput,
    options?: InjectOptions,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let waiting = true
      const stopWaiting = (): boolean => {
        if (!waiting) return false
        waiting = false
        clearTimeout(timer)
        turn.handoffWaiters = turn.handoffWaiters.filter((waiter) => waiter !== onTaken)
        return true
      }
      const onTaken = (): void => {
        if (stopWaiting()) resolve()
      }
      const timer = setTimeout(onTaken, STEER_ACK_WAIT_MS)
      timer.unref?.()
      turn.handoffWaiters.push(onTaken)

      this.dispatchPrompt(turn, prompt, (outcome) => {
        if (outcome.ok) {
          if (!waiting) return false
          onTaken()
          return true
        }
        if (stopWaiting()) {
          turn.reads.forget(id)
          reject(this.steerRefusal(outcome.error))
          return true
        }
        // Refused after it was reported as taken, with the turn still going: the
        // agent has not run it, so it follows this turn rather than disappear.
        if (turn.inFlight <= 1 || turn.aborted || !(outcome.error instanceof RequestError)) return false
        turn.reads.forget(id)
        try {
          this.followups.accept(input, options)
          this.logger.warn(
            `${this.config.label} refused a steer late; it runs after this turn: ${outcome.error.message}`,
          )
        } catch {
          turn.queue.push({ type: 'error', error: outcome.error })
        }
        return true
      })
    })
  }

  /** A JSON-RPC error is the agent saying no: nothing was delivered, so the host may retry or queue it. */
  private steerRefusal(error: unknown): Error {
    if (error instanceof RuntimeInjectionUnavailableError || !(error instanceof RequestError))
      return normalizeAcpError(error)
    return new RuntimeInjectionUnavailableError(
      `${this.config.label} did not take the message: ${describeError(error)}`,
      { cause: error },
    )
  }

  /** Keep the turn open until the agent's own turn starts, so its output lands in this stream. */
  private awaitOwnTurn(turn: ActiveTurn): void {
    if (turn.aborted || turn.ownTurnTimer || !this.config.steering?.ownTurn) return
    turn.inFlight += 1
    turn.ownTurnTimer = setTimeout(() => {
      this.logger.warn(`${this.config.label} started no turn for a message sent as the last one ended`)
      this.stopAwaitingOwnTurn(turn)
    }, OWN_TURN_WAIT_MS)
    turn.ownTurnTimer.unref?.()
  }

  private stopAwaitingOwnTurn(turn: ActiveTurn): void {
    if (!turn.ownTurnTimer) return
    clearTimeout(turn.ownTurnTimer)
    turn.ownTurnTimer = undefined
    this.release(turn)
  }

  private handleExtNotification(method: string, params: Record<string, unknown>): void {
    const retry = this.config.retryState?.(method, params)
    if (retry !== undefined) {
      if (this.activeTurn) this.reportRetry(this.activeTurn, retry)
      return
    }
    const turn = this.activeTurn
    const event = turn && this.config.steering?.ownTurn?.(method, params)
    if (!event) return
    if (event.type === 'started') {
      if (turn.ownTurns.has(event.id)) return
      turn.ownTurns.add(event.id)
      turn.ownTurnCount += 1
      turn.inFlight += 1
      turn.prompts += 1
      this.stopAwaitingOwnTurn(turn)
      return
    }
    if (!turn.ownTurns.delete(event.id)) return
    this.endPrompt(
      turn,
      event.error !== undefined
        ? { ok: false, error: new Error(event.error) }
        : { ok: true, stopReason: event.stopReason, ...(event.meta ? { meta: event.meta } : {}) },
    )
  }

  /** Show (or clear, with null) the retry the turn is waiting on — the same status the Operon engine reports. */
  private reportRetry(turn: ActiveTurn, retry: AcpRetryState | null): void {
    if (!retry) {
      if (!turn.retrying) return
      turn.retrying = false
      turn.queue.push({ type: 'message-metadata', metadata: { retry: null } })
      return
    }
    turn.retrying = true
    turn.queue.push({
      type: 'message-metadata',
      metadata: {
        retry: {
          attempt: retry.attempt,
          maxAttempts: retry.maxAttempts,
          // Without a schedule from the agent, "now" reads as "Retrying" rather than a countdown.
          retryAt: retry.retryAt ?? Date.now(),
          ...(retry.reason ? { reason: retry.reason } : {}),
        },
      },
    })
  }

  private async *runTurn(input: AgentInput, signal: AbortSignal | undefined): AsyncIterable<RuntimeStreamPart> {
    if (this.activeTurn) {
      throw new Error(`A ${this.config.label} turn is already in progress`)
    }

    // Connecting takes seconds. A turn stopped meanwhile must not reach the agent:
    // nobody would be left to end it, and it would block the next message.
    if (this.startingTurn) this.startingTurn.aborted = true
    const starting = { aborted: false }
    this.startingTurn = starting
    try {
      await this.ensureConnected()
    } finally {
      if (this.startingTurn === starting) this.startingTurn = null
    }
    if (starting.aborted || signal?.aborted) return

    const conversion = convertToAcpPrompt(toUserMessages(input))
    if (conversion.warnings.length > 0) {
      for (const warning of conversion.warnings) this.logger.warn(`[message-mapper] ${warning.message}`)
    }
    // Session instructions go to the agent as a system prompt when it takes one
    // (`sessionInstructions`, sent with session/new|resume|load). Otherwise they
    // ride as a preamble on the first prompt — that puts them in the agent's own
    // history, so they survive its session persistence without re-sending.
    //
    // A resumed session re-sends the preamble anyway (this flag is per-instance,
    // and a resume builds a new one). That is the deliberate choice: the
    // duplicate costs a few hundred tokens of identical instructions, while
    // skipping it would silently drop the persona whenever an agent's
    // `session/load` restores visible turns but not the preamble — and would
    // also pin the chat to the persona it was created with, ignoring later edits.
    if (!this.didPrependInstructions && !this.instructionsInSession) {
      if (this.instructions) conversion.prompt = prependTextToPrompt(conversion.prompt, this.instructions)
      this.didPrependInstructions = true
    }

    const queue = new AsyncQueue<RuntimeStreamPart>()
    const mapper = new AcpEventMapper(
      this.sessionId ?? '',
      this.currentModelId,
      conversion.warnings.map((w) => w.message),
      this.config.parseUsage,
      this.config.parseContextTokens,
      this.contextWindows.get(this.currentModelId),
      this.config.supersedeUnsettledMessage === true,
      this.config.questionToolTitle,
    )
    let resolveSettled!: () => void
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve
    })
    const turn: ActiveTurn = {
      queue,
      mapper,
      reads: new SteerReadTracker(this.config.steering ?? {}),
      inFlight: 0,
      prompts: 0,
      outcome: undefined,
      aborted: false,
      handoffWaiters: [],
      ownTurns: new Set(),
      ownTurnCount: 0,
      ownTurnTimer: undefined,
      settled,
      resolveSettled,
      retrying: false,
    }
    this.activeTurn = turn

    queue.push({ type: 'start' })
    for (const part of mapper.startStep()) queue.push(part)

    if (this.latestUsageUpdate) {
      for (const part of mapper.handleUpdate(this.latestUsageUpdate)) queue.push(part)
    }

    const handleAbort = () => this.abort()
    signal?.addEventListener('abort', handleAbort, { once: true })

    this.dispatchPrompt(turn, conversion.prompt)
    const turnDone = turn.settled.finally(() => {
      signal?.removeEventListener('abort', handleAbort)
      if (this.activeTurn === turn) this.activeTurn = null
      queue.close()
    })

    try {
      for await (const part of queue) yield part
      await turnDone
    } finally {
      signal?.removeEventListener('abort', handleAbort)
    }
  }

  /**
   * Send a `session/prompt` as part of `turn`. `onSettled` sees the answer first;
   * returning true means it dealt with it and the turn should not.
   */
  private dispatchPrompt(
    turn: ActiveTurn,
    prompt: acp.ContentBlock[],
    onSettled?: (outcome: PromptOutcome) => boolean,
  ): void {
    const { connection, sessionId } = this
    turn.inFlight += 1
    turn.prompts += 1
    this.logger.info(
      `Prompting ${this.config.providerId} session ${sessionId} (model=${this.currentModelId}, mode=${this.displayModeId})`,
    )
    const answer: Promise<acp.PromptResponse> =
      connection && sessionId
        ? connection.agent.request('session/prompt', { sessionId, prompt })
        : Promise.reject(new Error(`${this.config.label} runtime is not initialized`))
    void answer.then(
      (result) => {
        const outcome: PromptOutcome = {
          ok: true,
          stopReason: result.stopReason,
          ...(result._meta ? { meta: result._meta } : {}),
          ...(result.usage ? { usage: result.usage } : {}),
        }
        // A steer answered while still unconfirmed confirms itself; any other
        // answer hands the turn over to the next steer in line.
        if (!onSettled?.(outcome)) turn.handoffWaiters.shift()?.()
        this.endPrompt(turn, outcome)
      },
      (reason: unknown) => {
        const error = normalizeAcpError(reason)
        this.logger.error(`Prompt failed for ${this.config.providerId} session ${sessionId}: ${describeError(reason)}`)
        // A refused steer does not decide how the turn it was meant for ends.
        if (onSettled?.({ ok: false, error })) {
          turn.prompts -= 1
          this.release(turn)
          return
        }
        this.endPrompt(turn, { ok: false, error })
      },
    )
  }

  private endPrompt(turn: ActiveTurn, outcome: PromptOutcome): void {
    turn.prompts -= 1
    turn.outcome = outcome
    if (outcome.ok) turn.mapper.recordPromptUsage(outcome.meta, outcome.usage)
    this.release(turn)
  }

  /** One thing less in flight; the last one ends the turn. */
  private release(turn: ActiveTurn): void {
    turn.inFlight -= 1
    if (turn.inFlight > 0) return
    const { outcome } = turn
    if (outcome?.ok) {
      for (const part of turn.mapper.finalize(outcome.stopReason)) turn.queue.push(part)
    } else if (outcome) {
      turn.queue.push({ type: 'error', error: outcome.error })
    }
    turn.resolveSettled()
  }

  private async ensureConnected(): Promise<void> {
    if (this.connection && isRetiredConnection(this.connection)) {
      this.detachConnection()
      this.initPromise = null
      this.latestUsageUpdate = undefined
    }
    if (this.initPromise) return this.initPromise
    if (this.connection && this.sessionId) return
    // A failed connect must not stick: signing in, or installing the CLI, has to
    // be enough for the next message to work.
    this.initPromise = this.connect().catch((error: unknown) => {
      this.initPromise = null
      this.detachConnection()
      throw isAuthRequired(error)
        ? new UserFacingRuntimeError(
            `${this.config.label} is not signed in. Sign in from its CLI or in Settings, then send your message again.`,
          )
        : error
    })
    await this.initPromise
  }

  private async toolHookArgs(cliPath: string): Promise<string[]> {
    // A CLI inside WSL can't run the host's command.
    if (!this.toolHookCommand || !this.config.toolHookArgs || parseWslPath(cliPath)) return []
    try {
      return await this.config.toolHookArgs(this.toolHookCommand)
    } catch (error) {
      this.logger.warn(`Tool hook unavailable: ${describeError(error)}`)
      return []
    }
  }

  private async connect(): Promise<void> {
    const cliPath = this.ctx.resolveBinary(this.config.cliId) ?? this.config.fallbackCommand
    if (!cliPath) {
      throw new Error(`${this.config.label} CLI not configured`)
    }

    // One agent process serves every conversation on the same CLI + workspace —
    // see `connection-registry.ts`. The handshake is shared too, so this session
    // only creates its own `session/new` and attaches its callbacks to it.
    // Those processes go with the runtime (app shutdown), not only with their last lease.
    this.ctx.shared('acp:connections', () => ({ dispose: disposeAllAcpConnections }))
    const lease = await acquireAcpConnection({
      providerId: this.config.providerId,
      command: cliPath,
      args: [...this.config.agentArgs, ...(await this.toolHookArgs(cliPath))],
      cwd: this.cwd,
      env: this.config.patchEnv ? await this.config.patchEnv(this.env) : this.env,
      onStderr: (line) => this.logger.debug(`[stderr] ${line}`),
    })
    const connection = lease.connection
    this.connectionLease = lease.release
    this.canCloseSession = lease.initialize.agentCapabilities?.sessionCapabilities?.close != null
    const sessionCallbacks = {
      onSessionUpdate: (params: acp.SessionNotification) => {
        // Commands arrive right after `session/new` — before any prompt, so
        // before a mapper exists. Take them at the session level or the very
        // first (and usually only) push is dropped by the guard below.
        if (params.update.sessionUpdate === 'available_commands_update') {
          this.slashCommands = toSlashCommands(this.config, params.update.availableCommands)
          this.logger.debug(
            `${this.config.label} advertised ${this.slashCommands.length} commands ` +
              `(${this.slashCommands.filter((c) => c.type === 'skill').length} skills)`,
          )
          return
        }
        if (params.update.sessionUpdate === 'config_option_update') {
          this.updateConfigOptions(params.update.configOptions)
          return
        }
        if (params.update.sessionUpdate === 'current_mode_update') this.currentModeId = params.update.currentModeId
        if (params.update.sessionUpdate === 'usage_update') this.latestUsageUpdate = params.update
        const turn = this.activeTurn
        if (!turn) return
        if (turn.retrying && ANSWERING_UPDATES.has(params.update.sessionUpdate)) this.reportRetry(turn, null)
        const meta = params._meta ?? undefined
        for (const read of turn.reads.before(params.update, meta)) {
          for (const part of turn.mapper.injectedInput(read.id, read.text)) turn.queue.push(part)
        }
        for (const part of turn.mapper.handleUpdate(this.withToolTitle(params.update), meta)) {
          turn.queue.push(part)
        }
        turn.reads.after(params.update, turn.mapper.hasRunningTools())
      },
      onExtNotification: (method: string, params: Record<string, unknown>) =>
        this.handleExtNotification(method, params),
      onRequestPermission: (params: acp.RequestPermissionRequest) => this.handlePermissionRequest(params),
      onCreateElicitation: (params: acp.CreateElicitationRequest) => this.handleElicitationRequest(params),
      onExit: (error?: Error) => {
        if (error) {
          this.logger.error(`${this.config.label} agent exited: ${describeError(error)}`)
          this.activeTurn?.queue.push({ type: 'error', error })
        }
        this.activeTurn?.queue.close()
        this.activeTurn?.resolveSettled()
        // Let go of the dead process, so the next message starts another and
        // resumes there instead of failing for as long as the chat is open.
        if (this.connection !== connection) return
        this.canCloseSession = false
        this.detachConnection()
        this.initPromise = null
        this.latestUsageUpdate = undefined
      },
    }
    this.connection = connection

    // The handshake carries each model's context window; read it here so a
    // session has it without a second spawn.
    this.contextWindows = this.readContextWindows(lease.initialize)

    const resumed = await this.tryLoadSession(connection, lease.initialize, sessionCallbacks)
    if (!resumed) {
      const newSession = await connection.agent.request('session/new', {
        cwd: this.cwd,
        mcpServers: this.mcpServers,
        ...this.sessionInstructions(lease.initialize),
      })
      this.sessionId = newSession.sessionId
      this.sessionIds.emit(this.sessionId)
      this.updateConfigOptions(newSession.configOptions)
      this.unregisterSession = connection.registerSession(this.sessionId, sessionCallbacks)
      this.logger.info(`${this.config.label} session created: ${this.sessionId}`)
    }

    // Apply explicit selections after reading the agent's actual defaults. A
    // model change can replace the effort options, so effort always goes last.
    const { model, mode, effort } = this.selected
    if (model && (model !== this.currentModelId || (!this.configOptions && model !== this.config.defaultModelId)))
      await this.applyModel(model)
    // A requested mode alone is not evidence for a mode-scoped approval.
    if (
      this.mcpAutoApprove.some((rule) => rule.mode !== undefined) &&
      !findConfigOption(this.configOptions ?? [], 'mode')
    ) {
      this.currentModeId = this.config.defaultModeId
    }
    if (mode && mode === this.config.hostBypassMode?.id) {
      if (!(await this.applyMode(mode)))
        throw new UserFacingRuntimeError(`${this.config.label} could not enter Bypass mode`)
    } else if (mode && (mode !== this.currentModeId || (!this.configOptions && mode !== this.config.defaultModeId))) {
      await this.applyMode(mode)
    }
    // Saved effort outlives the model it was picked for (an agent's settings, a
    // scheduled task). The model's own default is better than no answer.
    if (effort && !this.offersEffort(effort)) {
      this.logger.warn(
        `${this.config.label} ${this.currentModelId} does not offer reasoning effort ${effort}; using its default`,
      )
    } else if (effort && !(await this.applyEffort(effort))) {
      throw new UserFacingRuntimeError(`${this.config.label} did not apply reasoning effort: ${effort}`)
    }
  }

  /**
   * Resume the agent's own session for this conversation, when there is one to
   * resume and the agent can. `false` means "start a fresh session instead".
   *
   * This is what makes history survive a restart. `convertToAcpPrompt` sends
   * only the latest user message — every earlier turn lives in the agent
   * process, not in our prompt — so without it a restarted app began each chat
   * from zero context while still showing the full transcript.
   *
   * `session/resume` is preferred when advertised: it restores the context
   * without replaying the conversation. `session/load` replays every turn as
   * `session/update` notifications, which operon has no use for — it already
   * holds the transcript — so on a long chat it was pure cost.
   *
   * Callbacks are registered *before* the request either way, because a load
   * replays while it restores. That replay is deliberately discarded:
   * `onSessionUpdate` bails when there is no active mapper, and during connect
   * there isn't one — re-emitting it would duplicate every message. The one
   * part worth keeping is `available_commands_update`, handled above that
   * guard, which fills the slash menu without waiting for the first prompt.
   */
  private async tryLoadSession(
    connection: AcpConnection,
    initialize: acp.InitializeResponse,
    callbacks: AcpSessionCallbacks,
  ): Promise<boolean> {
    const sessionId = this.sessionId
    if (!sessionId) return false
    const capabilities = initialize.agentCapabilities
    const method =
      capabilities?.sessionCapabilities?.resume != null
        ? 'session/resume'
        : capabilities?.loadSession === true
          ? 'session/load'
          : undefined
    if (!method) {
      this.logger.debug(
        `${this.config.label} advertises neither session/resume nor session/load; starting a new session`,
      )
      return false
    }

    const unregister = connection.registerSession(sessionId, callbacks)
    try {
      // The agent rebuilds the session from these, so the instructions travel
      // again — current ones, which also picks up an edited persona.
      const instructions = this.sessionInstructions(initialize)
      const response =
        method === 'session/resume'
          ? await connection.agent.request('session/resume', {
              sessionId,
              cwd: this.cwd,
              mcpServers: this.mcpServers,
              ...instructions,
            })
          : await connection.agent.request('session/load', {
              sessionId,
              cwd: this.cwd,
              mcpServers: this.mcpServers,
              ...instructions,
            })
      this.updateConfigOptions(response?.configOptions)
      this.unregisterSession = unregister
      this.logger.info(`${this.config.label} session restored via ${method}: ${sessionId}`)
      return true
    } catch (error) {
      // Expired, pruned, or recorded on another machine — all recoverable by
      // starting over. Clearing the id lets the caller open a fresh session, and
      // the host overwrites the stale record with the new id when the turn ends,
      // so the chat self-heals instead of failing on every message.
      unregister()
      this.latestUsageUpdate = undefined
      this.sessionId = undefined
      this.logger.warn(
        `${this.config.label} could not resume session ${sessionId} ` + `(${describeError(error)}); starting a new one`,
      )
      return false
    }
  }

  /**
   * How this session's instructions reach the agent on a session request:
   * ACP's standard `systemPrompt` when the agent advertises it, else the
   * provider's `_meta` for agents that predate it, else nothing — and the first
   * prompt carries them as a preamble instead (see `runTurn`).
   */
  private sessionInstructions(initialize: acp.InitializeResponse): {
    systemPrompt?: acp.SystemPrompt
    _meta?: Record<string, unknown>
  } {
    const text = this.instructions
    this.instructionsInSession = false
    if (!text) return {}
    if (initialize.agentCapabilities?.sessionCapabilities?.systemPrompt != null) {
      this.instructionsInSession = true
      return { systemPrompt: { mode: 'append', content: [{ type: 'text', text }] } }
    }
    const meta = this.config.systemPromptMeta?.(text, initialize)
    if (meta) {
      this.instructionsInSession = true
      return { _meta: meta }
    }
    return {}
  }

  /** Model id → advertised context window, for providers that report one. */
  private readContextWindows(initialize: acp.InitializeResponse): Map<string, number> {
    const windows = new Map<string, number>()
    try {
      const { models } = this.config.extractModels({ initialize, session: null, commands: null }, this.currentModelId)
      for (const model of models) {
        if (model.contextWindow != null && model.contextWindow > 0) {
          windows.set(model.id, model.contextWindow)
        }
      }
    } catch (error) {
      // Never fail a session over a display-only number.
      this.logger.warn(`Failed to read ${this.config.label} context windows: ${describeError(error)}`)
    }
    return windows
  }

  private updateConfigOptions(options: acp.SessionConfigOption[] | null | undefined): void {
    if (options == null) return
    this.configOptions = options
    const model = findConfigOption(options, 'model')
    const mode = findConfigOption(options, 'mode')
    if (model) this.currentModelId = model.currentValue
    if (mode) this.currentModeId = mode.currentValue
  }

  private async applyConfig(category: string, value: string): Promise<boolean> {
    const option = findConfigOption(this.configOptions ?? [], category)
    if (!option || !this.connection || !this.sessionId) return false
    if (!configValues(option).some((entry) => entry.value === value)) {
      throw new UserFacingRuntimeError(`Unsupported ${option.name} value: ${value}`)
    }
    if (option.currentValue === value) return true
    const response = await this.connection.agent.request('session/set_config_option', {
      sessionId: this.sessionId,
      configId: option.id,
      value,
    })
    this.updateConfigOptions(response.configOptions)
    return findConfigOption(this.configOptions ?? [], category)?.currentValue === value
  }

  private offersEffort(value: string): boolean {
    const option = findConfigOption(this.configOptions ?? [], 'thought_level')
    return option != null && configValues(option).some((entry) => entry.value === value)
  }

  private async applyEffort(value: string): Promise<boolean> {
    if (!findConfigOption(this.configOptions ?? [], 'thought_level')) {
      throw new UserFacingRuntimeError(`${this.config.label} does not offer reasoning effort for this model`)
    }
    return this.applyConfig('thought_level', value)
  }

  private async applyModel(value: string): Promise<boolean> {
    if (!this.connection || !this.sessionId) return false
    const model = findConfigOption(this.configOptions ?? [], 'model')
    // Some agents also expose legacy model variants with effort encoded in the
    // id (Antigravity). Keep accepting those through the older endpoint.
    if (model && configValues(model).some((entry) => entry.value === value)) {
      return this.applyConfig('model', value)
    }
    try {
      await this.connection.agent.request('session/set_model', { sessionId: this.sessionId, modelId: value })
      this.currentModelId = value
      return true
    } catch (error) {
      this.logger.warn(`Failed to set ${this.config.label} model ${value}: ${describeError(error)}`)
      return false
    }
  }

  private resolveMode(mode: string | undefined): string | undefined {
    return mode && (this.config.modeAliases?.[mode] ?? mode)
  }

  private async applyMode(mode: string): Promise<boolean> {
    if (!this.connection || !this.sessionId) return false
    const value = mode === this.config.hostBypassMode?.id ? this.config.defaultModeId : mode
    if (findConfigOption(this.configOptions ?? [], 'mode')) return this.applyConfig('mode', value)
    try {
      await this.connection.agent.request('session/set_mode', { sessionId: this.sessionId, modeId: value })
      this.currentModeId = value
      return true
    } catch (error) {
      this.logger.warn(`Failed to set ${this.config.label} mode ${value}: ${describeError(error)}`)
      return false
    }
  }

  private withToolTitle<T extends acp.SessionNotification['update'] | acp.ToolCallUpdate>(update: T): T {
    if (!this.config.toolTitle || !('title' in update) || typeof update.title !== 'string') return update
    // A session title (`session_info_update`) is not a tool's.
    if (!('toolCallId' in update)) return update
    return {
      ...update,
      title: this.config.toolTitle(
        update.title,
        this.mcpServers.map((server) => server.name),
      ),
    }
  }

  private async handlePermissionRequest(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const approvalId = randomUUID()
    const turn = this.activeTurn
    if (!turn || turn.aborted) {
      this.logger.warn(`[approval] auto-reject ${approvalId} — no active turn`)
      const optionId = selectPermissionOption(params.options, { type: 'deny' })
      return optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } }
    }

    const choice = isChoiceRequest(params.options)
    const canDeny = params.options.some((option) => option.kind === 'reject_once' || option.kind === 'reject_always')
    const once = !choice && params.options.find((option) => option.kind === 'allow_once')
    const mcp =
      once && canDeny && this.mcpAutoApprove.length ? this.config.permissionMcpTool?.(params.toolCall) : undefined
    const mcpApproved =
      mcp &&
      this.mcpAutoApprove.some(
        (rule) =>
          rule.server === mcp.server &&
          (rule.tools === '*' || (Array.isArray(rule.tools) && rule.tools.includes(mcp.tool))) &&
          (rule.mode === undefined || (rule.mode === this.selected.mode && rule.mode === this.currentModeId)),
      )
    const approved = once && (this.bypassActive || mcpApproved)
    const toolCall = this.withToolTitle(params.toolCall)
    for (const part of turn.mapper.handlePermissionRequest(approvalId, toolCall, params.options)) {
      if (approved && part.type === 'tool-approval-request') continue
      turn.queue.push(part)
    }
    if (approved) {
      this.logger.info(`[approval] host approved once: ${mcp ? mcp.server + '/' + mcp.tool : toolCall.toolCallId}`)
      return { outcome: { outcome: 'selected', optionId: once.optionId } }
    }
    this.logger.info(
      `[approval] enqueue ${approvalId} (${toolCall.title ?? toolCall.kind ?? 'tool'}` +
        `${choice ? `, ${params.options.length} choices` : ''})`,
    )

    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      this.pendingDecisions.set(approvalId, {
        kind: 'permission',
        resolve,
        options: params.options,
        toolCallId: params.toolCall.toolCallId,
        choice,
      })
    })
  }

  private async handleElicitationRequest(params: acp.CreateElicitationRequest): Promise<acp.CreateElicitationResponse> {
    const approvalId = randomUUID()
    const turn = this.activeTurn
    if (!turn || turn.aborted) {
      this.logger.warn(`[elicitation] auto-cancel ${approvalId} — no active turn`)
      return { action: 'cancel' }
    }

    const form = parseElicitationForm(params)
    if (!form) {
      this.logger.warn(`[elicitation] declining unsupported or empty request (mode=${params.mode})`)
      return { action: 'decline' }
    }

    const parentToolCallId =
      'toolCallId' in params && typeof params.toolCallId === 'string' ? params.toolCallId : undefined
    const { toolCallId, parts } = turn.mapper.handleElicitationRequest(approvalId, parentToolCallId, form.input)
    for (const part of parts) turn.queue.push(part)
    this.logger.info(`[elicitation] enqueue ${approvalId} (${form.fields.length} question(s))`)

    return new Promise<acp.CreateElicitationResponse>((resolve) => {
      this.pendingDecisions.set(approvalId, {
        kind: 'elicitation',
        resolve,
        toolCallId,
        form,
      })
    })
  }

  respond(approvalId: string, decision: PermissionDecision): boolean {
    const pending = this.pendingDecisions.get(approvalId)
    if (!pending) return false
    this.pendingDecisions.delete(approvalId)

    const turn = this.activeTurn
    if (pending.kind === 'elicitation') {
      const { response, answers } = elicitationResponse(pending.form, decision)
      if (turn) {
        for (const part of turn.mapper.resolveElicitation(pending.toolCallId, answers)) turn.queue.push(part)
      }
      this.logger.info(`Resolving elicitation ${approvalId} with ${decision.type} → action=${response.action}`)
      pending.resolve(response)
      return true
    }

    const optionId = pending.choice
      ? selectChoiceOption(pending.options, decision)
      : selectPermissionOption(pending.options, decision)
    if (pending.choice && turn) {
      const answer = pending.options.find((option) => option.optionId === optionId)
      const answered = answer && choiceAnswer(decision) ? answer.name : undefined
      for (const part of turn.mapper.resolveChoice(pending.toolCallId, answered)) turn.queue.push(part)
    }
    this.logger.info(`Resolving approval ${approvalId} with ${decision.type} → optionId=${optionId ?? 'cancelled'}`)
    pending.resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } })
    return true
  }

  private cancelPendingDecisions(): void {
    for (const pending of this.pendingDecisions.values()) {
      if (pending.kind === 'elicitation') pending.resolve({ action: 'cancel' })
      else pending.resolve({ outcome: { outcome: 'cancelled' } })
    }
    this.pendingDecisions.clear()
  }

  abort(): void {
    this.followups.cancel()
    if (this.startingTurn) this.startingTurn.aborted = true
    if (!this.connection || !this.sessionId) return
    if (this.pendingDecisions.size > 0) this.cancelPendingDecisions()
    if (!this.activeTurn) return
    this.activeTurn.aborted = true
    this.stopAwaitingOwnTurn(this.activeTurn)
    this.logger.info(`Abort requested for ${this.config.providerId} session ${this.sessionId}`)
    void this.connection.agent.notify('session/cancel', { sessionId: this.sessionId }).catch((error) => {
      this.logger.warn(`Failed to cancel ${this.config.label} turn: ${describeError(error)}`)
    })
  }

  /** The agent's own context breakdown (`config.contextUsage`); null without one or before connecting. */
  async contextUsage(): Promise<DetailedContextUsage | null> {
    const { connection, sessionId } = this
    if (!this.config.contextUsage || !connection || !sessionId) return null
    try {
      return await this.config.contextUsage((method, params) => connection.agent.request<unknown>(method, params), {
        sessionId,
        modelId: this.currentModelId,
      })
    } catch (error) {
      this.logger.warn(`Failed to read ${this.config.label} context usage: ${describeError(error)}`)
      return null
    }
  }

  async set(patch: SessionPatch): Promise<SessionPatchApplied> {
    const mode = this.resolveMode(patch.mode)
    if (!this.connection) {
      // Opening with the old selection first would fail again on the very choice
      // this one replaces.
      if (patch.model) this.selected.model = patch.model
      if (mode) this.selected.mode = mode
      if (patch.effort) this.selected.effort = patch.effort
    }
    await this.ensureConnected()
    const applied: SessionPatchApplied = []
    if (patch.model && (await this.applyModel(patch.model))) {
      applied.push('model')
      this.selected.model = patch.model
    }
    if (mode && (await this.applyMode(mode))) {
      applied.push('mode')
      this.selected.mode = mode
    }
    if (patch.effort && (!patch.model || this.offersEffort(patch.effort)) && (await this.applyEffort(patch.effort))) {
      applied.push('effort')
      this.selected.effort = patch.effort
    }
    // An agent may reset effort to the new model's default, while the host
    // believes its last choice still stands.
    const { effort } = this.selected
    if (patch.model && !patch.effort && effort && this.offersEffort(effort)) await this.applyEffort(effort)
    return applied
  }

  async close(): Promise<void> {
    this.followups.cancel()
    if (this.startingTurn) this.startingTurn.aborted = true
    this.cancelPendingDecisions()
    this.activeTurn?.queue.close()
    this.activeTurn?.resolveSettled()
    this.activeTurn = null
    this.detachConnection()
  }

  private detachConnection(): void {
    // The process may outlive this conversation, and agents hold on to a session
    // (and the dev servers it left running) until told it is done. `close` frees
    // it; the conversation stays in the agent's history and can be resumed.
    if (this.connection && this.sessionId && this.unregisterSession && this.canCloseSession) {
      void this.connection.agent.request('session/close', { sessionId: this.sessionId }).catch(() => {})
    }
    // The process is shared, so detach and hand back the lease rather than
    // killing it — it exits once the last conversation lets go.
    this.unregisterSession?.()
    this.unregisterSession = null
    this.connectionLease?.()
    this.connectionLease = null
    this.connection = null
  }
}

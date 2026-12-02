import { QueuedFollowup } from '../../queued-followup.js'
import { randomUUID } from 'node:crypto'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { RuntimeContext } from '../../context.js'
import { createRuntimeLogger } from '../../logger.js'
import type {
  AgentInput,
  AgentSession,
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
import { UserFacingRuntimeError } from '../../types.js'
import { toUserMessages } from '../../utils/agent-input.js'
import { AsyncQueue } from './async-queue.js'
import { toSlashCommands } from './commands.js'
import { configValues, findConfigOption, thinkingConfig } from './config-options.js'
import type { AcpConnection, AcpSessionCallbacks } from './connection.js'
import { acquireAcpConnection, disposeAllAcpConnections, isRetiredConnection } from './connection-registry.js'
import { AcpEventMapper } from './event-mapper.js'
import { convertToAcpPrompt, prependTextToPrompt } from './message-mapper.js'
import { choiceAnswer, isChoiceRequest, selectChoiceOption } from './permission-choice.js'
import type { AcpProviderConfig } from './types.js'

interface PendingDecision {
  resolve: (response: acp.RequestPermissionResponse) => void
  options: acp.PermissionOption[]
  toolCallId: string
  /** Asked as a question rather than Allow/Deny (see ./permission-choice.ts). */
  choice: boolean
}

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

/** Pick the ACP permission optionId that matches an operon PermissionDecision. */
function selectPermissionOption(
  options: acp.PermissionOption[],
  decision: PermissionDecision,
): string | undefined {
  const byKind = (kind: acp.PermissionOption['kind']) => options.find((o) => o.kind === kind)?.optionId
  if (decision.type === 'allow') {
    return byKind('allow_once') ?? byKind('allow_always') ?? options.find((o) => o.kind.startsWith('allow'))?.optionId
  }
  if (decision.type === 'allow-always') {
    return byKind('allow_always') ?? byKind('allow_once') ?? options.find((o) => o.kind.startsWith('allow'))?.optionId
  }
  return byKind('reject_once') ?? byKind('reject_always') ?? options.find((o) => o.kind.startsWith('reject'))?.optionId
}

function describeError(error: unknown): string {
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
  return error instanceof Error ? error : new Error(describeError(error))
}

/**
 * ACP's `auth_required` error: the agent has no usable sign-in. The code alone
 * is not enough — -32000 is also JSON-RPC's generic server error.
 */
export function isAuthRequired(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === -32000
    && /auth/i.test(describeError(error))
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
  private readonly mcpServers: acp.McpServer[]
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
  private sessionId: string | undefined
  private initPromise: Promise<void> | null = null
  private activeQueue: AsyncQueue<RuntimeStreamPart> | null = null
  private activeMapper: AcpEventMapper | null = null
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

  constructor(
    params: SessionOptions,
    private readonly config: AcpProviderConfig,
    private readonly ctx: RuntimeContext,
  ) {
    this.logger = createRuntimeLogger(`${config.providerId}-runtime`)
    this.selected = { model: params.model, mode: this.resolveMode(params.mode), effort: params.effort }
    this.cwd = params.cwd
    this.env = ctx.env(params.env)
    this.mcpServers = toAcpMcpServers(params.mcpServers)
    this.currentModelId = params.model ?? config.defaultModelId
    this.currentModeId = this.selected.mode ?? config.defaultModeId
    this.instructions = params.instructions?.trim() || undefined
    // The host stores whatever `getSessionId()` reported for a chat and hands it
    // back here on the next run. Holding it before `connect()` is what lets the
    // session resume the agent's own history instead of starting a blank one.
    this.sessionId = params.resume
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

  state(): SessionState {
    return {
      ...(this.configOptions !== undefined ? thinkingConfig(this.configOptions) : {}),
      currentModelId: this.currentModelId,
      currentModeId: findConfigOption(this.configOptions ?? [], 'mode')?.currentValue ?? this.activeMapper?.getCurrentModeId() ?? this.currentModeId,
      // Only override the descriptor's static list once the agent has actually
      // told us its commands; an empty patch would blank the menu.
      ...(this.slashCommands.length > 0 ? { slashCommands: this.slashCommands } : {}),
    }
  }

  private readonly followups = new QueuedFollowup()

  async followup(text: AgentInput, options?: import('../../types.js').InjectOptions) {
    return this.followups.accept(text, options)
  }

  send(input: AgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart> {
    return this.followups.run(input, options, (next, opts) => this.runTurn(next, opts?.signal))
  }

  private async *runTurn(input: AgentInput, signal: AbortSignal | undefined): AsyncIterable<RuntimeStreamPart> {
    if (this.activeQueue) {
      throw new Error(`A ${this.config.label} turn is already in progress`)
    }

    await this.ensureConnected()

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
    )
    this.activeQueue = queue
    this.activeMapper = mapper

    queue.push({ type: 'start' })
    for (const part of mapper.startStep()) queue.push(part)

    if (this.latestUsageUpdate) {
      for (const part of mapper.handleUpdate(this.latestUsageUpdate)) queue.push(part)
    }

    const handleAbort = () => this.abort()
    signal?.addEventListener('abort', handleAbort, { once: true })

    const promptPromise = this.runPrompt(conversion.prompt, mapper, queue).finally(() => {
      signal?.removeEventListener('abort', handleAbort)
      if (this.activeQueue === queue) this.activeQueue = null
      if (this.activeMapper === mapper) this.activeMapper = null
      queue.close()
    })

    try {
      for await (const part of queue) yield part
      await promptPromise
    } finally {
      signal?.removeEventListener('abort', handleAbort)
    }
  }

  private async runPrompt(
    prompt: acp.ContentBlock[],
    mapper: AcpEventMapper,
    queue: AsyncQueue<RuntimeStreamPart>,
  ): Promise<void> {
    const connection = this.connection
    if (!connection || !this.sessionId) {
      queue.push({ type: 'error', error: new Error(`${this.config.label} runtime is not initialized`) })
      return
    }
    try {
      this.logger.info(`Prompting ${this.config.providerId} session ${this.sessionId} (model=${this.currentModelId}, mode=${this.currentModeId})`)
      const result = await connection.agent.request('session/prompt', { sessionId: this.sessionId, prompt })
      for (const part of mapper.finalize(result.stopReason, result._meta ?? undefined, result.usage)) queue.push(part)
    } catch (error) {
      this.logger.error(`Prompt failed for ${this.config.providerId} session ${this.sessionId}: ${describeError(error)}`)
      queue.push({ type: 'error', error: normalizeAcpError(error) })
    }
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
        ? new UserFacingRuntimeError(`${this.config.label} is not signed in. Sign in from its CLI or in Settings, then send your message again.`)
        : error
    })
    await this.initPromise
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
      args: this.config.agentArgs,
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
          if (params.update.sessionUpdate === 'usage_update') this.latestUsageUpdate = params.update
          if (!this.activeMapper || !this.activeQueue) return
          for (const part of this.activeMapper.handleUpdate(this.withToolTitle(params.update), params._meta ?? undefined)) {
            this.activeQueue.push(part)
          }
        },
        onRequestPermission: (params: acp.RequestPermissionRequest) =>
          this.handlePermissionRequest(params),
        onExit: (error?: Error) => {
          if (error) {
            this.logger.error(`${this.config.label} agent exited: ${describeError(error)}`)
            this.activeQueue?.push({ type: 'error', error })
          }
          this.activeQueue?.close()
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
      this.updateConfigOptions(newSession.configOptions)
      this.unregisterSession = connection.registerSession(this.sessionId, sessionCallbacks)
      this.logger.info(`${this.config.label} session created: ${this.sessionId}`)
    }

    // Apply explicit selections after reading the agent's actual defaults. A
    // model change can replace the effort options, so effort always goes last.
    const { model, mode, effort } = this.selected
    if (model && (model !== this.currentModelId || (!this.configOptions && model !== this.config.defaultModelId))) await this.applyModel(model)
    if (mode && (mode !== this.currentModeId || (!this.configOptions && mode !== this.config.defaultModeId))) await this.applyMode(mode)
    // Saved effort outlives the model it was picked for (an agent's settings, a
    // scheduled task). The model's own default is better than no answer.
    if (effort && !this.offersEffort(effort)) {
      this.logger.warn(`${this.config.label} ${this.currentModelId} does not offer reasoning effort ${effort}; using its default`)
    } else if (effort && !await this.applyEffort(effort)) {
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
    const method = capabilities?.sessionCapabilities?.resume != null
      ? 'session/resume'
      : capabilities?.loadSession === true ? 'session/load' : undefined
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
      const response = method === 'session/resume'
        ? (await connection.agent.request('session/resume', { sessionId, cwd: this.cwd, mcpServers: this.mcpServers, ...instructions }))
        : (await connection.agent.request('session/load', { sessionId, cwd: this.cwd, mcpServers: this.mcpServers, ...instructions }))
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
        `${this.config.label} could not resume session ${sessionId} ` +
          `(${describeError(error)}); starting a new one`,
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
  private sessionInstructions(initialize: acp.InitializeResponse): { systemPrompt?: acp.SystemPrompt; _meta?: Record<string, unknown> } {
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
      const { models } = this.config.extractModels(
        { initialize, session: null, commands: null },
        this.currentModelId,
      )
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

  private async applyMode(value: string): Promise<boolean> {
    if (!this.connection || !this.sessionId) return false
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
    return { ...update, title: this.config.toolTitle(update.title, this.mcpServers.map((server) => server.name)) }
  }

  private async handlePermissionRequest(
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const approvalId = randomUUID()
    if (!this.activeMapper || !this.activeQueue) {
      this.logger.warn(`[approval] auto-reject ${approvalId} — no active turn`)
      const optionId = selectPermissionOption(params.options, { type: 'deny' })
      return optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : { outcome: { outcome: 'cancelled' } }
    }

    const choice = isChoiceRequest(params.options)
    const toolCall = this.withToolTitle(params.toolCall)
    for (const part of this.activeMapper.handlePermissionRequest(approvalId, toolCall, params.options)) {
      this.activeQueue.push(part)
    }
    this.logger.info(
      `[approval] enqueue ${approvalId} (${toolCall.title ?? toolCall.kind ?? 'tool'}` +
        `${choice ? `, ${params.options.length} choices` : ''})`,
    )

    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      this.pendingDecisions.set(approvalId, {
        resolve,
        options: params.options,
        toolCallId: params.toolCall.toolCallId,
        choice,
      })
    })
  }

  respond(approvalId: string, decision: PermissionDecision): boolean {
    const pending = this.pendingDecisions.get(approvalId)
    if (!pending) return false
    this.pendingDecisions.delete(approvalId)

    const optionId = pending.choice
      ? selectChoiceOption(pending.options, decision)
      : selectPermissionOption(pending.options, decision)
    if (pending.choice && this.activeMapper && this.activeQueue) {
      const answer = pending.options.find((option) => option.optionId === optionId)
      const answered = answer && choiceAnswer(decision) ? answer.name : undefined
      for (const part of this.activeMapper.resolveChoice(pending.toolCallId, answered)) this.activeQueue.push(part)
    }
    this.logger.info(`Resolving approval ${approvalId} with ${decision.type} → optionId=${optionId ?? 'cancelled'}`)
    pending.resolve(
      optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } },
    )
    return true
  }

  abort(): void {
    this.followups.cancel()
    if (!this.connection || !this.sessionId) return
    if (this.pendingDecisions.size > 0) {
      for (const [, pending] of this.pendingDecisions) {
        pending.resolve({ outcome: { outcome: 'cancelled' } })
      }
      this.pendingDecisions.clear()
    }
    if (!this.activeQueue) return
    this.logger.info(`Abort requested for ${this.config.providerId} session ${this.sessionId}`)
    void this.connection.agent.notify('session/cancel', { sessionId: this.sessionId }).catch((error) => {
      this.logger.warn(`Failed to cancel ${this.config.label} turn: ${describeError(error)}`)
    })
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
    if (patch.model && await this.applyModel(patch.model)) {
      applied.push('model')
      this.selected.model = patch.model
    }
    if (mode && await this.applyMode(mode)) {
      applied.push('mode')
      this.selected.mode = mode
    }
    if (patch.effort && (!patch.model || this.offersEffort(patch.effort)) && await this.applyEffort(patch.effort)) {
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
    for (const pending of this.pendingDecisions.values()) {
      pending.resolve({ outcome: { outcome: 'cancelled' } })
    }
    this.pendingDecisions.clear()
    this.activeQueue?.close()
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

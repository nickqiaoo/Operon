import { parseWslPath, toWslPath } from '../../local-cli.js'
import { SessionIdEvents } from '../../session-id.js'
import { QueuedFollowup } from '../../queued-followup.js'
import { randomUUID } from 'node:crypto'
import type { RuntimeContext } from '../../context.js'
import type {
  AgentInput,
  AgentSession,
  GoalControl,
  McpServerInfo,
  McpStatusControl,
  RuntimeBackgroundEvent,
  TaskControl,
  Model,
  PermissionDecision,
  ProviderDescriptor,
  RuntimeMcpServers,
  RuntimeForkSource,
  RuntimeStreamPart,
  SendOptions,
  SessionOptions,
  SessionPatch,
  SessionPatchApplied,
} from '../../types.js'
import type { ModelMessage } from 'ai'
import { inputText, joinInputs, toUserMessages } from '../../utils/agent-input.js'
import { addUsage } from '../../utils/add-usage.js'
import { UserFacingRuntimeError, RuntimeInjectionUnavailableError, type InjectOptions } from '../../types.js'
import { readStreamAsAsyncIterable } from '../../utils/read-stream.js'
import { createRuntimeLogger } from '../../logger.js'
import { codexAccounts } from './accounts.js'
import {
  buildDeveloperInstructions,
  CODEX_PLAN_MODE_ID,
  type CodexModeId,
  DEFAULT_THREAD_MODE,
  mapApprovalMode,
  mapSandboxMode,
  materializeCollaborationMode,
  resolveCodexModeConfig,
  type CodexOptions,
  type CodexSessionOptions,
  resolveCodexModeId,
  toSandboxPolicy,
} from './config.js'
import {
  buildThinkingLevelsFromModelInfo,
  getDefaultThinkingLevelFromModelInfo,
  mapModelInfoToDescriptor,
} from './model-info.js'
import { cleanupTempFiles, convertPrompt, isCompactCommand } from './message-mapper.js'
import { SIDE_CHAT_BOUNDARY_PROMPT } from '../../side-chat-prompt.js'
import { SIDE_CHAT_EXPIRED_MESSAGE } from './side-chat-prompt.js'
import { NotificationRouter } from './notification-router.js'
import {
  isNearUsageLimit,
  parsePromptSuggestion,
  PROMPT_SUGGESTION_PROMPT,
  PROMPT_SUGGESTION_SOURCE,
  PROMPT_SUGGESTION_TIMEOUT_MS,
} from './prompt-suggestion.js'
import {
  CodexBackgroundSubagents,
  readCodexSubagentTranscript,
  type CodexSubagentTranscript,
} from './background-subagents.js'
import { listModels } from './sdk/discovery.js'
import type { AppServerClient } from './sdk/app-server-client.js'
import { SessionImpl } from './sdk/session.js'
import { buildConfigOverrides, resolveSdkMcpServers, stopSdkMcpServers } from './sdk/converters/settings-merger.js'
import type {
  CodexAppServerSettings,
  CommandApprovalHandler,
  CommandApprovalRequestParams,
  FileChangeApprovalHandler,
  FileChangeApprovalRequestParams,
  McpServerConfig as CodexSdkMcpServerConfig,
  ServiceTier as CodexServiceTier,
  ToolRequestUserInputHandler,
  UserInput as CodexUserInput,
} from './sdk/types/settings.js'
import type {
  CodexGoal,
  CollaborationMode,
  GoalClearedParams,
  GoalUpdatedParams,
  ToolRequestUserInputParams,
  Turn,
  TurnError,
  TurnSettingsUpdateParams,
  TurnStartParams,
} from './sdk/protocol/messages.js'
import { GOAL_CONTINUE_DELAY_MS, goalStatusToFinishReason } from './goal-status.js'
import type { SdkMcpServer } from './sdk/tools/sdk-mcp-server.js'
import { CodexTextStreamEmitter } from './text-stream-emitter.js'
import { createUserInputResponse, nativeApprovalDecision } from './approval-response.js'
import { codexCommandApproval, codexFileChangeApproval, type CodexApprovalChoices } from './approval-options.js'
import { withLocalMcpNoProxy } from './local-mcp-env.js'
import { codexToolHooks } from './tool-hooks.js'
import { UNMEASURED_STEP_PERFORMANCE } from '../../stream-utils.js'

/** What a switch can change on a turn that is already running. */
type LiveTurnSettingsPatch = Omit<TurnSettingsUpdateParams, 'threadId' | 'turnId'>

// Keep the failure local until we know whether the account switch succeeded.
// In particular, don't stream an error paragraph into a reply that will continue.
type CodexTurnPart = RuntimeStreamPart | { type: 'usage-limit'; finish: (resuming: boolean) => void }
type Continuation = { threadId: string; kind: 'workspace' | 'account'; isCurrent: () => boolean }

function switchNotice({ kind }: Continuation, action: string): RuntimeStreamPart {
  const target = kind === 'account' ? 'accounts' : 'workspaces'
  return {
    type: 'injected-input',
    id: randomUUID(),
    notice: true,
    text: `Operon switched Codex ${target} and ${action}.`,
  }
}

interface PendingSteer {
  id: string
  text: string
  /** As the caller sent it, for sending it again after an interruption. */
  content: AgentInput
  turnId: string | null
  /** Codex has acknowledged it; before that the caller may still see it fail. */
  accepted: boolean
}

function finishTurn(
  controller: ReadableStreamDefaultController<CodexTurnPart>,
  emitter: CodexTextStreamEmitter,
  status?: string,
  error?: TurnError | null,
) {
  const finish = (resuming: boolean) => {
    if (resuming) emitter.emitFinish('interrupted')
    else if (status !== undefined || error !== undefined) emitter.emitFinish(status, error)
    emitter.close()
  }
  if (status?.toLowerCase() === 'failed' && error?.codexErrorInfo === 'usageLimitExceeded') {
    controller.enqueue({ type: 'usage-limit', finish })
  } else finish(false)
}

type CommandExecutionApprovalDecision = import('./sdk/protocol/messages.js').CommandExecutionApprovalDecision
type FileChangeApprovalDecision = import('./sdk/protocol/messages.js').FileChangeApprovalDecision

type ApprovalPayload =
  | import('./sdk/protocol/messages.js').CommandExecutionRequestApprovalResponse
  | import('./sdk/protocol/messages.js').FileChangeRequestApprovalResponse
  | import('./sdk/protocol/messages.js').ToolRequestUserInputResponse

type ApprovalResolver = {
  resolve: (response: ApprovalPayload) => void
  reject: (error: Error) => void
} & (
  | { type: 'command'; choices: CodexApprovalChoices<CommandExecutionApprovalDecision> }
  | { type: 'fileChange'; choices: CodexApprovalChoices<FileChangeApprovalDecision> }
  | { type: 'userInput' }
)

type CodexMcpStartupState = 'starting' | 'ready' | 'failed' | 'cancelled'

interface CodexMcpStartupStatus {
  threadId: string | null
  name: string
  status: CodexMcpStartupState
  error: string | null
  failureReason: 'reauthenticationRequired' | null
}

type PendingMcpUpdate = { threadId: string; server: McpServerInfo }

const mcpDisplayStatus = { starting: 'pending', ready: 'connected', failed: 'failed', cancelled: 'cancelled' } as const

function isCodexMcpStartupState(value: unknown): value is CodexMcpStartupState {
  return value === 'starting' || value === 'ready' || value === 'failed' || value === 'cancelled'
}

/**
 * Session-only fallback when no modelId is provided and discovery has not run.
 * Not a picker default — live list + CLI `isDefault` come from listModels().
 */
export const DEFAULT_CODEX_MODEL_ID = 'gpt-5.6-sol'

export interface CodexModelState {
  accountGeneration?: number
  models: Model[]
  thinkingLevels: NonNullable<ProviderDescriptor['thinkingLevels']>
  currentModelId: string
  currentThinkingLevel?: string
  hasLoaded: boolean
  refreshInFlight: Promise<void> | null
}

export function toCodexMcpServers(mcpServers?: RuntimeMcpServers): Record<string, CodexSdkMcpServerConfig> | undefined {
  if (!mcpServers || Object.keys(mcpServers).length === 0) return undefined
  const result: Record<string, CodexSdkMcpServerConfig> = {}
  for (const [name, entry] of Object.entries(mcpServers)) {
    // A Codex too old to know the setting ignores it in `thread/start`.
    const loading = entry.alwaysLoadTools?.length ? { omitToolsFrom: ['code_mode', 'deferred'] } : {}
    if (!entry.type || entry.type === 'stdio') {
      result[name] = {
        ...loading,
        transport: 'stdio',
        command: entry.command,
        args: entry.args,
        env: entry.env,
      } as CodexSdkMcpServerConfig
    } else {
      const httpEntry = entry as { url: string; headers?: Record<string, string> }
      result[name] = {
        ...loading,
        transport: 'http',
        url: httpEntry.url,
        httpHeaders: httpEntry.headers,
      } as CodexSdkMcpServerConfig
    }
  }
  return result
}

/** `approvedMcpServers`: those servers' tools skip Codex's approval step. */
export function withApprovedTools(
  servers: Record<string, CodexSdkMcpServerConfig> | undefined,
  approved: readonly string[] | undefined,
): Record<string, CodexSdkMcpServerConfig> | undefined {
  if (!servers || !approved?.length) return servers
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      approved.includes(name) ? { ...server, defaultToolsApprovalMode: 'approve' as const } : server,
    ]),
  )
}

/**
 * Config overrides switching off `requested` servers — only those `defined` (the effective
 * `mcp_servers`) has. Overriding a name that isn't there leaves an entry with no transport,
 * which Codex rejects outright.
 */
export function disabledMcpConfig(
  requested: readonly string[],
  defined: Record<string, unknown>,
): Record<string, object> | undefined {
  const names = requested.filter((name) => Object.hasOwn(defined, name))
  if (names.length === 0) return undefined
  return { mcp_servers: Object.fromEntries(names.map((name) => [name, { enabled: false }])) }
}

/** What only Codex sessions offer. */
export interface CodexSessionNative {
  /** MCP status as the app-server reports it; Codex has no per-session control. */
  mcp: McpStatusControl
  /** Sub-agents this session spawned (`subAgentActivity`): stop one, clear the finished. */
  tasks: TaskControl
  /** The steps of the sub-agent the parent's `subAgentActivity` item `toolUseId` spawned. */
  subagentTranscript(toolUseId: string): Promise<CodexSubagentTranscript | null>
}

export class CodexRuntimeSession implements AgentSession<CodexSessionNative> {
  private readonly logger = createRuntimeLogger('codex-runtime')
  private client: AppServerClient | null = null
  /** Releases this session's hold on the shared app-server connection. */
  private clientLease: (() => void) | null = null
  /** Listener teardown for the shared client — it outlives us, so we must unhook. */
  private clientUnsubscribers: Array<() => void> = []
  private currentModelId: string
  private currentModeId: CodexModeId
  private lastTurnWasPlan = false
  /** Unset = the model's own default. */
  private currentThinkingLevel: string | undefined
  private currentServiceTier: CodexServiceTier | undefined
  private cwd: string
  private readonly agentPath: (path: string) => string
  private readonly env: Record<string, string>
  private readonly sessionIds = new SessionIdEvents()
  readonly onSessionId = this.sessionIds.subscribe
  private threadId: string | undefined
  private codexSession: SessionImpl | null = null
  private activeRouter: NotificationRouter | null = null
  private abortController: AbortController | null = null
  private pendingApprovals = new Map<string, ApprovalResolver>()
  private activeSdkServers: SdkMcpServer[] = []
  private readonly mcpStartupStatuses = new Map<string, McpServerInfo>()
  private pendingMcpUpdates?: PendingMcpUpdate[]
  private releaseThread?: () => Promise<void>
  private readonly codexMcpServers: Record<string, CodexSdkMcpServerConfig> | undefined
  private readonly disabledMcpServers: string[]
  /** Codex's own knobs, overriding the mode preset (see `CodexOptions`). */
  private readonly coordinationOnly: boolean
  /** Coordination only, but with the shell kept for files (`SessionOptions.allowFileTools`). */
  private readonly fileTools: boolean
  private readonly nativeOptions: CodexOptions
  /** Session instructions (persona) from the host — folded into developerInstructions at thread creation. */
  private readonly instructions: string | undefined
  /** Set for a side chat: branch off this thread instead of starting a new one. */
  private readonly forkFrom: RuntimeForkSource | undefined
  /** Writable as `cwd` is (`SessionOptions.writableDirs`): the sandbox's extra writable roots. */
  private readonly writableDirs: string[]
  private readonly toolHookCommand: string | undefined
  /** Latest known thread goal, mirrored from goal RPC responses + notifications. */
  private currentGoal: CodexGoal | null = null
  private goalEdits = 0
  private backgroundListener: ((event: RuntimeBackgroundEvent) => void) | null = null
  /** Sub-agents outlive the turn that spawned them; tracked on the connection, not the turn's router. */
  private readonly subagents = new CodexBackgroundSubagents(
    (threadId) => this.threadId != null && String(threadId) === String(this.threadId),
    (tasks) => this.backgroundListener?.({ type: 'tasks', tasks }),
  )

  constructor(
    params: SessionOptions & CodexSessionOptions,
    private readonly ctx: RuntimeContext,
  ) {
    this.currentModelId = params.model ?? DEFAULT_CODEX_MODEL_ID
    this.currentModeId = resolveCodexModeId(params.mode)
    if (params.effort) this.currentThinkingLevel = params.effort
    const wsl = parseWslPath(ctx.resolveBinary('codex'))
    this.agentPath = (value) => (wsl ? toWslPath(value, wsl.distro) : value)
    this.cwd = this.agentPath(params.cwd)
    this.env = withLocalMcpNoProxy(ctx.env(params.env))
    this.currentServiceTier = params.serviceTier
    this.threadId = params.resume
    this.coordinationOnly = !!params.coordinationOnly
    // Codex reads files through its shell: keeping files means keeping the shell,
    // inside the sandbox the permission mode gives.
    this.fileTools = this.coordinationOnly && !!params.allowFileTools
    this.nativeOptions =
      this.coordinationOnly && !this.fileTools
        ? { ...params.codex, sandbox: 'read-only', permissionProfile: ':read-only' }
        : (params.codex ?? {})
    this.codexMcpServers = withApprovedTools(
      toCodexMcpServers(params.mcpServers),
      this.nativeOptions.approvedMcpServers,
    )
    this.disabledMcpServers = this.nativeOptions.disabledMcpServers ?? []
    this.instructions = params.instructions?.trim() || undefined
    this.forkFrom = params.fork
    this.writableDirs = params.writableDirs?.map(this.agentPath) ?? []
    this.toolHookCommand = params.toolHook?.command
  }

  private buildMemoryInstructions(): string | undefined {
    return undefined
  }

  private buildSettings(): CodexAppServerSettings {
    const memoryInstructions = this.buildMemoryInstructions()
    const codexMcp = this.codexMcpServers
    const codexPath = this.ctx.resolveBinary('codex')
    if (!codexPath) {
      throw new Error('Codex CLI not configured')
    }

    const modeConfig = resolveCodexModeConfig(this.currentModeId)

    return {
      codexPath,
      env: this.env,
      cwd: this.cwd,
      threadMode: DEFAULT_THREAD_MODE,
      approvalMode: this.nativeOptions.approvalPolicy ?? modeConfig.approvalMode,
      approvalsReviewer: this.nativeOptions.approvalsReviewer ?? modeConfig.approvalsReviewer,
      sandboxMode: this.nativeOptions.sandbox ?? modeConfig.sandboxMode,
      defaultPermissions: this.nativeOptions.permissionProfile ?? modeConfig.defaultPermissions,
      // The thread's sandbox reads them from config; a turn's sandboxPolicy carries them too (below).
      ...(this.coordinationOnly
        ? {
            configOverrides: {
              features: this.fileTools
                ? { multi_agent: false, multi_agent_v2: false }
                : { shell_tool: false, unified_exec: false, multi_agent: false, multi_agent_v2: false },
              web_search: 'disabled',
              ...(this.fileTools &&
                this.writableDirs.length && { sandbox_workspace_write: { writable_roots: this.writableDirs } }),
            },
          }
        : this.writableDirs.length
          ? { configOverrides: { sandbox_workspace_write: { writable_roots: this.writableDirs } } }
          : {}),
      ...(memoryInstructions ? { baseInstructions: memoryInstructions } : {}),
      ...(codexMcp ? { mcpServers: codexMcp } : {}),
      ...(this.currentServiceTier ? { serviceTier: this.currentServiceTier } : {}),
      reasoningEffort: this.currentThinkingLevel,
      resume: this.threadId,
      verbose: !!process.env.OPERON_VERBOSE,
      logger: this.logger,
      ...(this.getCollaborationMode() ? { collaborationMode: this.getCollaborationMode() } : {}),
      onCommandApproval: ((params: CommandApprovalRequestParams) =>
        new Promise((resolve, reject) => {
          this.pendingApprovals.set(params.itemId, {
            resolve: resolve as (response: ApprovalPayload) => void,
            reject,
            type: 'command',
            choices: codexCommandApproval(params),
          })
        })) as CommandApprovalHandler,
      onFileChangeApproval: ((params: FileChangeApprovalRequestParams) =>
        new Promise((resolve, reject) => {
          this.pendingApprovals.set(params.itemId, {
            resolve: resolve as (response: ApprovalPayload) => void,
            reject,
            type: 'fileChange',
            choices: codexFileChangeApproval(params),
          })
        })) as FileChangeApprovalHandler,
      onToolRequestUserInput: ((params: ToolRequestUserInputParams) =>
        new Promise((resolve, reject) => {
          this.pendingApprovals.set(params.itemId, {
            resolve: resolve as (response: ApprovalPayload) => void,
            reject,
            type: 'userInput',
          })
        })) as ToolRequestUserInputHandler,
    }
  }

  private getCollaborationMode(planMode?: boolean): CollaborationMode | undefined {
    if (this.currentModeId === CODEX_PLAN_MODE_ID) planMode = true
    if (planMode === undefined) return undefined
    return {
      mode: planMode ? 'plan' : 'default',
      settings: {
        model: this.currentModelId,
        reasoning_effort: this.currentThinkingLevel ?? null,
        developer_instructions: null,
      },
    }
  }

  /**
   * `disabledMcpServers` as config overrides (`mcp_servers.<name>.enabled = false`).
   * Only for names the effective config really defines: an override naming a
   * server that isn't there creates an entry with no transport, and Codex then
   * refuses the whole config ("invalid transport"). Read per stream, since the
   * user can edit their config between turns.
   */
  private async disabledMcpOverrides(client: AppServerClient): Promise<Record<string, object> | undefined> {
    if (!this.coordinationOnly && this.disabledMcpServers.length === 0) return undefined
    let defined: Record<string, unknown>
    try {
      const { config } = await client.request<{ config: { mcp_servers?: Record<string, unknown> | null } }>(
        'config/read',
        {
          cwd: this.cwd,
        },
      )
      defined = config.mcp_servers ?? {}
    } catch (error) {
      if (this.coordinationOnly) throw error
      this.logger.warn(`config/read failed, not disabling ${this.disabledMcpServers.join(', ')}: ${String(error)}`)
      return undefined
    }
    const disabled = this.coordinationOnly
      ? Object.keys(defined).filter((name) => !(name in (this.codexMcpServers ?? {})))
      : this.disabledMcpServers
    return disabledMcpConfig(disabled, defined)
  }

  private async withDisabledMcpServers(
    client: AppServerClient,
    settings: CodexAppServerSettings,
  ): Promise<CodexAppServerSettings> {
    const overrides = await this.disabledMcpOverrides(client)
    if (!overrides) return settings
    return { ...settings, configOverrides: { ...(settings.configOverrides ?? {}), ...overrides } }
  }

  private accountGeneration = 0
  private getClient(): AppServerClient {
    const accounts = codexAccounts(this.ctx)
    if (this.client && this.accountGeneration !== accounts.generation) {
      for (const unsubscribe of this.clientUnsubscribers) unsubscribe()
      this.clientUnsubscribers = []
      void this.releaseThread?.()
      this.releaseThread = undefined
      this.mcpStartupStatuses.clear()
      this.clientLease?.()
      this.codexSession = null
      this.client = null
    }
    this.accountGeneration = accounts.generation
    if (!this.client) {
      const settings = this.buildSettings()
      // One app-server per host, shared by every conversation on it — see
      // `sdk/client-registry.ts`. Everything below therefore has to be scoped to
      // this session's thread and unhooked when the session ends, because the
      // connection outlives us.
      const lease = accounts.acquire(settings)
      accounts.observeUsage(lease)
      this.client = lease.client
      this.clientLease = lease.release
      // MCP elicitation is auto-accepted by the connection itself, once per
      // app-server rather than once per session — see `sdk/client-registry.ts`.

      this.clientUnsubscribers.push(...this.subagents.attach(this.client))
      // Session-level goal mirror: keep currentGoal fresh across turns/streams so
      // the loop's continuation decision and the GET endpoint see the latest state.
      this.clientUnsubscribers.push(
        this.client.onNotification('thread/goal/updated', (params) => {
          const p = params as GoalUpdatedParams
          if (!this.isOwnThread(p.threadId)) return
          this.currentGoal = p.goal
        }),
      )
      this.clientUnsubscribers.push(
        this.client.onNotification('thread/goal/cleared', (params) => {
          const p = params as GoalClearedParams
          if (!this.isOwnThread(p.threadId)) return
          this.currentGoal = null
        }),
      )
      this.clientUnsubscribers.push(
        this.client.onNotification('mcpServer/startupStatus/updated', (params) => {
          const value = params as Partial<CodexMcpStartupStatus>
          if (
            typeof value.name !== 'string' ||
            !isCodexMcpStartupState(value.status) ||
            (value.threadId !== null && typeof value.threadId !== 'string')
          ) {
            return
          }
          const transport = this.codexMcpServers?.[value.name]?.transport
          const server: McpServerInfo = {
            name: value.name,
            status: value.failureReason === 'reauthenticationRequired' ? 'needs-auth' : mcpDisplayStatus[value.status],
            ...(typeof value.error === 'string' && value.error ? { error: value.error } : {}),
            ...(transport === 'stdio' || transport === 'http' ? { transport } : {}),
          }
          if (this.isOwnThread(value.threadId)) {
            this.mcpStartupStatuses.set(server.name, server)
          } else if (value.threadId && this.pendingMcpUpdates) {
            this.pendingMcpUpdates.push({ threadId: value.threadId, server })
          }
        }),
      )
    }
    return this.client
  }

  /**
   * Whether a notification about `threadId` belongs to this session.
   *
   * Traffic with no thread attached is connection-wide and always ours. An
   * unresolved `threadId` on our side used to mean "accept everything", which on
   * a shared connection would soak up other conversations' events, so a session
   * that has not started its thread yet accepts nothing thread-scoped.
   */
  private isOwnThread(threadId: string | null | undefined): boolean {
    if (threadId == null) return true
    return this.threadId != null && String(threadId) === String(this.threadId)
  }

  private interruptTrackedSubTurns(): void {
    const client = this.client
    const router = this.activeRouter
    if (!client || !router) return

    for (const { threadId, turnId } of router.getActiveSubTurns()) {
      this.logger.info(`Interrupting sub-agent turn ${turnId} on thread ${threadId}`)
      void client.interruptTurn({ threadId, turnId }).catch((error) => {
        this.logger.warn(
          `Failed to interrupt sub-agent turn ${turnId} on thread ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }
  }

  /**
   * Top up the turn's rate-limit metadata with the buckets codex will not push.
   *
   * `account/rateLimits/updated` only fires for the bucket a request is billed
   * against, so a turn spent on the reserve pool never mentions the plan quota
   * — and the client loses the 5-hour window's reset time and the weekly usage
   * exactly when they matter most. Fire-and-forget: the push notifications are
   * still the live source, this only backfills what they leave out.
   */
  private seedRateLimits(client: AppServerClient, emitter: CodexTextStreamEmitter): void {
    void client
      .readRateLimits()
      .then((result) => {
        if (!result) return
        emitter.seedRateLimits(result.rateLimits, result.rateLimitsByLimitId)
      })
      .catch(() => {
        // Best-effort: live push notifications remain the primary source.
      })
  }

  private createAbortSignal(externalSignal?: AbortSignal): AbortSignal {
    this.abortController = new AbortController()
    return externalSignal ? AbortSignal.any([externalSignal, this.abortController.signal]) : this.abortController.signal
  }

  private async runCompactCommand(
    client: AppServerClient,
  ): Promise<ReadableStream<import('../../types.js').RuntimeTextStreamPart>> {
    const threadId = this.threadId
    const modelId = this.currentModelId
    return new ReadableStream({
      start: async (controller) => {
        const textId = randomUUID()
        controller.enqueue({ type: 'start' })
        controller.enqueue({ type: 'start-step', request: { body: { command: '/compact' } }, warnings: [] })
        controller.enqueue({ type: 'text-start', id: textId })

        if (!threadId) {
          controller.enqueue({ type: 'text-delta', id: textId, text: 'No active session to compact.' })
        } else {
          controller.enqueue({ type: 'text-delta', id: textId, text: 'Compacting conversation history...\n' })
          try {
            await client.request('thread/compact/start', { threadId })
            await new Promise<void>((resolve, reject) => {
              const timeout = setTimeout(() => {
                unsubscribe()
                reject(new Error('Compact timeout'))
              }, 120000)
              const unsubscribe = client.onNotification('turn/completed', (params: unknown) => {
                const payload = params as { threadId?: string }
                if (String(payload.threadId) !== String(threadId)) return
                clearTimeout(timeout)
                unsubscribe()
                resolve()
              })
            })
            controller.enqueue({ type: 'text-delta', id: textId, text: 'Compaction completed.' })
          } catch (error) {
            controller.enqueue({ type: 'text-delta', id: textId, text: `Compaction failed: ${String(error)}` })
          }
        }

        controller.enqueue({ type: 'text-end', id: textId })
        const usage = {
          inputTokens: 0,
          inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          outputTokens: 0,
          outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
          totalTokens: 0,
          raw: undefined,
        }
        controller.enqueue({
          type: 'finish-step',
          response: { id: randomUUID(), timestamp: new Date(), modelId },
          usage,
          performance: UNMEASURED_STEP_PERFORMANCE,
          finishReason: 'stop',
          rawFinishReason: 'stop',
          providerMetadata: threadId ? { codex: { sessionId: threadId } } : undefined,
        })
        controller.enqueue({
          type: 'finish',
          finishReason: 'stop',
          rawFinishReason: 'stop',
          totalUsage: usage,
        })
        controller.close()
      },
    })
  }

  /**
   * Resolve the thread id to operate on: start stateless, resume, reuse, or
   * start a new persistent thread. Shared by the normal turn path and the goal
   * pursuit loop.
   */
  private async resolveThreadId(
    client: AppServerClient,
    effectiveSettings: CodexAppServerSettings,
    instructions: string | undefined,
    threadMode: string,
    continuation?: Continuation,
  ): Promise<string> {
    // stdout may deliver startup notifications in the same chunk as thread/start's
    // response, before its promise gives us the thread id. Keep only our thread's.
    const early: PendingMcpUpdate[] = []
    if (!this.threadId || threadMode === 'stateless') this.pendingMcpUpdates = early
    try {
      const id = await this.openThread(client, effectiveSettings, instructions, threadMode)
      if (continuation && id !== continuation.threadId) {
        await client.unsubscribeUnusedThread(id)
        throw new UserFacingRuntimeError('Codex could not resume the original conversation after switching.')
      }
      if (client !== this.client) {
        await client.unsubscribeUnusedThread(id)
        throw new Error('Codex session closed while opening its thread')
      }
      if (this.threadId && this.threadId !== id) {
        void this.releaseThread?.()
        this.releaseThread = undefined
        this.mcpStartupStatuses.clear()
      }
      this.threadId = id
      this.sessionIds.emit(this.threadId)
      for (const update of early) {
        if (update.threadId === id) this.mcpStartupStatuses.set(update.server.name, update.server)
      }
      this.releaseThread ??= client.retainThread(id, () => {
        this.mcpStartupStatuses.clear()
        this.releaseThread = undefined
      })
      return id
    } finally {
      this.pendingMcpUpdates = undefined
    }
  }

  private async threadConfig(settings: CodexAppServerSettings): Promise<Record<string, unknown>> {
    const hooks = this.toolHookCommand && (await codexToolHooks(this.toolHookCommand, settings))
    return { ...buildConfigOverrides(settings), 'features.instant_interrupt': false, ...(hooks ? { hooks } : {}) }
  }

  private async openThread(
    client: AppServerClient,
    effectiveSettings: CodexAppServerSettings,
    instructions: string | undefined,
    threadMode: string,
  ): Promise<string> {
    if (threadMode === 'stateless') {
      this.logger.info('Starting stateless thread')
      const threadResult = await client.startThread({
        model: this.currentModelId,
        serviceTier: effectiveSettings.serviceTier,
        cwd: effectiveSettings.cwd,
        approvalPolicy: mapApprovalMode(effectiveSettings.approvalMode),
        approvalsReviewer: effectiveSettings.approvalsReviewer,
        sandbox: mapSandboxMode(effectiveSettings.sandboxMode),
        developerInstructions: buildDeveloperInstructions(effectiveSettings, instructions),
        config: await this.threadConfig(effectiveSettings),
      })
      return threadResult.thread.id
    }
    // Fork once, then keep talking to the live thread. A side chat's fork is
    // ephemeral, so the app server writes no rollout for it and `thread/resume`
    // fails with "no rollout found" — the handle we already hold is the only way
    // back in.
    //
    // A thread id alone cannot tell a live fork from a dead one, because the id
    // outlives the thread in the chat record. The connection knows: it remembers
    // the ephemeral threads it created, and forgets them when its process goes.
    // Since connections are shared, a side chat can outlive its own session (its
    // fork survives as long as some conversation keeps the connection open) but
    // not the connection.
    if (this.forkFrom) {
      if (this.threadId) {
        if (!client.hasEphemeralThread(this.threadId)) {
          this.logger.info(`Side chat thread ${this.threadId} is gone with its app-server`)
          throw new UserFacingRuntimeError(SIDE_CHAT_EXPIRED_MESSAGE)
        }
        this.logger.info(`Reusing forked thread ${this.threadId}`)
        return this.threadId
      }
      return this.forkThread(client, effectiveSettings, instructions)
    }
    if (effectiveSettings.resume) {
      this.logger.info(`Resuming thread ${effectiveSettings.resume}`)
      const resumeResult = await client.resumeThread({
        threadId: effectiveSettings.resume,
        model: this.currentModelId,
        serviceTier: effectiveSettings.serviceTier,
        cwd: effectiveSettings.cwd,
        approvalPolicy: mapApprovalMode(effectiveSettings.approvalMode),
        approvalsReviewer: effectiveSettings.approvalsReviewer,
        sandbox: mapSandboxMode(effectiveSettings.sandboxMode),
        // Without this the thread keeps the instructions it started with: a host
        // that restarts the session because its instructions changed (a bot
        // granted delegation, an edited persona) would otherwise change nothing.
        developerInstructions: buildDeveloperInstructions(effectiveSettings, instructions),
        config: await this.threadConfig(effectiveSettings),
      })
      return resumeResult.thread.id
    }
    if (this.threadId) {
      this.logger.info(`Reusing thread ${this.threadId}`)
      return this.threadId
    }
    this.logger.info('Starting persistent thread')
    const threadResult = await client.startThread({
      model: this.currentModelId,
      serviceTier: effectiveSettings.serviceTier,
      cwd: effectiveSettings.cwd,
      approvalPolicy: mapApprovalMode(effectiveSettings.approvalMode),
      approvalsReviewer: effectiveSettings.approvalsReviewer,
      sandbox: mapSandboxMode(effectiveSettings.sandboxMode),
      developerInstructions: buildDeveloperInstructions(effectiveSettings, instructions),
      config: await this.threadConfig(effectiveSettings),
    })
    return threadResult.thread.id
  }

  /**
   * Branch off `forkFrom` and mark the boundary. The fork carries the parent's
   * history as model context; `excludeTurns` keeps the app server from replaying
   * it back, so the side chat opens on a blank transcript. The injected message
   * is what tells the model the inherited history is reference material rather
   * than an active task — see {@link SIDE_CHAT_BOUNDARY_PROMPT}.
   */
  private async forkThread(
    client: AppServerClient,
    effectiveSettings: CodexAppServerSettings,
    instructions: string | undefined,
  ): Promise<string> {
    const source = this.forkFrom!
    this.logger.info(`Forking thread ${source.from} for a side chat`)
    const forked = await client.forkThread({
      threadId: source.from,
      ...(source.afterTurn ? { lastTurnId: source.afterTurn } : {}),
      model: this.currentModelId,
      serviceTier: effectiveSettings.serviceTier,
      cwd: effectiveSettings.cwd,
      approvalPolicy: mapApprovalMode(effectiveSettings.approvalMode),
      approvalsReviewer: effectiveSettings.approvalsReviewer,
      sandbox: mapSandboxMode(effectiveSettings.sandboxMode),
      developerInstructions: buildDeveloperInstructions(effectiveSettings, instructions),
      excludeTurns: true,
      ...(source.ephemeral === false ? {} : { ephemeral: true }),
      config: await this.threadConfig(effectiveSettings),
    })
    const threadId = forked.thread.id
    client.markEphemeralThread(threadId)
    await client.injectItems({
      threadId,
      items: [
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: SIDE_CHAT_BOUNDARY_PROMPT }],
        },
      ],
    })
    return threadId
  }

  private readonly followups = new QueuedFollowup()

  async followup(text: AgentInput, options?: import('../../types.js').InjectOptions) {
    return this.followups.accept(text, options)
  }

  async steer(text: AgentInput, options?: InjectOptions) {
    await this.inject(text, options)
    return { delivery: 'accepted' as const, mode: 'steer' as const, ...(options?.id ? { id: options.id } : {}) }
  }

  send(input: AgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart> {
    return this.followups.run(input, options, (next, opts, canContinue) =>
      this.withAccountTurn(
        (signal, continuation) =>
          this.runTurn(toUserMessages(continuation ? 'continue' : next), signal, opts?.planMode, continuation),
        opts?.signal,
        canContinue,
      ),
    )
  }

  private async *withAccountTurn(
    run: (signal: AbortSignal, continuation?: Continuation) => AsyncIterable<CodexTurnPart>,
    signal: AbortSignal | undefined,
    canContinue: () => boolean,
  ): AsyncIterable<RuntimeStreamPart> {
    const accounts = codexAccounts(this.ctx)
    const abortSignal = this.createAbortSignal(signal)
    let release: (() => void) | undefined = await accounts.enterTurn()
    const generation = accounts.generation
    try {
      if (abortSignal.aborted) return
      let continuation: Continuation | undefined
      let interrupted: Extract<RuntimeStreamPart, { type: 'finish' }> | undefined
      for await (const part of run(abortSignal)) {
        if (part.type === 'usage-limit') {
          const threadId = this.threadId
          if (release && threadId && !this.forkFrom && !abortSignal.aborted && canContinue()) {
            // Rotation waits for ALL old turns, including this one, to drain.
            release()
            release = undefined
            const next = await accounts.enterContinuation(generation, abortSignal)
            if (next) {
              release = next.release
              const isCurrent = () => next.isCurrent() && this.threadId === threadId && canContinue()
              if (isCurrent()) continuation = { threadId, kind: next.kind, isCurrent }
            }
          }
          part.finish(!!continuation || abortSignal.aborted)
        } else if (continuation && part.type === 'finish') {
          interrupted = part
        } else yield part
      }
      if (!continuation) return
      // One continuation per input, on the original thread. Never replay its prompt.
      if (continuation.isCurrent()) {
        for await (const part of run(abortSignal, continuation)) {
          if (part.type === 'usage-limit') part.finish(false)
          else if (part.type === 'finish' && interrupted) {
            yield { ...part, totalUsage: addUsage(interrupted.totalUsage, part.totalUsage) }
            interrupted = undefined
          } else if (part.type !== 'start') yield part
        }
      }
      if (interrupted) yield interrupted
    } finally {
      release?.()
    }
  }

  private async *runTurn(
    messages: ModelMessage[],
    abortSignal: AbortSignal,
    planMode?: boolean,
    continuation?: Continuation,
  ) {
    const client = this.getClient()
    this.logger.info(`Starting stream with model ${this.currentModelId} in mode ${this.currentModeId}`)
    if (isCompactCommand(messages)) {
      this.logger.info('Running compact command')
      const compactStream = await this.runCompactCommand(client)
      for await (const part of readStreamAsAsyncIterable(compactStream)) {
        yield part
      }
      return
    }

    const settings = await this.withDisabledMcpServers(client, this.buildSettings())
    const threadMode = settings.threadMode ?? DEFAULT_THREAD_MODE
    const { resolved: resolvedMcpServers, sdkServers } = await resolveSdkMcpServers(settings.mcpServers)
    this.activeSdkServers = [...this.activeSdkServers.filter((server) => !sdkServers.includes(server)), ...sdkServers]
    const effectiveSettings: CodexAppServerSettings = {
      ...settings,
      mcpServers: resolvedMcpServers as Record<string, CodexSdkMcpServerConfig>,
    }

    const { inputs, warnings, tempFiles } = convertPrompt(messages, threadMode, this.agentPath)
    const willReuseThread = threadMode !== 'stateless' && !!(effectiveSettings.resume || this.threadId)
    if (willReuseThread && this.instructions) {
      warnings.push({ type: 'other', message: 'Session instructions are ignored when reusing an existing thread.' })
    }

    let threadId = ''
    let turnId = ''
    let session: SessionImpl
    const earlyCompletions = new Map<string, Turn>()

    try {
      threadId = await this.resolveThreadId(client, effectiveSettings, this.instructions, threadMode, continuation)

      if (abortSignal.aborted || (continuation && !continuation.isCurrent())) {
        cleanupTempFiles(tempFiles)
        return
      }
      session = new SessionImpl(client, threadId)
      this.codexSession = session

      const turnParams: TurnStartParams = {
        threadId,
        input: inputs,
        cwd: effectiveSettings.cwd,
        approvalPolicy: mapApprovalMode(effectiveSettings.approvalMode),
        approvalsReviewer: effectiveSettings.approvalsReviewer,
        // Keep planning read-only without replacing the session's chosen reviewer or execution permissions.
        sandboxPolicy: toSandboxPolicy(
          planMode ? 'read-only' : mapSandboxMode(effectiveSettings.sandboxMode),
          this.writableDirs,
        ),
        model: this.currentModelId,
        serviceTier: effectiveSettings.serviceTier,
      }

      const effort = effectiveSettings.reasoningEffort
      if (effort) turnParams.effort = effort
      const collaborationMode = materializeCollaborationMode(this.getCollaborationMode(planMode), {
        model: this.currentModelId,
        reasoningEffort: effort ?? null,
        developerInstructions: buildDeveloperInstructions(effectiveSettings, this.instructions) ?? null,
      })
      if (collaborationMode) {
        turnParams.collaborationMode = collaborationMode
      }

      // A fast quota failure can share the turn/start response's stdout chunk.
      // Capture it until we know the turn ID and can attach the regular router.
      const unsubscribe = client.onNotification('turn/completed', (raw) => {
        const event = raw as { threadId: string; turn: Turn }
        if (event.threadId === threadId) earlyCompletions.set(String(event.turn.id), event.turn)
      })
      const turnResult = await client.startTurn(turnParams).finally(unsubscribe)
      this.lastTurnWasPlan = collaborationMode?.mode === 'plan'
      turnId = String(turnResult.turn.id)
      this.logger.info(`Started turn ${turnId} on thread ${threadId}`)
      session._setTurnId(turnId)
    } catch (error) {
      cleanupTempFiles(tempFiles)
      if (continuation) {
        this.logger.warn(`Failed to continue Codex thread ${continuation.threadId}: ${String(error)}`)
        throw new UserFacingRuntimeError(
          'Codex reached its usage limit. Operon switched but could not confirm that this conversation resumed.',
        )
      }
      throw error
    }

    const stream = new ReadableStream<CodexTurnPart>({
      start: (controller) => {
        controller.enqueue({ type: 'start' })
        if (continuation) controller.enqueue(switchNotice(continuation, 'sent “continue” automatically'))
        controller.enqueue({
          type: 'start-step',
          request: { body: { threadId, input: inputs, cwd: effectiveSettings.cwd } },
          warnings,
        })

        const emitter = new CodexTextStreamEmitter(controller, {
          threadId,
          turnId,
          modelId: this.currentModelId,
        })
        this.seedRateLimits(client, emitter)

        const cleanup = () => {
          cleanupTempFiles(tempFiles)
          this.cleanupSteerTempFiles()
          if (threadMode === 'stateless') {
            this.codexSession = null
          }
        }

        const goalUnsubscribers = [
          client.onNotification('thread/goal/updated', (params) => {
            const update = params as GoalUpdatedParams
            if (String(update.threadId) === String(threadId)) emitter.emitGoalUpdate(update.goal)
          }),
          client.onNotification('thread/goal/cleared', (params) => {
            if (String((params as GoalClearedParams).threadId) === String(threadId)) emitter.emitGoalUpdate(null)
          }),
        ]
        let finalized = false
        let router: NotificationRouter | undefined
        const finalize = (status?: string, error?: TurnError | null) => {
          if (finalized) return
          finalized = true
          session._setInactive()
          router?.unsubscribe()
          for (const unsubscribe of goalUnsubscribers) unsubscribe()
          if (this.activeRouter === router) {
            this.activeRouter = null
          }
          cleanup()
          finishTurn(controller, emitter, status, error)
        }

        router = new NotificationRouter(client, emitter, {
          threadId,
          turnId,
          onTurnCompleted: (status, error) => finalize(status, error),
          onCommandApproval: effectiveSettings.onCommandApproval,
          onFileChangeApproval: effectiveSettings.onFileChangeApproval,
          onToolRequestUserInput: effectiveSettings.onToolRequestUserInput,
          takeInjection: this.takeInjection,
          willContinue: () => this.followups.continuing,
        })
        this.activeRouter = router
        router.subscribe()

        const interrupt = async () => {
          try {
            await session.interrupt()
          } catch {
            // ignore
          }
          finalize()
        }
        const early = earlyCompletions.get(turnId)
        if (early) finalize(early.status, early.error)
        else if (abortSignal.aborted) void interrupt()
        else abortSignal.addEventListener('abort', interrupt, { once: true })
      },
      cancel: async () => {
        try {
          await session.interrupt()
        } catch {
          // ignore
        }
      },
    })

    try {
      for await (const part of readStreamAsAsyncIterable(stream)) {
        yield part
      }
    } finally {
      if (threadMode === 'stateless') {
        this.codexSession = null
      }
    }
  }

  /**
   * Goal pursuit loop. Mirrors Codex desktop's worker behaviour: each
   * `goal/set {active}` runs exactly one codex-initiated turn; when the thread
   * goes idle and the goal is still active, we re-issue `goal/set {active}`
   * (debounced) to continue, until the goal reaches a non-active status.
   *
   * The live SSE connection acts as the ownership lease — on abort/disconnect
   * we pause the goal (and interrupt the active turn), exactly like codex's
   * "owner became unavailable → pause".
   */
  private async *streamGoalLoop(messages: ModelMessage[], abortSignal: AbortSignal, continuation?: Continuation) {
    const previous = this.currentGoal
    const edits = this.goalEdits
    const client = this.getClient()
    const settings = await this.withDisabledMcpServers(client, this.buildSettings())
    const threadMode = settings.threadMode ?? DEFAULT_THREAD_MODE
    const { resolved: resolvedMcpServers, sdkServers } = await resolveSdkMcpServers(settings.mcpServers)
    this.activeSdkServers = [...this.activeSdkServers.filter((server) => !sdkServers.includes(server)), ...sdkServers]
    const goalEffort = settings.reasoningEffort
    const effectiveSettings: CodexAppServerSettings = {
      ...settings,
      mcpServers: resolvedMcpServers as Record<string, CodexSdkMcpServerConfig>,
      // Auto-started goal turns have no turn/start payload. Put the selected
      // effort on the thread instead of silently using the CLI's default.
      configOverrides: {
        ...settings.configOverrides,
        ...(goalEffort ? { model_reasoning_effort: goalEffort } : {}),
      },
    }

    const { inputs, warnings, tempFiles } = convertPrompt(messages, threadMode, this.agentPath)
    const objective = inputs
      .filter((input): input is { type: 'text'; text: string } => input.type === 'text')
      .map((input) => input.text)
      .join('\n')
      .trim()

    let threadId: string
    let transfer: { objective: string; tokenBudget?: number } | undefined
    try {
      threadId = await this.resolveThreadId(client, effectiveSettings, this.instructions, threadMode, continuation)
      if (continuation) {
        // Workspaces share goal state. Separate CODEX_HOMEs share rollouts but
        // not goals: resuming the same thread there can emit goal/cleared.
        const { goal } = await client.getGoal({ threadId })
        if (edits !== this.goalEdits || abortSignal.aborted) {
          cleanupTempFiles(tempFiles)
          return
        }
        if (!goal && previous && continuation.kind === 'account') {
          transfer = { objective: previous.objective }
          if (previous.tokenBudget != null) {
            if (previous.tokensUsed == null || previous.tokensUsed >= previous.tokenBudget) {
              throw new UserFacingRuntimeError('Codex could not confirm a remaining token budget for this goal.')
            }
            transfer.tokenBudget = previous.tokenBudget - previous.tokensUsed
          }
          this.currentGoal = previous
        } else if (!goal || goal.objective !== previous?.objective) {
          throw new UserFacingRuntimeError('Codex could not find the original goal after switching.')
        } else this.currentGoal = goal
      }
    } catch (error) {
      cleanupTempFiles(tempFiles)
      throw error
    }

    const stream = new ReadableStream<CodexTurnPart>({
      start: (controller) => {
        controller.enqueue({ type: 'start' })
        controller.enqueue({
          type: 'start-step',
          request: { body: { threadId, goalObjective: objective } },
          warnings,
        })

        const emitter = new CodexTextStreamEmitter(controller, {
          threadId,
          turnId: '',
          modelId: this.currentModelId,
        })
        this.seedRateLimits(client, emitter)

        // Stream live goal progress (timeUsedSeconds / tokensUsed / status) to the
        // client as message metadata for the whole pursuit, not just turn edges.
        const goalUpdateUnsub = client.onNotification('thread/goal/updated', (paramsRaw) => {
          const p = paramsRaw as GoalUpdatedParams
          if (String(p.threadId) !== String(threadId)) return
          this.currentGoal = p.goal
          emitter.emitGoalUpdate(p.goal)
        })

        let finalized = false
        let stopped = false
        let pendingTurnWait: AbortController | undefined
        let activeRouter: NotificationRouter | undefined
        const goalClearUnsub = client.onNotification('thread/goal/cleared', (params) => {
          if (String((params as GoalClearedParams).threadId) !== String(threadId)) return
          this.currentGoal = null
          emitter.emitGoalUpdate(null)
          if (!activeRouter) pendingTurnWait?.abort()
        })

        const finalize = (status?: string, error?: TurnError | null) => {
          if (finalized) return
          finalized = true
          stopped = true
          goalUpdateUnsub()
          goalClearUnsub()
          pendingTurnWait?.abort()
          activeRouter?.unsubscribe()
          if (this.activeRouter === activeRouter) this.activeRouter = null
          this.codexSession?._setInactive()
          cleanupTempFiles(tempFiles)
          this.cleanupSteerTempFiles()
          if (status === 'length' && this.currentGoal?.status === 'usageLimited') {
            // Codex can end a pursuit with only a goal status, without an errored turn.
            codexAccounts(this.ctx).reportUsageLimit()
            finishTurn(controller, emitter, 'failed', {
              codexErrorInfo: 'usageLimitExceeded',
              message: 'Usage limit reached.',
            })
          } else finishTurn(controller, emitter, status ?? 'stop', error)
        }

        const runLoop = async () => {
          try {
            // A switched account resumes the existing goal, including its budget.
            if (continuation && !continuation.isCurrent()) {
              emitter.emitGoalUpdate(this.currentGoal)
              finalize()
              return
            }
            let iteration = continuation ? 1 : 0
            while (!stopped && !abortSignal.aborted) {
              pendingTurnWait = new AbortController()
              let outcomePromise: ReturnType<CodexRuntimeSession['runGoalTurn']> | undefined
              const turnStartedPromise = this.waitForGoalTurnStarted(
                client,
                threadId,
                AbortSignal.any([abortSignal, pendingTurnWait.signal]),
                (turnId) => {
                  // Subscribe synchronously inside turn/started: more notifications
                  // can arrive in the same stdout chunk, before await resumes.
                  if (continuation && iteration === 1)
                    controller.enqueue(switchNotice(continuation, 'resumed this goal automatically'))
                  this.codexSession = new SessionImpl(client, threadId)
                  this.codexSession._setTurnId(turnId)
                  outcomePromise = this.runGoalTurn(client, emitter, effectiveSettings, threadId, turnId, (router) => {
                    activeRouter = router
                    this.activeRouter = router
                  })
                },
              )

              let goal: CodexGoal
              try {
                const result = await client.setGoal({
                  threadId,
                  objective: iteration === 0 ? objective : undefined,
                  ...(iteration === 1 && transfer),
                  status: 'active',
                  origin: iteration === 0 ? 'user' : 'automatic',
                })
                goal = result.goal
              } catch (error) {
                finalize('error', { message: error instanceof Error ? error.message : String(error) })
                return
              }
              this.currentGoal = goal
              emitter.emitGoalUpdate(goal)

              if (goal.status !== 'active') {
                // Goal already resolved / not runnable — nothing to stream.
                finalize(goalStatusToFinishReason(goal.status))
                return
              }

              const turnId = await turnStartedPromise
              if (stopped || abortSignal.aborted) {
                finalize()
                return
              }
              if (!turnId || !outcomePromise) {
                // Do not leave a goal marked active when no pursuit is attached.
                await this.pauseActiveGoal(client, threadId)
                emitter.emitGoalUpdate(this.currentGoal)
                finalize(goalStatusToFinishReason(this.currentGoal?.status))
                return
              }

              const outcome = await outcomePromise

              activeRouter?.unsubscribe()
              if (this.activeRouter === activeRouter) this.activeRouter = null
              activeRouter = undefined
              this.codexSession?._setInactive()

              // Close any open text/reasoning blocks so the next turn renders cleanly.
              emitter.flushText()
              emitter.flushReasoning()

              if (stopped || abortSignal.aborted) {
                finalize()
                return
              }

              const turnStatus = String(outcome.status).toLowerCase()
              if (turnStatus === 'failed') {
                finalize('failed', outcome.error)
                return
              }

              // Re-read the authoritative goal status before deciding to continue.
              try {
                const { goal: latest } = await client.getGoal({ threadId })
                this.currentGoal = latest
                emitter.emitGoalUpdate(latest)
              } catch {
                // keep last-known currentGoal
              }

              if (this.currentGoal?.status !== 'active') {
                finalize(goalStatusToFinishReason(this.currentGoal?.status))
                return
              }

              iteration += 1
              await this.delay(GOAL_CONTINUE_DELAY_MS, abortSignal)
            }
            finalize()
          } catch (error) {
            finalize('error', { message: error instanceof Error ? error.message : String(error) })
          }
        }

        void runLoop()

        abortSignal.addEventListener(
          'abort',
          () => {
            if (finalized) return
            stopped = true
            void this.pauseActiveGoal(client, threadId).finally(() => {
              if (finalized) return
              emitter.emitGoalUpdate(this.currentGoal)
              finalize()
            })
          },
          { once: true },
        )
      },
      cancel: () => {
        // Consumer (SSE) went away — route through abort so the goal is paused.
        this.abort()
      },
    })

    try {
      for await (const part of readStreamAsAsyncIterable(stream)) {
        yield part
      }
    } finally {
      if (threadMode === 'stateless') {
        this.codexSession = null
      }
    }
  }

  /**
   * Wait for the turn codex auto-starts after `goal/set {active}` and return its
   * id. Resolves null on timeout/abort. Sub-agent turns (different threadId) are
   * ignored.
   */
  private waitForGoalTurnStarted(
    client: AppServerClient,
    threadId: string,
    signal: AbortSignal,
    onStarted: (turnId: string) => void,
    timeoutMs = 60_000,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false
      let unsubscribe = () => {}
      const timer = setTimeout(() => finish(null), timeoutMs)
      const onAbort = () => finish(null)
      const finish = (value: string | null) => {
        if (settled) return
        settled = true
        unsubscribe()
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      unsubscribe = client.onNotification('turn/started', (paramsRaw) => {
        const payload = paramsRaw as { threadId: string; turn: { id: string } }
        if (String(payload.threadId) !== String(threadId)) return
        const turnId = String(payload.turn.id)
        onStarted(turnId)
        finish(turnId)
      })
      if (signal.aborted) finish(null)
      else signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Run a single (already-started) goal turn through a fresh NotificationRouter
   * that shares the loop's emitter, resolving when the turn completes.
   */
  private runGoalTurn(
    client: AppServerClient,
    emitter: CodexTextStreamEmitter,
    effectiveSettings: CodexAppServerSettings,
    threadId: string,
    turnId: string,
    onRouter: (router: NotificationRouter) => void,
  ): Promise<{ status: string; error?: TurnError | null }> {
    return new Promise((resolve) => {
      let done = false
      const router = new NotificationRouter(client, emitter, {
        threadId,
        turnId,
        onTurnCompleted: (status, error) => {
          if (done) return
          done = true
          resolve({ status, error })
        },
        onCommandApproval: effectiveSettings.onCommandApproval,
        onFileChangeApproval: effectiveSettings.onFileChangeApproval,
        onToolRequestUserInput: effectiveSettings.onToolRequestUserInput,
        takeInjection: this.takeInjection,
      })
      onRouter(router)
      router.subscribe()
    })
  }

  /** Pause the goal if it is still active (used on abort/disconnect). */
  private async pauseActiveGoal(client: AppServerClient, threadId: string): Promise<void> {
    try {
      if (this.currentGoal?.status === 'active') {
        const { goal } = await client.setGoal({ threadId, status: 'paused', origin: 'automatic' })
        this.currentGoal = goal
      }
    } catch (error) {
      this.logger.warn(`Failed to pause goal on abort: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      await this.codexSession?.interrupt()
    } catch {
      // ignore
    }
  }

  private delay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const onAbort = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  abort(): void {
    this.followups.cancel()
    this.logger.info('Abort requested')
    this.abortController?.abort()
    this.abortController = null
    this.codexSession?.interrupt().catch(() => {})
    this.interruptTrackedSubTurns()
  }

  readonly native: CodexSessionNative = {
    mcp: {
      list: async () => Array.from(this.mcpStartupStatuses.values()),
      listTools: async (name) => {
        if (!this.client || !this.threadId || !this.releaseThread) throw new Error('No active Codex thread')
        // Both identifiers are required to read the live connection's tool catalog.
        const { data } = await this.client.request<{
          data: Array<{
            name: string
            tools: Record<string, { name: string; description?: string | null }>
            toolsError?: string | null
          }>
        }>('mcpServerStatus/list', { threadId: this.threadId, serverName: name, detail: 'toolsAndAuthOnly' })
        const server = data.find((entry) => entry.name === name)
        if (!server) throw new Error(`MCP server "${name}" is unavailable in this thread`)
        if (server.toolsError) throw new Error(server.toolsError)
        return Object.values(server.tools)
          .map(({ name, description }) => ({
            name,
            ...(description ? { description } : {}),
          }))
          .sort((a, b) => a.name.localeCompare(b.name))
      },
    },
    tasks: {
      stop: async (taskId) => {
        const turnId = this.subagents.activeTurn(taskId)
        if (!this.client || !turnId) return
        await this.client.interruptTurn({ threadId: taskId, turnId })
      },
      // A sub-agent's steps are read from its thread (`subagentTranscript`), not as output.
      output: async () => null,
      clearFinished: () => this.subagents.clearFinished(),
    },
    subagentTranscript: async (toolUseId) => {
      if (!this.threadId) return null
      return readCodexSubagentTranscript(this.getClient(), this.threadId, toolUseId)
    },
  }

  /**
   * The sub-agents this session spawned, as they start, work and end. Codex does
   * not answer a finished sub-agent on its own, so only the task list travels here.
   */
  onBackground(listener: (event: RuntimeBackgroundEvent) => void): () => void {
    this.backgroundListener = listener
    return () => {
      if (this.backgroundListener === listener) this.backgroundListener = null
    }
  }

  /** Ends with the session, taking any guess still being made with it. */
  private readonly closing = new AbortController()

  /**
   * Guess the user's next message with one extra response on the finished thread
   * (`thread/sample`), which spends usage like any request. Null when there is
   * nothing to offer or nothing to sample: Plan mode, a side chat's ephemeral
   * fork, a thread not loaded here, or a Codex without the API.
   */
  async suggestPrompt(signal?: AbortSignal): Promise<string | null> {
    const { client, codexSession: session } = this
    if (!client || !session?.turnId || session.isActive()) return null
    if (this.forkFrom || this.lastTurnWasPlan || this.currentModeId === CODEX_PLAN_MODE_ID) return null
    if (this.accountGeneration !== codexAccounts(this.ctx).generation) return null
    const ended = AbortSignal.any([
      this.closing.signal,
      AbortSignal.timeout(PROMPT_SUGGESTION_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ])
    try {
      if (isNearUsageLimit(await client.readRateLimits())) return null
      const result = await client.sampleThread(
        {
          threadId: session.threadId,
          expectedTurnId: session.turnId,
          prompt: PROMPT_SUGGESTION_PROMPT,
          effort: 'low',
          threadSource: PROMPT_SUGGESTION_SOURCE,
          disableMcp: true,
        },
        ended,
      )
      this.logger.info(
        `Prompt suggestion used ${result.inputTokens ?? '?'} input (${result.cachedInputTokens ?? '?'} cached), ${result.outputTokens ?? '?'} output tokens`,
      )
      return ended.aborted ? null : parsePromptSuggestion(result.text)
    } catch (error) {
      if (!ended.aborted) {
        this.logger.info(`No prompt suggestion: ${error instanceof Error ? error.message : String(error)}`)
      }
      return null
    }
  }

  async close(): Promise<void> {
    this.closing.abort()
    this.followups.cancel()
    this.abort()
    this.activeRouter = null
    this.codexSession = null
    this.pendingApprovals.clear()
    this.mcpStartupStatuses.clear()
    this.currentGoal = null
    this.threadId = undefined
    // The connection is shared, so unhook our listeners and hand back the lease
    // instead of killing the process — it dies once the last session lets go.
    for (const unsubscribe of this.clientUnsubscribers) unsubscribe()
    this.clientUnsubscribers = []
    const released = this.releaseThread?.()
    this.releaseThread = undefined
    const releaseClient = this.clientLease
    this.clientLease = null
    this.client = null
    await released
    releaseClient?.()
    await stopSdkMcpServers(this.activeSdkServers).catch(() => {})
    this.activeSdkServers = []
  }

  respond(approvalId: string, decision: PermissionDecision): boolean {
    const pending = this.pendingApprovals.get(approvalId)
    if (!pending) return false
    this.pendingApprovals.delete(approvalId)
    pending.resolve(
      pending.type === 'userInput'
        ? createUserInputResponse(decision)
        : ({
            decision: nativeApprovalDecision<CommandExecutionApprovalDecision | FileChangeApprovalDecision>(
              pending.choices,
              decision,
            ),
          } as ApprovalPayload),
    )
    return true
  }

  get id(): string | undefined {
    return this.threadId
  }

  /**
   * Messages added with `inject` whose `userMessage` item has not come back yet,
   * by the `clientUserMessageId` they were sent with.
   */
  private pendingInjections = new Map<string, PendingSteer>()

  private readonly takeInjection = (clientId: string): { id: string; text: string } | undefined => {
    const injected = this.pendingInjections.get(clientId)
    this.pendingInjections.delete(clientId)
    return injected && { id: injected.id, text: injected.text }
  }

  /**
   * Codex drops the steers it has not read when a turn is interrupted, so the next
   * turn, on the same thread, starts with them.
   */
  async sendSteerNow(id: string): Promise<boolean> {
    const session = this.codexSession
    const clicked = [...this.pendingInjections.values()].find((steer) => steer.id === id)
    if (!clicked) return false
    if (this.followups.continuing) return true
    const undo = session?.isActive()
      ? this.followups.continueWith((finish) => {
          const unread = [...this.pendingInjections].filter(
            ([, steer]) => steer.accepted && steer.turnId === clicked.turnId,
          )
          for (const [clientId] of unread) this.pendingInjections.delete(clientId)
          if (unread.length) {
            return {
              input: joinInputs(unread.map(([, steer]) => steer.content)),
              injected: unread.map(([, steer]) => ({ id: steer.id, text: steer.text })),
            }
          }
          // Codex read it just before the interruption, which then cut off the answer.
          return finish?.rawFinishReason === 'interrupted' ? { input: clicked.content, injected: [] } : undefined
        })
      : undefined
    if (!session || !undo) throw new RuntimeInjectionUnavailableError('No active Codex turn to interrupt')
    try {
      await session.interrupt()
    } catch (error) {
      undo()
      throw error
    }
    return true
  }

  /** Images written to disk for steers into the running turn; removed when that turn ends. */
  private steerTempFiles: string[] = []

  private cleanupSteerTempFiles(): void {
    if (this.steerTempFiles.length) cleanupTempFiles(this.steerTempFiles.splice(0))
  }

  async inject(content: AgentInput, options?: InjectOptions): Promise<void> {
    if (!this.codexSession) {
      throw new RuntimeInjectionUnavailableError('[CodexRuntime] No active Codex session')
    }
    this.logger.info(`Injecting follow-up into thread ${this.threadId ?? 'unknown'}`)
    const clientUserMessageId = randomUUID()
    const text = inputText(content)
    const steer: PendingSteer | undefined = options?.id
      ? { id: options.id, text, content, turnId: this.codexSession.turnId, accepted: false }
      : undefined
    if (steer) this.pendingInjections.set(clientUserMessageId, steer)
    let inputs: string | CodexUserInput[]
    if (typeof content === 'string') {
      inputs = content
    } else {
      // Same conversion as a turn's own input, so images steer in as images.
      const converted = convertPrompt(toUserMessages(content), DEFAULT_THREAD_MODE, this.agentPath)
      this.steerTempFiles.push(...converted.tempFiles)
      inputs = converted.inputs.flatMap((input): CodexUserInput[] => {
        switch (input.type) {
          case 'text':
            return [{ type: 'text', text: input.text }]
          case 'image':
            return [{ type: 'image', imageUrl: input.url }]
          case 'localImage':
            return [{ type: 'localImage', path: input.path }]
          default:
            return []
        }
      })
    }
    try {
      await this.codexSession.injectMessage(inputs, { clientUserMessageId })
      if (steer) steer.accepted = true
    } catch (error) {
      this.pendingInjections.delete(clientUserMessageId)
      throw error
    }
  }

  readonly goal: GoalControl = {
    get: () => this.getGoal(),
    setStatus: (status) => this.setGoalStatus(status),
    clear: () => this.clearGoal(),
    run: (objective, options) => {
      this.logger.info('Running goal pursuit loop')
      const edits = this.goalEdits
      return this.withAccountTurn(
        (signal, continuation) => this.streamGoalLoop(toUserMessages(objective), signal, continuation),
        options?.signal,
        () =>
          edits === this.goalEdits &&
          (this.currentGoal?.status === 'active' || this.currentGoal?.status === 'usageLimited'),
      )
    },
  }

  private async getGoal(): Promise<CodexGoal | null> {
    if (!this.threadId) return this.currentGoal
    const { goal } = await this.getClient().getGoal({ threadId: this.threadId })
    this.currentGoal = goal ?? null
    return this.currentGoal
  }

  private async setGoalStatus(status: 'active' | 'paused'): Promise<CodexGoal | null> {
    this.goalEdits++
    if (!this.threadId) return this.currentGoal
    const { goal } = await this.getClient().setGoal({ threadId: this.threadId, status, origin: 'user' })
    this.currentGoal = goal ?? null
    return this.currentGoal
  }

  private async clearGoal(): Promise<void> {
    this.goalEdits++
    if (this.threadId) await this.getClient().clearGoal({ threadId: this.threadId, origin: 'user' })
    this.currentGoal = null
  }

  /**
   * Stores the new values, which is all the next turn needs: a turn is one
   * `startTurn` request whose params (`model` / `effort` / `serviceTier` /
   * `approvalsReviewer` / sandbox) are rebuilt from these fields every time —
   * `buildSettings()` runs per stream, not once per client.
   *
   * A turn already running is re-parameterised too, through Codex's
   * `turn/settings/update` (experimental API). That reaches the reviewer, model,
   * effort and service tier only — a mode's sandbox and plan collaboration mode
   * stay as the turn started, and take effect from the next turn. Approvals
   * already pending keep the reviewer they were raised under.
   */
  async set(patch: SessionPatch): Promise<SessionPatchApplied> {
    const applied: SessionPatchApplied = []
    const live: LiveTurnSettingsPatch = {}
    if (patch.model) {
      this.currentModelId = patch.model
      applied.push('model')
      live.model = patch.model
    }
    if (patch.mode) {
      this.currentModeId = resolveCodexModeId(patch.mode)
      applied.push('mode')
      live.approvalsReviewer =
        this.nativeOptions.approvalsReviewer ?? resolveCodexModeConfig(this.currentModeId).approvalsReviewer
    }
    if (patch.effort) {
      this.currentThinkingLevel = patch.effort
      applied.push('effort')
      live.effort = patch.effort
    }
    // Presence, not truthiness: `serviceTier: undefined` is fast mode being turned
    // off, and a truthiness check would drop it and leave the session fast forever.
    // Taking this here is what keeps a fast-mode toggle from rebuilding the session
    // — which for codex would mean a fresh thread, restarted SDK MCP servers, and a
    // released app-server lease that can take a side chat's fork down with it.
    if ('serviceTier' in patch) {
      this.currentServiceTier = patch.serviceTier
      applied.push('serviceTier')
      live.serviceTier = patch.serviceTier ?? null
    }
    await this.updateLiveTurn(live)
    return applied
  }

  /**
   * Best effort: the stored values already cover the next turn, so a Codex
   * without `turn/settings/update`, or a turn that ended in between, only means
   * the switch waits for that turn.
   */
  private async updateLiveTurn(live: LiveTurnSettingsPatch): Promise<void> {
    const session = this.codexSession
    if (!session?.isActive() || Object.keys(live).length === 0) return
    try {
      const updated = await session.updateSettings(live)
      this.logger.info(
        updated
          ? `Updated running turn ${session.turnId}: ${JSON.stringify(live)}`
          : `Turn ${session.turnId} ended before its settings could change; next turn uses them`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn(`turn/settings/update failed, applies from the next turn: ${message}`)
    }
  }

  state(): {
    currentModelId: string
    currentModeId: string
    currentThinkingLevel: string | undefined
    currentServiceTier: CodexServiceTier | undefined
  } {
    return {
      currentModelId: this.currentModelId,
      currentModeId: this.currentModeId,
      currentThinkingLevel: this.currentThinkingLevel,
      currentServiceTier: this.currentServiceTier,
    }
  }
}

export async function refreshCodexModels(ctx: RuntimeContext, modelState: CodexModelState): Promise<void> {
  const logger = createRuntimeLogger('codex-runtime')
  if (modelState.refreshInFlight) {
    await modelState.refreshInFlight
    return
  }
  const accounts = codexAccounts(ctx)
  if (modelState.hasLoaded && (modelState.accountGeneration ?? 0) === accounts.generation) return
  modelState.accountGeneration = accounts.generation

  const refresh = (async () => {
    let loaded = false
    try {
      const codexPath = ctx.resolveBinary('codex')
      if (!codexPath) return
      const { models, defaultModel } = await listModels({
        acquire: (settings) => accounts.acquire(settings),
        codexPath,
        env: ctx.env(),
      })
      const normalized = models.map(mapModelInfoToDescriptor)
      // No static fallback table — only the live list (or empty if discovery fails).
      modelState.models = normalized
      if (normalized.length > 0) {
        modelState.thinkingLevels = buildThinkingLevelsFromModelInfo(models)
        // First successful discovery: take the CLI's default (e.g. gpt-5.6-sol),
        // not our hardcoded placeholder. Keep a prior selection only when it is
        // still in the live list and is not the placeholder id.
        const knownIds = new Set(normalized.map((m) => m.id))
        const keepCurrent =
          modelState.currentModelId !== DEFAULT_CODEX_MODEL_ID && knownIds.has(modelState.currentModelId)
        modelState.currentModelId = keepCurrent
          ? modelState.currentModelId
          : (defaultModel?.id ?? normalized[0]?.id ?? modelState.currentModelId)
        modelState.currentThinkingLevel = getDefaultThinkingLevelFromModelInfo(defaultModel, models)
      }
      loaded = normalized.length > 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`Failed to refresh models: ${message}`)
    } finally {
      modelState.hasLoaded = loaded
    }
  })()

  modelState.refreshInFlight = refresh
  try {
    await refresh
  } finally {
    modelState.refreshInFlight = null
  }
}

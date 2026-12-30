import type { TextStreamPart, ToolSet, UserModelMessage } from 'ai'

export interface DetailedContextUsageCategory {
  name: string
  tokens: number
  /**
   * The producer's own swatch id, in the producer's own vocabulary: the Claude SDK
   * sends its terminal palette, the Operon engine sends semantic names ('messages',
   * 'tools'). Two incompatible alphabets, and neither is theme-aware, so the panel
   * paints from `kind` plus row order instead of reading this. Kept because the wire
   * carries it and dropping it would be a breaking change for other consumers.
   */
  color: string
  isDeferred?: boolean
  /**
   * What the row is: 'used' content occupies the window, 'free' is what is left of
   * it, 'buffer' is the compaction reserve, and 'deferred' rows are out-of-window
   * tool schemas — listed for awareness, excluded from the usage math. Classify on
   * this, never on the English name. Optional so a producer predating it still
   * type-checks; consumers fall back to `isDeferred` and the name.
   */
  kind?: 'used' | 'free' | 'buffer' | 'deferred'
}

/**
 * Where a conversation's context window is going, broken down by category.
 *
 * Deliberately NOT the Claude SDK's `SDKControlGetContextUsageResponse`, which this
 * used to alias: that shape carries fields only Claude Code can fill (`gridRows`,
 * `agents`, per-server `mcpTools`, …), so no other provider could satisfy it. This is
 * the subset the panel actually renders, chosen so a Claude SDK response still assigns
 * to it unchanged while the Operon agent can build one from its own breakdown.
 */
export interface DetailedContextUsage {
  categories: DetailedContextUsageCategory[]
  totalTokens: number
  maxTokens: number
  rawMaxTokens: number
  /** 0-100. */
  percentage: number
  model: string
  memoryFiles: { path: string; type: string; tokens: number }[]
  isAutoCompactEnabled: boolean
  autoCompactThreshold?: number
  apiUsage: {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens: number
    cache_read_input_tokens: number
  } | null
}

export interface RuntimeUsageLimitWindow {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** Percent of the window consumed (0-100). */
  utilization?: number
  /** Epoch timestamp when the window resets (seconds or milliseconds). */
  resetsAt?: number
}

export interface RuntimeUsageLimits {
  quotaKey?: string
  fetchedAt?: number
  windows: Record<string, RuntimeUsageLimitWindow>
  subscriptionType?: string
}

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface Model {
  id: string
  name: string
  description?: string
  providerId?: string
  providerLabel?: string
  providerLogo?: string
  /**
   * Effort (thinking) levels this model supports, in the provider's own words: what is shown is
   * what is sent back. Empty array = no thinking; absent = unknown, so nothing is offered.
   */
  supportedEffortLevels?: string[]
  defaultEffort?: string
  /** Total context window in tokens, when the provider advertises one. */
  contextWindow?: number
  /** Whether this model supports the 'auto' permission mode. */
  supportsAutoMode?: boolean
  /** Whether this model supports fast mode (serviceTier='fast'). */
  supportsFastMode?: boolean
  /** Whether this model supports adaptive thinking (Claude decides depth). */
  supportsAdaptiveThinking?: boolean
}

export interface Mode {
  id: string
  name: string
  description?: string
}

export interface ThinkingLevel {
  id: string
  name: string
}

export type ServiceTier = 'fast'

export interface ServiceTierOption {
  id: ServiceTier
  name: string
  description?: string
}

export interface Command {
  id: string
  name: string
  description?: string
  args?: CommandArg[]
}

export interface CommandArg {
  name: string
  required: boolean
  description?: string
}

export interface ProviderSkill {
  name: string
  description: string
}

export interface SlashCommandItem {
  name: string
  description: string
  type: 'skill' | 'command'
}

export interface ProviderFeatures {
  permissions: boolean
  attachments: boolean
  injection: boolean
  /** Add input to an active execution without interrupting it. */
  steer?: boolean
  /** Accept input for after the current turn, on this execution's output stream. */
  followup?: boolean
  /** Implements `AgentSession.withdrawSteer`: a steer the agent has not read yet can be taken back. */
  steerWithdraw?: boolean
  /** Implements `AgentSession.sendSteerNow`: stop the current step so a waiting steer is read at once. */
  steerSendNow?: boolean
  sessionResume: boolean
  checkpoint?: boolean
  /** Provider supports a persisted thread goal (set/get/clear + autonomous pursuit). */
  goal?: boolean
  /** Supports per-turn planning independently of the permission preset. */
  planMode?: boolean
  /**
   * Provider honours `RuntimeSessionParams.forkFrom`, so a session can branch off
   * another one's history. Gates the side chat UI — without a real fork the only
   * alternative is replaying the parent transcript as fresh input, which costs a
   * full context every time.
   */
  sideChat?: boolean
  /**
   * Provider implements `RuntimeSession.dynamicSet`, so model / permission mode can
   * be switched on a live session — including mid-stream, which is what lets the UI
   * keep those pickers enabled while a turn is running.
   */
  dynamicSwitch?: boolean
  /**
   * Provider implements `RuntimeSession.getContextUsage`, so the usage panel can show
   * a per-category breakdown of the context window instead of raw token counts.
   */
  contextUsage?: boolean
  /**
   * Sessions have a desktop Session panel: the context window and account
   * quota are read there (with whatever `native.mcp` reports), instead of as a
   * pill over the composer.
   */
  sessionPanel?: boolean
}

/** Provider-agnostic view of a thread goal surfaced to routes/clients. */
export interface RuntimeGoal {
  objective: string
  status: string
  tokenBudget?: number | null
  tokensUsed?: number
  timeUsedSeconds?: number
}

export interface ProviderAccountInfo {
  email?: string
  organization?: string
  subscriptionType?: string
  apiProvider?: string
}

export interface ProviderDescriptor {
  id: string
  label: string
  logo: string

  models: Model[]
  /** The live catalog is unavailable. Static defaults may still be present. */
  modelsPending?: boolean
  modes: Mode[]
  thinkingLevels?: ThinkingLevel[]
  serviceTiers?: ServiceTierOption[]
  commands: Command[]
  skills?: ProviderSkill[]
  slashCommands?: SlashCommandItem[]

  currentModelId: string
  currentModeId: string
  currentThinkingLevel?: string
  currentServiceTier?: ServiceTier

  features: ProviderFeatures
  account?: ProviderAccountInfo
}

/**
 * The answer to a `tool-approval-request`. `optionId` names one of the request's
 * `options` (an allow for this session, a rule the agent saves…); without it,
 * `allow` is the agent's allow-once and `deny` its plain reject. `allow-always`
 * picks the request's first allow that outlasts the call, and is a plain allow
 * when the agent offers none.
 */
export type PermissionDecision =
  | { type: 'allow'; optionId?: string; updatedInput?: Record<string, unknown> }
  | { type: 'deny'; optionId?: string; reason?: string }
  | { type: 'allow-always'; updatedInput?: Record<string, unknown> }

/**
 * One answer an agent offers to a tool approval, as that agent defines it: Claude
 * Code's "don't ask again" rule, a Codex execpolicy amendment, an ACP agent's own
 * option. Answer with `respond(approvalId, { type, optionId: id })`.
 */
export interface ApprovalOption {
  id: string
  /** `allow` lets the call run, `reject` stops it. */
  tone: 'allow' | 'reject'
  /**
   * How far an allow reaches: this call only, the rest of the session, this
   * project, or every project. Absent when the agent doesn't say (an ACP
   * agent's `allow_always`).
   */
  scope?: 'once' | 'session' | 'project' | 'user'
  /** What it lets through after this call, in the agent's own terms: `Bash(npm test *)`, `curl -sI`. */
  rule?: string
  /** Where the agent keeps it, for one that outlives the session: `.claude/settings.local.json`. */
  savedTo?: string
  /** The agent's own name for the option, when it gives one (ACP agents do). */
  label?: string
}

/** A single MCP server the host asks the provider to expose (transport-agnostic). */
export type RuntimeMcpServer = (
  | { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }
) & {
  /**
   * Every tool of this server, when the model must have them from its first
   * request: a tool it has to search for, or reach through a program, is one it
   * may never read the description of. Only Qoder needs the names; the other
   * agents that load tools lazily switch it off for the whole server, and the
   * rest offer everything up front anyway.
   */
  alwaysLoadTools?: readonly string[]
}

/** Map of server name → config, as handed to a provider via `SessionOptions.mcpServers`. */
export type RuntimeMcpServers = Record<string, RuntimeMcpServer>

/**
 * What every provider's session accepts. Native values (`mode`, `effort`) are
 * the agent's own ids — typed per provider through `createRuntime`, plain
 * strings to code that handles any provider. Provider-only settings come in a
 * block named after the provider (`codex: { … }`), see each provider's options.
 */
export interface SessionOptions<Mode extends string = string, Effort extends string = string> {
  cwd: string
  /** Conversation and host coordination only. Restrict native execution tools where supported. */
  coordinationOnly?: boolean
  /**
   * With `coordinationOnly`, still let the agent read and edit files (its own
   * notes, say). Claude and Qoder get only their file tools; Codex reads files
   * through its shell, so there the shell stays on, inside its sandbox.
   */
  allowFileTools?: boolean
  env?: Record<string, string | undefined>
  model?: string
  /** The agent's permission mode, in its own vocabulary (`describe()` lists them). */
  mode?: Mode
  /** Thinking effort, in the agent's own vocabulary. */
  effort?: Effort
  serviceTier?: ServiceTier
  /** Continue this provider-native session (Claude session id, Codex thread id, …). */
  resume?: string
  /**
   * MCP servers to expose to the underlying agent, already resolved by the host.
   * The host decides which servers to inject and bakes any identity into their
   * URLs; the provider only adapts this map to its own transport format.
   */
  mcpServers?: RuntimeMcpServers
  /**
   * Opt in to automatic approval for mounted MCP servers. Omit for the provider's
   * normal prompts. Tool names are exact. An explicit '*' trusts the whole server.
   * ACP adapters that identify MCP calls can restrict rules to a live mode.
   * Claude Code and Qoder only support unconditional rules (native allowedTools).
   * Other providers ignore these rules.
   */
  mcpAutoApprove?: readonly {
    server: string
    tools: '*' | readonly string[]
    mode?: Mode
  }[]
  /**
   * Session-scoped extra instructions (agent persona, collaboration rules,
   * workflow prompts) layered on top of the agent's own system prompt. Pass it
   * on EVERY session creation — a resumed session does not get it back on its
   * own, and system-role input is ignored by the CLI agents. Each provider maps
   * it to its native mechanism: Claude `systemPrompt.append`, Codex
   * `developerInstructions`, Copilot `systemMessage.append`, OpenCode `system`,
   * an ACP first-prompt preamble.
   */
  instructions?: string
  /**
   * Branch this session off an existing one instead of starting fresh — what a
   * side chat is built on. The new session inherits the source's history as
   * model context but opens on a blank transcript, and diverges from that point
   * on: nothing said in either session afterwards reaches the other.
   *
   * Only honoured by providers that declare `features.sideChat`; others ignore
   * it and start a normal session. Applies to the FIRST thread this session
   * creates — once the session has an id it resumes it as usual, so a side chat
   * forks once, not on every turn.
   */
  fork?: RuntimeForkSource
  /**
   * False when no person is there to answer — a background task, a sub-agent in
   * a workflow. Providers then leave off the interactive callbacks that would
   * block on a question nobody sees (Copilot's ask_user and plan-exit
   * confirmation). Defaults to true.
   */
  interactive?: boolean
  /**
   * Directories outside `cwd` the agent may write to as freely as it writes
   * inside it — whatever its mode lets it do in `cwd` it may do here too.
   * Codex: the sandbox's writable roots; Claude: `additionalDirectories`.
   * Other providers ignore it, so a write there goes through their approvals.
   */
  writableDirs?: string[]
  /**
   * Hear about each tool call before it runs. The agent waits for `before`, so
   * the host can look at the workspace while the call hasn't touched it yet.
   * It can't change or refuse the call.
   *
   * Applies to this session only: nothing is written to the CLI's own
   * configuration. Claude Code, Codex and Antigravity; others ignore it, and the
   * stream's `tool-call` parts may arrive after the tool has run.
   */
  toolHook?: RuntimeToolHook
}

export interface RuntimeToolHook {
  /** Called in process, by agents whose SDK can (Claude Code). */
  before(call: { id: string; name: string; input: unknown }): Promise<void>
  after(id: string, output?: unknown): void
  /**
   * Run by CLIs that only take shell commands as hooks (Codex, Antigravity),
   * with the call as JSON on stdin in the CLI's own shape. Must print `{}`.
   * Unset when the host can't offer one.
   */
  command?: string
}

export interface RuntimeForkSource {
  /** Provider-native id of the session to branch from (the parent's thread). */
  from: string
  /** Branch after this turn instead of at the parent's tail. */
  afterTurn?: string
  /** Do not persist the fork as a resumable session. Side chats are ephemeral. */
  ephemeral?: boolean
}

/** One turn's input: text, or text plus images / files. */
export type AgentInput = string | Exclude<UserModelMessage['content'], string>

export interface SendOptions {
  signal?: AbortSignal
  /** Codex collaboration for this turn only. */
  planMode?: boolean
}

export interface InjectOptions {
  /** Caller's id for the message, echoed back on its `injected-input` part. */
  id?: string
}

export type InputDeliveryMode = 'steer' | 'followup'
export interface InputDeliveryReceipt {
  delivery: 'accepted'
  mode: InputDeliveryMode
  id?: string
}

type SdkTextStreamPart = TextStreamPart<ToolSet>

/**
 * The agent asks before running a tool call. `options` lists the answers the
 * agent itself offers, allow-once and reject included; absent when the
 * provider has nothing beyond Allow / Deny to offer.
 */
export type RuntimeApprovalRequestPart = Extract<SdkTextStreamPart, { type: 'tool-approval-request' }> & {
  options?: ApprovalOption[]
  subject?: ApprovalSubject
}

/**
 * What a request is really about, when the tool call it hangs on does not say:
 * a script that is about to use an app or a site is asked about by that app or
 * site, not by the script.
 */
export interface ApprovalSubject {
  kind: 'app' | 'site' | 'upload' | 'download' | 'history' | 'other'
  /** The asker's own wording, for surfaces that show one line of text. */
  message: string
  /** A consequence worth knowing before answering. */
  detail?: string
  app?: { id: string; name: string }
  origin?: string
}

export type RuntimeTextStreamPart =
  Exclude<SdkTextStreamPart, { type: 'tool-approval-request' }> | RuntimeApprovalRequestPart

/** Provider-neutral text-start/end metadata under providerMetadata.runtime.
 * Explicit completion distinguishes authoritative replies from synthetic block boundaries.
 */
export interface RuntimeOutputMetadata {
  messageId?: string
  completion?: 'explicit'
  completedText?: string
  /** Set on text-end / reasoning-end when an unfinished response was replaced by an internal retry. */
  superseded?: true
}

export interface RuntimeMessageMetadataPart {
  type: 'message-metadata'
  metadata: Record<string, unknown>
}

/**
 * A message added with `inject` reached the agent, at this point in the stream:
 * whatever streamed before it, the agent wrote without having seen it. `id` is the
 * one passed to `inject`. Providers that cannot tell when that happens never emit it.
 */
export interface RuntimeInjectedInputPart {
  type: 'injected-input'
  id: string
  text: string
  /**
   * Not something the person sent: an automated event (a background task settling, a
   * monitor's output) the runtime handed the agent mid-turn. It marks where the agent
   * read it the same way, but is never the answer to a question or a queued steer.
   */
  notice?: true
}

export type RuntimeStreamPart = RuntimeTextStreamPart | RuntimeMessageMetadataPart | RuntimeInjectedInputPart

/** Settings a live session can be asked to change without being rebuilt. */
export interface SessionPatch<Mode extends string = string, Effort extends string = string> {
  model?: string
  mode?: Mode
  effort?: Effort
  /**
   * Fast mode. Unlike the fields above, `undefined` here is a VALUE — it means
   * "not fast" — so a provider must test `'serviceTier' in patch` rather than
   * truthiness, or turning fast mode back off will silently do nothing.
   */
  serviceTier?: ServiceTier
}

/** Which requested fields the session actually applied — see `AgentSession.set`. */
export type SessionPatchApplied = Array<keyof SessionPatch>

/**
 * Why a session is being torn down.
 *
 * `'rebuild'` means the very same conversation is about to get a fresh session,
 * because something the runtime cannot change in place moved (e.g. the MCP map).
 * State the conversation still needs — a side chat's forked session, say —
 * must survive it. `'discard'` is the end of the conversation itself: the chat is
 * going away, and everything it owns can go with it.
 */
export type SessionCloseReason = 'discard' | 'rebuild'

/** A provider rejected injection before enqueueing or sending anything. Safe to retry later. */
export class RuntimeInjectionUnavailableError extends Error {}

/**
 * Work a session runs as a task of its own (Claude Code's task list): shell
 * commands, sub-agents, workflows, monitors. A background `Agent` is keyed for
 * its chat card by `toolUseId` — the spawning tool call.
 *
 * Claude Code registers a foreground command only once it has run for a few
 * seconds, so quick commands never appear here. Housekeeping tasks the CLI marks
 * ambient are left out.
 */
export interface RuntimeBackgroundTask {
  /** The provider's task id; for a Claude Code sub-agent this is also its transcript id. */
  taskId: string
  /** The tool call that started it, when one did. */
  toolUseId?: string
  /** The provider's task kind — Claude Code: `local_bash`, `local_agent`, `local_workflow`, `monitor`, `mcp_task`… */
  taskType: string
  /**
   * Running apart from the turn: launched in the background, or moved there
   * later. A foreground task's tool call is still waiting on it.
   */
  backgrounded: boolean
  description: string
  /** The command line, for tasks a shell command started. */
  command?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  /** Tool calls the sub-agent has made so far. */
  toolUses?: number
  lastToolName?: string
  /** A one-line progress summary while running; the final report once finished. */
  summary?: string
  startedAt: number
  endedAt?: number
}

/** Claude Code's control over its task list (`native.tasks`). */
export interface TaskControl {
  /** Stop a running task; its list entry settles as `stopped`. */
  stop(taskId: string): Promise<void>
  /**
   * What a shell task has printed: the live tail of a background command's
   * output file, or a finished foreground command's result. `null` when there
   * is nothing to read (not a shell task, or a foreground command still running).
   */
  output(taskId: string): Promise<string | null>
  /** Drop every finished task from the list. */
  clearFinished(): void
}

/**
 * What a session does while no `send()` is open.
 *
 * `tasks` is a level signal: the session's whole background-task list after any
 * change, never a delta. `turn` is a reply the agent started on its own — Claude
 * Code answers a finished background agent without being asked — handed over as
 * the same parts a `send()` would yield, ending when the reply does.
 */
export type RuntimeBackgroundEvent =
  | { type: 'tasks'; tasks: RuntimeBackgroundTask[] }
  | { type: 'turn'; parts: AsyncIterable<RuntimeStreamPart> }
  /**
   * A guess at what the user will type next, offered once a turn has ended
   * (Claude Code's prompt suggestions). It arrives after the turn's stream has
   * closed, so it cannot ride on it.
   */
  | { type: 'prompt-suggestion'; text: string }

/** A persisted thread goal the agent pursues on its own (`features.goal`). */
export interface GoalControl {
  /** The current goal, or null when there is none. */
  get(): Promise<RuntimeGoal | null>
  /** Update persisted status. Activating may start work; use run() to stream the pursuit. */
  setStatus(status: 'active' | 'paused'): Promise<RuntimeGoal | null>
  clear(): Promise<void>
  /**
   * Make `objective` the active goal and stream the autonomous pursuit — one or
   * more agent-initiated turns — until it is met, paused or the signal aborts.
   */
  run(objective: string, options?: SendOptions): AsyncIterable<RuntimeStreamPart>
}

/** One MCP server as a session sees it — what a Session panel lists. */
export interface McpServerInfo {
  name: string
  /** The provider's own status word: `connected`, `failed`, `needs-auth`, `disabled`, `pending`, … */
  status: string
  transport?: string
  error?: string
  toolCount?: number
}

/** Read-only MCP status (Codex). */
export interface McpStatusControl {
  list(): Promise<McpServerInfo[]>
  listTools?(name: string): Promise<Array<{ name: string; description?: string }>>
}

/** MCP status plus live control (Claude Code, OpenCode). */
export interface McpControl extends McpStatusControl {
  reconnect(name: string): Promise<void>
  toggle(name: string, enabled: boolean): Promise<void>
}

/** What a session currently runs with, as it reports it. */
export type SessionState = Partial<
  Pick<
    ProviderDescriptor,
    | 'currentModelId'
    | 'currentModeId'
    | 'currentThinkingLevel'
    | 'thinkingLevels'
    | 'currentServiceTier'
    | 'slashCommands'
  >
>

/**
 * A live conversation with one agent. Every provider implements the required
 * members; the optional ones follow the provider's `features`. `Native` is what
 * only this provider can do (see `native`).
 */
export interface AgentSession<Native = unknown> {
  /** The provider-native session id — known once the first turn starts. Store it, pass it back as `resume`. */
  readonly id: string | undefined
  /** Reports native IDs as soon as the provider opens a session. Read id for an already open session. */
  onSessionId?(listener: (id: string) => void): () => void
  /** Run one turn. The agent keeps its own history; pass only this turn's input. */
  send(input: AgentInput, options?: SendOptions): AsyncIterable<RuntimeStreamPart>
  abort(): void
  close(reason?: SessionCloseReason): Promise<void>
  /** Answer a `tool-approval-request`. True when it was still pending and the agent took the answer. */
  respond(approvalId: string, decision: PermissionDecision): boolean
  /**
   * Add a message to the turn that is running (`features.injection`). Throws
   * `RuntimeInjectionUnavailableError` when there is no turn to add it to.
   * With an `id`, the stream marks where the agent took the message in with an
   * `injected-input` part carrying that id (see `RuntimeInjectedInputPart`).
   */
  inject?(text: string, options?: InjectOptions): Promise<void>
  /**
   * Strict active-execution insertion. Never interrupts or starts a run. Input with
   * images goes in the same way; a provider whose engine only steers text delivers
   * that input as a followup instead, and says so in the receipt's `mode`.
   */
  steer?(input: AgentInput, options?: InjectOptions): Promise<InputDeliveryReceipt>
  /**
   * Take back a steer the agent has not read yet (`features.steerWithdraw`), by the
   * `id` it was sent with. False when the agent already has it, so it still counts.
   */
  withdrawSteer?(id: string): Promise<boolean>
  /**
   * Interrupt what the agent is doing so it reads a waiting steer right away
   * (`features.steerSendNow`). The reply goes on in the same stream; other waiting
   * steers go in along with it. False when the agent already has the message.
   */
  sendSteerNow?(id: string): Promise<boolean>
  /** Process after the current turn. Its output remains in the current execution stream. */
  followup?(input: AgentInput, options?: InjectOptions): Promise<InputDeliveryReceipt>
  /**
   * Change model / permission mode / effort on a live session (`features.dynamicSwitch`).
   *
   * Returns the subset it actually applied in place. Support differs by provider,
   * so a caller tracking what a session runs with must record only what came back,
   * and rebuild for the rest.
   */
  set?(patch: SessionPatch): Promise<SessionPatchApplied>
  state?(): SessionState
  /** Where the context window is going, by category (`features.contextUsage`). */
  contextUsage?(): Promise<DetailedContextUsage | null>
  /** The thread goal (`features.goal`). */
  readonly goal?: GoalControl
  /**
   * Receive what the session does between turns (see `RuntimeBackgroundEvent`).
   * Without a listener a provider drops that output. Returns the unsubscribe.
   */
  onBackground?(listener: (event: RuntimeBackgroundEvent) => void): () => void
  /**
   * Guess the user's next message, between turns, with an extra model request —
   * for providers that only guess when asked (others push `prompt-suggestion`).
   * Null when there is nothing to offer; never throws.
   */
  suggestPrompt?(signal?: AbortSignal): Promise<string | null>
  /** What only this provider can do — MCP server control, sub-agent transcripts, … */
  readonly native?: Native
}

/**
 * A provider instance, as a provider implements it. `createSession` takes the
 * provider's full options (`SessionOptions` plus its own block); a method, so
 * instances with narrower options still fit the general type.
 */
export interface RuntimeProviderFactory<Options extends SessionOptions = SessionOptions, Native = unknown> {
  readonly providerInfo: ProviderInfo
  getDescriptor(): Promise<ProviderDescriptor>
  createSession(options: Options): Promise<AgentSession<Native>>
  /** Pre-fetch provider metadata (models, account, commands) without starting a session */
  fetchInitInfo?(force?: boolean): Promise<void>
}

export interface ProviderInfo {
  id: string
  label: string
  logo: string
}

/**
 * An error whose message is written for the user rather than for a log.
 *
 * The AI SDK replaces stream errors with a generic notice, which is right for
 * internal failures but wrong for the few we author deliberately — "this side
 * chat expired", say. Hosts forward the message of these and mask everything
 * else, so a provider can speak to the user without opening a channel for
 * arbitrary internals to leak out.
 */
export class UserFacingRuntimeError extends Error {
  readonly userFacing = true as const

  constructor(message: string) {
    super(message)
    this.name = 'UserFacingRuntimeError'
  }
}

export function isUserFacingRuntimeError(error: unknown): error is UserFacingRuntimeError {
  return error instanceof Error && (error as { userFacing?: unknown }).userFacing === true
}

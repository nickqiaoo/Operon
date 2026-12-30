import type * as acp from '@agentclientprotocol/sdk/unstable'
import type {
  DetailedContextUsage,
  Model,
  Mode,
  ProviderFeatures,
  RuntimeTextStreamPart,
  ThinkingLevel,
} from '../../types.js'

/** The AI-SDK `finish-step` usage shape the mapper reports for a turn. */
export type AcpUsage = Extract<RuntimeTextStreamPart, { type: 'finish-step' }>['usage']

/** Result of resolving the model list for a provider descriptor. */
export interface AcpModelDiscovery {
  models: Model[]
  fallback?: boolean
  currentModelId: string
}

/**
 * The model list on a `session/new` response. ACP 1.x moved model choice to `configOptions`
 * (category `model`) and dropped this field from its types, but Cursor and Antigravity still
 * send it. Keep that extension when reading responses through `ClientContext.request`.
 */
export interface AcpSessionModelState {
  availableModels: Array<{
    modelId: string
    name: string
    description?: string | null
    _meta?: Record<string, unknown>
  }>
  currentModelId: string
}

export type AcpNewSessionResponse = acp.NewSessionResponse & { models?: AcpSessionModelState | null }

/**
 * What a one-shot handshake yielded for model discovery. `initialize` is present
 * when `modelProbe` is 'initialize' or 'session'; `session` only when 'session'.
 * Both are null when `modelProbe` is 'none' or the probe failed.
 */
export interface AcpDiscoveryContext {
  initialize: acp.InitializeResponse | null
  session: AcpNewSessionResponse | null
  /**
   * Commands the agent pushed during the probe, when `probeCommands` is set.
   * Null when not requested, unsupported, or the push never arrived.
   */
  commands: acp.AvailableCommand[] | null
  /** Each model's own reasoning efforts, when `probeModelEfforts` is set and they could be read. */
  modelEfforts?: ReadonlyMap<string, AcpModelEfforts>
}

/** The reasoning efforts one model offers; no levels = it has no such choice. */
export interface AcpModelEfforts {
  thinkingLevels: ThinkingLevel[]
  currentThinkingLevel: string | undefined
}

/** How far the descriptor probe goes to discover a provider's model list. */
export type AcpModelProbe = 'none' | 'initialize' | 'session'

/**
 * Per-provider configuration for an ACP-backed runtime. The shared ACP session
 * handles the protocol (spawn → initialize → newSession → prompt/cancel and the
 * `session/update` + `session/request_permission` callbacks); each provider only
 * supplies its CLI invocation, UI modes, and how to read its model list.
 */
export interface AcpProviderConfig {
  readonly providerId: string
  /** Key passed to `RuntimeHost.resolveCliPath` (e.g. 'grok', 'kimi', 'cursor'). */
  readonly cliId: string
  readonly label: string
  readonly logo: string
  /** Args after the binary that start the ACP stdio server (e.g. ['agent','stdio'] or ['acp']). */
  readonly agentArgs: string[]
  /**
   * Extra args that make the agent run `command` before each tool call (see
   * `SessionOptions.toolHook`), without touching the user's own configuration.
   */
  readonly toolHookArgs?: (command: string) => Promise<string[]>
  /**
   * Command to spawn when `resolveCliPath(cliId)` returns undefined (provider not
   * wired into the host's CLI-path registry). Resolved from PATH by the OS.
   */
  readonly fallbackCommand?: string
  /**
   * Last-chance fixup of the environment the agent process is spawned with.
   * Only for agents with environment quirks of their own — the shared
   * `RuntimeContext.env` already merges shell, process, host and session env, and
   * that is what every other provider gets. Applied to both the probe and the
   * real session so they cannot diverge.
   */
  readonly patchEnv?: (env: Record<string, string>) => Record<string, string> | Promise<Record<string, string>>
  /** UI modes surfaced in the descriptor; each `id` must be a valid ACP `modeId`. */
  readonly modes: Mode[]
  readonly defaultModeId: string
  /** Optional host-only mode. Run the agent in its default mode and approve each tool request once. */
  readonly hostBypassMode?: Mode
  /**
   * Mode ids the agent used to have → the ones that replaced them. Chats, agents
   * and queued messages keep the mode they were saved with, and sending an id
   * the agent no longer knows fails the turn.
   */
  readonly modeAliases?: Readonly<Record<string, string>>
  readonly defaultModelId: string
  readonly features: ProviderFeatures
  /**
   * How far `getDescriptor` spawns to discover models: 'none' resolves statically
   * without spawning; 'initialize' runs a one-shot `initialize`; 'session' also
   * runs `newSession` (for agents that only advertise models per session).
   */
  readonly modelProbe: AcpModelProbe
  /**
   * Discover the agent's slash commands during the descriptor probe, so the `/`
   * menu is populated before the user's first message rather than after it.
   *
   * Commands are *pushed* after `session/new`, so this deepens the probe to a
   * session even when `modelProbe` is 'initialize' — for Grok that costs ~1.3s
   * on top of initialize, and the push itself lands ~10ms after newSession
   * returns. Leave unset for agents whose commands aren't worth that.
   */
  readonly probeCommands?: boolean
  /**
   * Read every model's reasoning efforts during the descriptor probe, for agents
   * where they differ by model. ACP only says what the *current* model offers, so
   * this selects each in turn on the throwaway session — set it only for agents
   * that answer locally and don't save the selection as the user's default.
   */
  readonly probeModelEfforts?: boolean
  /** Resolve the model list from a completed handshake (see AcpDiscoveryContext). */
  extractModels(ctx: AcpDiscoveryContext, preferredModelId?: string): AcpModelDiscovery
  /**
   * Rewrite a tool call's title, which names the tool in the UI. For agents that
   * spell MCP calls their own way; `mcpServers` are the names this session passed.
   */
  toolTitle?(title: string, mcpServers: readonly string[]): string
  /** Decode a provider's structured MCP permission request. Never infer identity from display text alone. */
  permissionMcpTool?(call: acp.ToolCallUpdate): { server: string; tool: string } | undefined
  /** Agent-specific fallback when the prompt response omits its optional usage field. */
  parseUsage?(meta: Record<string, unknown> | undefined): AcpUsage | undefined
  /**
   * Read the *current context size* off a `session/update` notification's `_meta`.
   *
   * This is deliberately not derived from `parseUsage`: a turn's `inputTokens` is
   * summed across every model call it made, and each call re-sends the whole
   * context (mostly as cache reads). A 5-call turn over a 15K context reports
   * ~74K input — so using it as context occupancy over-reports by roughly the
   * model-call count and blows past 100% on long turns. Agents that expose a
   * live context gauge report it here instead; the rest surface no percentage.
   */
  parseContextTokens?(meta: Record<string, unknown> | undefined): number | undefined
  /**
   * Classify one entry of `available_commands_update` as a skill or a plain
   * command. `name`/`description` are standard ACP, but nothing in the protocol
   * says what a command *is* — agents that ship skills mark them on the entry's
   * `_meta` extension point in their own shape. Return undefined to leave an
   * entry as a plain command; omit the hook to classify every entry that way.
   */
  classifyCommand?(command: acp.AvailableCommand): 'skill' | 'command' | undefined
  /**
   * `_meta` that hands session instructions to an agent predating ACP's
   * standard `systemPrompt` (Antigravity's `_meta.antigravity.systemPrompt`).
   *
   * Only consulted when the agent does not advertise
   * `sessionCapabilities.systemPrompt`; return undefined when this agent (or
   * this version of it, judging by `initialize`) cannot take them either, and
   * the instructions fall back to a preamble on the first prompt.
   */
  systemPromptMeta?(instructions: string, initialize: acp.InitializeResponse): Record<string, unknown> | undefined
  /**
   * How this agent takes a message into the turn it is running. Required for
   * `features.steer`: agents disagree on what a second `session/prompt` does
   * (steer, queue, reject), so there is no default to assume.
   */
  readonly steering?: AcpSteering
  /**
   * The agent tags each model response with a per-step `messageId` on text /
   * thought chunks and emits `usage_update` (or a tool call) when a response
   * finishes normally. When a new `messageId` arrives before the previous
   * response settled, the earlier unfinished text/reasoning came from an
   * internal retry and is marked superseded.
   */
  readonly supersedeUnsettledMessage?: boolean
  /**
   * Title of the agent's own ask-the-user tool, when it reports the call and then
   * asks through `elicitation/create` with the same id. The call is held back so
   * the question is not listed twice.
   */
  readonly questionToolTitle?: string
  /**
   * Recognize, among the agent's private notifications about this session, the
   * one saying its model request failed and is being retried. Return the attempt,
   * null once the retries are over (given up, or the request went through), and
   * undefined for every other notification. ACP has no such update; without this
   * a turn stuck retrying looks like one that hangs.
   */
  retryState?(method: string, params: Record<string, unknown>): AcpRetryState | null | undefined
  /**
   * Where the session's context window is going, by category, asked of the agent
   * through a method of its own (sets `features.contextUsage`). Null when the
   * agent has nothing to report yet.
   */
  contextUsage?(
    request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
    session: { sessionId: string; modelId: string },
  ): Promise<DetailedContextUsage | null>
}

/** One automatic retry of the model request a turn is waiting on. */
export interface AcpRetryState {
  attempt: number
  maxAttempts: number
  reason?: string
  /** Epoch ms of the next try, when the agent says. */
  retryAt?: number
}

/** A turn the agent runs without a `session/prompt` of ours behind it. */
export type AcpOwnTurnEvent =
  | { type: 'started'; id: string }
  | { type: 'ended'; id: string; stopReason: acp.StopReason; meta?: Record<string, unknown>; error?: string }

export interface AcpSteering {
  /**
   * Hand the message over through a method of the agent's own; resolves once the
   * agent has accepted it and throws when it refuses. Without this, a second
   * `session/prompt` steers (the agent answers the earlier one and carries on).
   * Text only: input with images waits for the turn to end instead.
   */
  deliver?(
    request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
    message: { sessionId: string; text: string; id: string },
  ): Promise<void>
  /**
   * Recognize, among the agent's private notifications, the turn it starts by
   * itself for a message `deliver` handed over just as the running turn ended.
   */
  ownTurn?(method: string, params: Record<string, unknown>): AcpOwnTurnEvent | undefined
  /** Which model response a `session/update` belongs to, when its `_meta` says. */
  responseId?(meta: Record<string, unknown> | undefined): string | undefined
  /** The agent reports `usage_update` at the end of every model response. */
  readonly usageEndsResponse?: boolean
}

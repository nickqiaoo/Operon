import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { Model, Mode, ProviderFeatures, RuntimeTextStreamPart } from '../../types.js'

/** The AI-SDK `finish-step` usage shape the mapper reports for a turn. */
export type AcpUsage = Extract<RuntimeTextStreamPart, { type: 'finish-step' }>['usage']

/** Result of resolving the model list for a provider descriptor. */
export interface AcpModelDiscovery {
  models: Model[]
  currentModelId: string
}

/**
 * The model list on a `session/new` response. ACP 1.x moved model choice to `configOptions`
 * (category `model`) and dropped this field from its types, but Cursor and Antigravity still
 * send it. Keep that extension when reading responses through `ClientContext.request`.
 */
export interface AcpSessionModelState {
  availableModels: Array<{ modelId: string; name: string; description?: string | null; _meta?: Record<string, unknown> }>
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
}

/** One quota bucket, as an agent reports it (e.g. "Weekly Limit Remaining" of "Gemini Models"). */
export interface AcpQuotaBucket {
  /** The model group the bucket belongs to. */
  group: string
  /** The agent's own name for the window. */
  label: string
  /** 0-100; absent when the agent reports no fraction (an absolute count, "Available"). */
  remainingPercent?: number
  /** Epoch ms. */
  resetsAt?: number
  disabled?: boolean
}

/** Account quota read through the agent (see `AcpProviderConfig.accountUsage`). */
export interface AcpAccountUsage {
  buckets: AcpQuotaBucket[]
  /** Epoch ms of the read. */
  fetchedAt: number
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
  /** Resolve the model list from a completed handshake (see AcpDiscoveryContext). */
  extractModels(ctx: AcpDiscoveryContext, preferredModelId?: string): AcpModelDiscovery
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
   * Read account quota by running one of the agent's own slash commands.
   *
   * ACP has no quota method, and an agent's credentials are its own — operon
   * never uses them to call the agent's backend. An agent that reports quota
   * does it as a command reply meant for people (Antigravity's `/usage`), so the
   * shared layer runs `command` on a session of its own and hands the reply
   * text to `parse`. Return `[]` when the reply says there is no quota to show
   * (signed in a way that has none) — that clears the last reading — and null
   * when it cannot be read, which keeps it.
   */
  readonly accountUsage?: {
    readonly command: string
    parse(reply: string): AcpQuotaBucket[] | null
  }
}

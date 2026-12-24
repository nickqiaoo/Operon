import { randomUUID } from 'crypto'
import type {
  PermissionDecision,
  ProviderInfo,
  RuntimeBackgroundEvent,
  RuntimeProviderFactory,
  AgentSession,
  SessionCloseReason,
  SessionPatch,
  SessionPatchApplied,
  Runtime,
} from '@operon/agent-runtime'
import { sessionCliPath } from '../cli-path-config.js'
import { wslMcpServers } from './wsl-mcp.js'
import type { HostSessionOptions } from './session-options.js'
import { ChangeJournal } from '../rewind/index.js'

export interface ActiveRequest {
  requestId: string
  abortController: AbortController
}

/** One chat's live session, and the options it was built with (its reuse fingerprint). */
export interface SessionRecord {
  chatId: number
  providerId: string
  runtime: AgentSession
  cliPath?: string
  params: HostSessionOptions
  createdAt: number
  activeRequest: ActiveRequest | null
}

/**
 * The settings an ordinary conversation actually changes, and the only ones a live
 * session has any chance of absorbing (`AgentSession.set`). Kept out of the
 * structural key below: a difference here is an invitation to reconfigure, not a
 * reason to rebuild. Whether the reconfigure sticks is up to the runtime, which
 * reports back which fields it applied.
 */
const RECONFIGURABLE_FIELDS = ['model', 'mode', 'effort', 'serviceTier'] as const

type ReconfigurableField = (typeof RECONFIGURABLE_FIELDS)[number]

/**
 * Fields where `undefined` is a value rather than "not specified".
 *
 * For a model or a mode, a missing value means the caller is not asking for a
 * change. Fast mode is the opposite: absent IS the off state, so switching it off
 * arrives as `serviceTier: undefined` and has to be forwarded, not skipped.
 */
const CLEARABLE_FIELDS = new Set<ReconfigurableField>(['serviceTier'])

/**
 * Write one reconfigurable field into whichever of the two shapes carries it.
 *
 * `SessionPatch` and `HostSessionOptions` declare these four fields
 * identically, but indexing either with a union key severs the tie between the key
 * and its value type — `serviceTier` is `'fast'` where the rest are plain strings —
 * and TypeScript refuses the write. The generic pins both sides to one `K`.
 */
function setField<K extends ReconfigurableField>(
  target: SessionPatch | HostSessionOptions,
  field: K,
  value: HostSessionOptions[K],
): void {
  Object.assign(target, { [field]: value })
}

/**
 * Everything that is baked in at session creation. A difference here cannot be
 * expressed by the running session at all, so it forces a rebuild.
 *
 * In practice none of these move during a conversation — cwd is the workspace, env
 * is fixed, and mcpServers is derived from ids that do not change for a given chat
 * (it moves only when the user edits MCP settings, which is meant to rebuild).
 */
const buildStructuralKey = (params: HostSessionOptions): string =>
  JSON.stringify({
    cwd: params.cwd,
    env: params.env ?? {},
    // Model, mode, effort and service tier go through `set`, not this key.
    // Claude applies live SDK controls; Codex includes them in `turn/start`.
    // MCP config is a session capability. In particular, operon_cua_repl contains the
    // conversation id in its URL; reusing a session with a different map would
    // silently leave the agent connected to the wrong persistent kernel.
    mcpServers: params.mcpServers ?? {},
    mcpAutoApprove: params.mcpAutoApprove ?? [],
    coordinationOnly: params.coordinationOnly,
    allowFileTools: params.allowFileTools,
    writableDirs: params.writableDirs ?? [],
    privateMemory: params.privateMemory,
    // Each provider's own options block is baked in at creation too (Codex's
    // disabled servers and sandbox, OpenCode's caller tag).
    codex: params.codex ?? {},
    opencode: params.opencode ?? {},
    sshEnvironment: params.operon?.sshEnvironment,
    // NOTE: instructions is intentionally excluded. For a given chat it is stable:
    // a workspace chat gets the spec hint from its first message on (chat-flow
    // resolves sourceChatId before the session exists), and a channel agent's
    // persona is what it was when the session was built. The trade-off taken is
    // that editing a persona no longer forces a rebuild — the new one lands when
    // that session is next rebuilt for some other reason. It IS still part of the
    // Operon harness key, so two personas never share a harness.
    // NOTE: sessionId is intentionally excluded — it is runtime state produced by
    // the session (thread ID, Gemini session ID, etc.), not a configuration input.
    // Including it here caused the session to be destroyed and recreated on the
    // second message (key changes from '' → actual ID), which killed the
    // underlying process / cleaned up session files, making resume impossible.
  })

export class SessionManager {
  private sessions = new Map<number, SessionRecord>()
  private externalPermissionResolver:
    | ((chatId: number, approvalId: string, decision: PermissionDecision) => boolean)
    | null = null
  private backgroundHandler: ((chatId: number, event: RuntimeBackgroundEvent) => void) | null = null
  private providerEnv: ((providerId: string) => Record<string, string> | undefined) | null = null

  constructor(readonly runtime: Runtime) {}

  createProvider(providerId: string): RuntimeProviderFactory {
    return this.runtime.provider(providerId)
  }

  private localSession(providerId: string, requested: HostSessionOptions, current?: SessionRecord) {
    const params = this.withProviderEnv(providerId, requested)
    if (process.platform !== 'win32' || (providerId !== 'claude-code' && providerId !== 'codex')) return { params }
    const source = params.resume ?? params.fork?.from
    const cliPath = (source && sessionCliPath(providerId, source))
      || (current?.providerId === providerId && current.cliPath)
      || this.runtime.context.resolveBinary(providerId)
    if (!cliPath || !params.mcpServers) return { cliPath, params }
    return { cliPath, params: { ...params, mcpServers: wslMcpServers(params.mcpServers, cliPath) } }
  }

  async createStandaloneSession(providerId: string, requested: HostSessionOptions): Promise<AgentSession> {
    const { params, cliPath } = this.localSession(providerId, requested)
    return this.runtime.provider(providerId, cliPath).createSession(params)
  }

  /**
   * Variables the host adds to every session of a provider (Operon's Claude Code
   * switches). Merged under the caller's own `env`, so they are part of the
   * structural key: when they change, a live session is rebuilt on its next turn.
   */
  setProviderEnv(resolve: (providerId: string) => Record<string, string> | undefined): void {
    this.providerEnv = resolve
  }

  private withProviderEnv(providerId: string, params: HostSessionOptions): HostSessionOptions {
    const extra = this.providerEnv?.(providerId)
    if (!extra || Object.keys(extra).length === 0) return params
    return { ...params, env: { ...extra, ...(params.env ?? {}) } }
  }

  listProviders(): ProviderInfo[] {
    return this.runtime.providers()
  }

  hasProvider(providerId: string): boolean {
    return this.runtime.has(providerId)
  }

  /**
   * Let the embedding host resolve permission requests that originate outside a
   * provider stream (for example Browser Use inside the shared operon_cua_repl MCP).
   */
  setExternalPermissionResolver(
    resolver: (chatId: number, approvalId: string, decision: PermissionDecision) => boolean,
  ): void {
    this.externalPermissionResolver = resolver
  }

  /**
   * Route what sessions do between turns — background sub-agents, replies the
   * agent starts on its own — to the host, tagged with the chat they belong to.
   * Applies to sessions created after the call.
   */
  setBackgroundHandler(handler: (chatId: number, event: RuntimeBackgroundEvent) => void): void {
    this.backgroundHandler = handler
  }

  *findByProvider(providerId: string): Iterable<SessionRecord> {
    for (const session of this.sessions.values()) {
      if (session.providerId === providerId) {
        yield session
      }
    }
  }

  /**
   * The live record whose runtime reports `sessionId` as its provider session — how a
   * host maps a framework session back to its chat before the id is persisted on the
   * chat row (that only happens once the turn ends). Linear scan: a handful of sessions.
   */
  findBySessionId(sessionId: string): SessionRecord | undefined {
    for (const record of this.sessions.values()) {
      if (record.runtime.id === sessionId) return record
    }
    return undefined
  }

  async getOrCreate(chatId: number, providerId: string, requested: HostSessionOptions): Promise<SessionRecord> {
    const current = this.sessions.get(chatId)
    const { params, cliPath } = this.localSession(providerId, requested, current)
    const reusable =
      current !== undefined &&
      current.providerId === providerId &&
      current.cliPath === cliPath &&
      buildStructuralKey(current.params) === buildStructuralKey(params)

    // Same shape of session — the only differences can be model / mode / effort, so
    // ask the runtime to take them in place. Rebuilding for these is what used to
    // tear down the CLI subprocess and reconnect every MCP server on a plain
    // "switch model and keep talking".
    if (reusable && (await this.reconfigure(current, params))) {
      return current
    }

    if (current) {
      // Same conversation, new session — tell the runtime so it keeps whatever the
      // conversation still needs (a side chat's fork) rather than cleaning it up.
      await this.destroy(chatId, 'rebuild')
    }

    const runtime = await this.runtime.provider(providerId, cliPath).createSession(params)
    const record: SessionRecord = {
      chatId,
      cliPath,
      providerId,
      runtime,
      params,
      createdAt: Date.now(),
      activeRequest: null,
    }
    this.sessions.set(chatId, record)
    runtime.onBackground?.((event) => {
      // A rebuilt session's stragglers must not overwrite what its successor reports.
      if (this.sessions.get(chatId)?.runtime !== runtime) return
      this.backgroundHandler?.(chatId, event)
    })
    return record
  }

  /**
   * Try to bring a live session up to `next` without rebuilding it.
   *
   * Returns true only if the session now matches `next` in every reconfigurable
   * field — either because nothing differed, or because the runtime confirmed it
   * applied each difference. A partial result returns false and the caller rebuilds:
   * a session that took the new model but not the new effort is not the session the
   * request asked for, and pretending otherwise would silently drop the setting.
   */
  private async reconfigure(session: SessionRecord, next: HostSessionOptions): Promise<boolean> {
    const patch: SessionPatch = {}
    const changed: SessionPatchApplied = []
    for (const field of RECONFIGURABLE_FIELDS) {
      const value = next[field]
      if (value === session.params[field]) continue
      if (value === undefined && !CLEARABLE_FIELDS.has(field)) continue
      setField(patch, field, value)
      changed.push(field)
    }
    if (changed.length === 0) return true
    if (typeof session.runtime.set !== 'function') return false

    const applied = await session.runtime.set(patch)
    if (!changed.every((field) => applied.includes(field))) return false

    Object.assign(session.params, patch)
    return true
  }

  /**
   * Fold a successful `set` back into the record's params.
   *
   * The stored params are the reuse fingerprint. Switching model
   * or mode on a live session without updating them leaves the record describing a
   * configuration the session no longer has, so the very next turn compares the new
   * request against a stale key, decides the session is incompatible, and destroys
   * it — throwing away exactly the session the hot switch just avoided rebuilding.
   */
  applyDynamicParams(chatId: number, patch: SessionPatch, applied: SessionPatchApplied): void {
    const session = this.sessions.get(chatId)
    if (!session) return
    // Only fold in what the session confirmed it changed. Recording a rejected
    // field would suppress the fallback needed to apply that setting.
    for (const field of applied) {
      const value = patch[field]
      // `serviceTier: undefined` is fast mode being switched off — a real applied
      // value, not a missing one — so it has to be folded in like any other.
      if (value === undefined && !CLEARABLE_FIELDS.has(field)) continue
      setField(session.params, field, value)
    }
  }

  startRequest(chatId: number, requestId?: string): ActiveRequest {
    const session = this.sessions.get(chatId)
    if (!session) {
      throw new Error(`No session found for chatId: ${chatId}`)
    }

    if (session.activeRequest) {
      session.activeRequest.abortController.abort()
    }

    const nextRequest: ActiveRequest = {
      requestId: requestId ?? randomUUID(),
      abortController: new AbortController(),
    }
    session.activeRequest = nextRequest
    return nextRequest
  }

  finishRequest(chatId: number, requestId: string): void {
    const session = this.sessions.get(chatId)
    if (!session) return
    if (session.activeRequest?.requestId === requestId) {
      session.activeRequest = null
    }
  }

  /** The chat whose live session has this provider-native id. */
  findChat(providerId: string, nativeId: string): number | undefined {
    for (const [chatId, session] of this.sessions) {
      if (session.providerId === providerId && session.runtime.id === nativeId) return chatId
    }
  }

  resolvePermission(chatId: number, approvalId: string, decision: PermissionDecision): boolean {
    ChangeJournal.approvalAnswered(chatId, approvalId, decision.type !== 'deny')
    if (this.externalPermissionResolver?.(chatId, approvalId, decision)) return true
    const session = this.sessions.get(chatId)
    if (!session) {
      return false
    }
    return session.runtime.respond(approvalId, decision)
  }

  get(chatId: number): SessionRecord | undefined {
    return this.sessions.get(chatId)
  }

  async destroy(chatId: number, reason: SessionCloseReason = 'discard'): Promise<void> {
    const session = this.sessions.get(chatId)
    if (!session) return
    if (session.activeRequest) {
      session.activeRequest.abortController.abort()
    }
    // A quick reopen can create the next session while Codex acknowledges the unsubscribe.
    this.sessions.delete(chatId)
    // Clear its task list before a replacement can publish its own.
    this.backgroundHandler?.(chatId, { type: 'tasks', tasks: [] })
    await session.runtime.close(reason)
  }

  async destroyAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys())
    await Promise.all(ids.map((chatId) => this.destroy(chatId)))
  }
}

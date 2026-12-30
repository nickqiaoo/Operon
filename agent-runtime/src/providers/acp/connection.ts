import { cliInvocation } from '../../local-cli.js'
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { Readable, Transform, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk/unstable'
import { logProviderRaw } from '../../provider-raw-log.js'

/** ACP protocol version negotiated on `initialize` (v1 is current). */
export const ACP_PROTOCOL_VERSION = 1

/**
 * Proprietary `session/update` variants some agents emit (e.g. cursor-agent's
 * `session_info_update` title) that aren't in the ACP schema. The SDK rejects
 * unknown variants with a noisy per-turn `console.error`, so we drop these lines
 * before they reach its parser. Conservative blacklist — only known-proprietary
 * variants, never a real one, so a future SDK bump can't be starved.
 */
const DROPPED_SESSION_UPDATES = new Set(['session_info_update'])

/**
 * Rewrite one stdout line before the SDK parses it: `null` drops it, a string
 * replaces it.
 *
 * Besides dropping proprietary variants, this repairs `tool_call_update`s whose
 * `rawOutput` is not an object. The schema requires an object and the SDK
 * rejects the whole notification otherwise — antigravity sends a bare string
 * (`"Tool execution failed"`) for search_directory / find_file, so their
 * completed/failed status never arrived and those calls spun forever in the UI.
 * Wrapping it as `{ output }` keeps the text where the event mapper looks.
 */
export function rewriteLine(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed) return line
  let msg: { method?: unknown; params?: { update?: Record<string, unknown> } }
  try {
    msg = JSON.parse(trimmed) as typeof msg
  } catch {
    // Unparseable line — leave it for the SDK to handle/report.
    return line
  }
  if (msg.method !== 'session/update') return line
  const update = msg.params?.update
  if (!update) return line
  const variant = update.sessionUpdate
  if (typeof variant === 'string' && DROPPED_SESSION_UPDATES.has(variant)) return null
  const rawOutput = update.rawOutput
  if (
    (variant === 'tool_call' || variant === 'tool_call_update') &&
    rawOutput !== undefined &&
    rawOutput !== null &&
    (typeof rawOutput !== 'object' || Array.isArray(rawOutput))
  ) {
    update.rawOutput = { output: typeof rawOutput === 'string' ? rawOutput : JSON.stringify(rawOutput) }
    return `${JSON.stringify(msg)}${line.endsWith('\n') ? '\n' : ''}`
  }
  return line
}

/** Newline-delimited passthrough that drops or repairs notification lines. */
function createNotificationFilter(): Transform {
  let buffer = ''
  return new Transform({
    transform(chunk, _enc, cb) {
      buffer += chunk.toString('utf8')
      let out = ''
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index + 1)
        buffer = buffer.slice(index + 1)
        out += rewriteLine(line) ?? ''
      }
      cb(null, out)
    },
    flush(cb) {
      cb(null, buffer ? (rewriteLine(buffer) ?? '') : '')
    },
  })
}

/** Callbacks for one conversation. Every ACP message carries the session it
 *  belongs to, so a connection can serve several of these at once. */
export interface AcpSessionCallbacks {
  onSessionUpdate(params: acp.SessionNotification): void
  onRequestPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse>
  onCreateElicitation?(params: acp.CreateElicitationRequest): Promise<acp.CreateElicitationResponse>
  /** A notification outside the protocol (`_vendor/…`) about this session. */
  onExtNotification?(method: string, params: Record<string, unknown>): void
  /** The agent process went away, taking this session with it. */
  onExit(error?: Error): void
}

/** Callbacks that belong to the process rather than to any one session. */
export interface AcpConnectionCallbacks {
  onStderr?(line: string): void
}

export interface AcpConnectionOptions {
  providerId: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  callbacks: AcpConnectionCallbacks
  /** Lets the owner (the connection registry) drop a dead connection. */
  onProcessExit?: (error?: Error) => void
}

/**
 * The client half of an ACP connection over a spawned CLI's stdio. Uses the
 * official `@agentclientprotocol/sdk` SDK for all JSON-RPC framing
 * and correlation; we register the client handlers
 * (`session/update`, `session/request_permission`, `elicitation/create`) and drive the agent via `this.agent`.
 */
export class AcpConnection {
  readonly agent: acp.ClientContext
  private readonly connection: acp.ClientConnection
  private readonly proc: ChildProcessWithoutNullStreams
  private exited = false
  private readonly sessions = new Map<string, AcpSessionCallbacks>()
  /**
   * Updates that arrived before their session registered.
   *
   * An agent may start pushing about a session (grok sends its command list) in
   * the same tick it answers `session/new`, before the caller has learned the id
   * it needs in order to register. Those land here and replay on registration,
   * so a shared connection cannot drop the first update of a conversation.
   */
  private readonly pendingUpdates = new Map<string, acp.SessionNotification[]>()

  constructor(private readonly options: AcpConnectionOptions) {
    const cli = cliInvocation(options.command, options.args, options.env, options.cwd)
    this.proc = spawn(cli.command, cli.args, {
      cwd: cli.cwd,
      env: cli.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so dispose() can take down what the agent spawns too.
      // cursor-agent starts a `worker-server` (plus a TypeScript language server)
      // that outlives it; left in our group, macOS keeps showing the app as
      // "running in the background" after it quit.
      detached: process.platform !== 'win32',
    })

    // `node:stream/web` streams are structurally the web streams the SDK wants,
    // but resolve to a different `ReadableStream`/`WritableStream` type than the
    // ambient one under DOM lib. Cast through the SDK's own parameter types so
    // this compiles under both the node-only and DOM tsconfigs.
    const filteredStdout = this.proc.stdout.pipe(createNotificationFilter())
    const input = Readable.toWeb(filteredStdout) as unknown as Parameters<typeof acp.ndJsonStream>[1]
    const output = Writable.toWeb(this.proc.stdin) as unknown as Parameters<typeof acp.ndJsonStream>[0]
    const stream = acp.ndJsonStream(output, input)

    this.connection = this.createClient().connect(stream)
    this.agent = this.connection.agent

    this.wireStderr()
    this.proc.on('error', (error) => this.handleExit(error))
    this.proc.on('exit', (code, signal) => {
      if (code === 0 || code === null) {
        this.handleExit(signal ? new Error(`${options.providerId} agent terminated by signal ${signal}`) : undefined)
      } else {
        this.handleExit(new Error(`${options.providerId} agent exited with code ${code}`))
      }
    })
  }

  /**
   * Attach a conversation to this connection. Returns a detach function; the
   * connection itself outlives any single session.
   */
  registerSession(sessionId: string, callbacks: AcpSessionCallbacks): () => void {
    this.sessions.set(sessionId, callbacks)
    const buffered = this.pendingUpdates.get(sessionId)
    if (buffered) {
      this.pendingUpdates.delete(sessionId)
      for (const params of buffered) callbacks.onSessionUpdate(params)
    }
    return () => {
      if (this.sessions.get(sessionId) === callbacks) this.sessions.delete(sessionId)
    }
  }

  get sessionCount(): number {
    return this.sessions.size
  }

  private createClient(): acp.ClientApp {
    return (
      acp
        .client()
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          logProviderRaw(this.options.providerId, { dir: 'notify', method: 'session/update', params })
          const session = this.sessions.get(params.sessionId)
          if (session) {
            session.onSessionUpdate(params)
            return
          }
          const queued = this.pendingUpdates.get(params.sessionId) ?? []
          queued.push(params)
          this.pendingUpdates.set(params.sessionId, queued)
        })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
          logProviderRaw(this.options.providerId, { dir: 'request', method: 'session/request_permission', params })
          const session = this.sessions.get(params.sessionId)
          if (!session) {
            // Nobody owns this conversation any more — refusing is the safe answer,
            // and far better than letting another conversation's policy decide.
            return { outcome: { outcome: 'cancelled' } }
          }
          return session.onRequestPermission(params)
        })
        .onRequest(acp.methods.client.elicitation.create, ({ params }) => {
          logProviderRaw(this.options.providerId, { dir: 'request', method: 'elicitation/create', params })
          const sessionId = 'sessionId' in params && typeof params.sessionId === 'string' ? params.sessionId : undefined
          const session = sessionId ? this.sessions.get(sessionId) : undefined
          if (!session?.onCreateElicitation) {
            return { action: 'cancel' }
          }
          return session.onCreateElicitation(params)
        })
        // Fallback: only what no handler above took.
        .onNotification('*', ({ method, params }) => {
          if (typeof params !== 'object' || params === null || !('sessionId' in params)) return
          if (typeof params.sessionId !== 'string') return
          this.sessions.get(params.sessionId)?.onExtNotification?.(method, params as Record<string, unknown>)
        })
    )
  }

  private wireStderr(): void {
    let buffer = ''
    this.proc.stderr.setEncoding('utf8')
    this.proc.stderr.on('data', (chunk: string) => {
      buffer += chunk
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (line.trim()) this.options.callbacks.onStderr?.(line)
      }
    })
  }

  private handleExit(error?: Error): void {
    if (this.exited) return
    this.exited = true
    this.connection.close(error)
    // The process is gone, so every conversation on it is gone with it.
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    this.pendingUpdates.clear()
    for (const session of sessions) session.onExit(error)
    this.options.onProcessExit?.(error)
  }

  async dispose(): Promise<void> {
    this.exited = true
    this.connection.close()
    const pid = this.proc.pid
    if (pid !== undefined && process.platform !== 'win32') {
      // The whole group: the agent and anything it left running (see the spawn).
      // Synchronous on purpose — app shutdown calls this without waiting.
      try {
        process.kill(-pid, 'SIGTERM')
        return
      } catch {
        // Group already gone (ESRCH) — fall through for the agent itself.
      }
    }
    if (!this.proc.killed) {
      this.proc.kill('SIGTERM')
    }
  }
}

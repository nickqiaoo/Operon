/**
 * AppServerClient - manages the codex app-server process and JSON-RPC communication
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { logProviderRaw } from '../../../provider-raw-log.js';
import type {
  JSONRPCRequest,
  JSONRPCResponse,
  JSONRPCError,
  JSONRPCNotification,
  InitializeParams,
  InitializeResult,
  ThreadStartParams,
  ThreadStartResult,
  ThreadForkParams,
  ThreadInjectItemsParams,
  ThreadResumeParams,
  TurnStartParams,
  TurnStartResult,
  TurnSteerParams,
  TurnSettingsUpdateParams,
  TurnSettingsUpdateResult,
  ThreadSampleParams,
  ThreadSampleResult,
  TurnInterruptParams,
  ModelListParams,
  ModelListResult,
  SkillListParams,
  SkillListResult,
  GoalSetParams,
  GoalGetParams,
  GoalClearParams,
  GoalResult,
  GoalGetResult,
  GoalClearResult,
  AccountRateLimitsReadResult,
} from './protocol/index.js';
import type { CodexAppServerSettings, Logger } from './types/index.js';

type PendingRequest = {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

export class CodexRpcError extends Error {
  constructor(message: string, readonly code: number) { super(message); }
}

type NotificationHandler = (params: unknown) => void;

/**
 * Returned by a request handler that does not own this request — typically
 * because the request belongs to a different thread. The client then offers it
 * to the next handler, and finally to the fallback handlers.
 *
 * A distinct sentinel rather than `null`/`undefined`, both of which are valid
 * JSON-RPC results a handler may legitimately want to answer with.
 */
export const REQUEST_NOT_HANDLED = Symbol('codex.request-not-handled');

// Handler for server-initiated requests (expects a response). Return
// REQUEST_NOT_HANDLED to pass the request on to the next handler.
type RequestHandler = (
  params: unknown,
  id: string | number,
) => Promise<unknown | typeof REQUEST_NOT_HANDLED> | unknown | typeof REQUEST_NOT_HANDLED;

const DEFAULT_REQUEST_TIMEOUT = 60_000; // 60 seconds
/**
 * How long a `account/rateLimits/read` result stays good enough to reuse. Live
 * usage arrives on the push notification anyway; this read only exists to fill
 * in the buckets the notification stays silent about, and those move slowly.
 */
const RATE_LIMITS_CACHE_TTL = 60_000;

/**
 * Who we tell the app-server we are.
 *
 * This used to claim to be `Codex Desktop` at version `26.324.21641`, and also set
 * `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` on the child process and default `serviceName`
 * to `codex_desktop`. Probing codex-cli 0.154.0 directly showed all of that bought
 * nothing: `clientInfo` is the only required field of `initialize` (omitting it fails
 * with `-32600 missing field clientInfo`), its contents are unvalidated, the env var
 * had no effect whatsoever on the resulting user agent, and `thread/start` succeeds
 * without `serviceName` — returning an identical field set either way. So we identify
 * honestly and pass nothing we don't have to.
 *
 * The app-server composes its user agent as
 * `{name}/{codex version} ({os}) {terminal} ({title}; {version})`, so `version` here is
 * ours, not codex's — codex fills its own in.
 */
const CLIENT_NAME = 'operon';
/**
 * Read per handshake, never hoisted into a module-level const: the host sets
 * `OPERON_VERSION` from `app.getVersion()` inside `startServer()`, which runs long
 * after this module's top level has been evaluated by the import graph. Captured at
 * import time it would be `0.0.0` forever, in dev and in a packaged build alike.
 *
 * The fallback covers a bare runtime embedded outside the desktop app, where there is
 * no app version to report.
 */
const clientVersion = (): string => process.env.OPERON_VERSION || '0.0.0';

/**
 * Client for communicating with the codex app-server process
 */
export class AppServerClient {
  private process: ChildProcess | null = null;
  private rateLimitsCache: { at: number; value: AccountRateLimitsReadResult } | null = null;
  private rateLimitsInFlight: Promise<AccountRateLimitsReadResult | null> | null = null;
  private pendingRequests = new Map<string | number, PendingRequest>();
  private notificationHandlers = new Map<string, Set<NotificationHandler>>();
  /**
   * Server-initiated request handlers, in registration order. One app-server can
   * carry many threads at once, so a method may have several owners — each is
   * offered the request until one claims it (see {@link REQUEST_NOT_HANDLED}).
   */
  private requestHandlers = new Map<string, RequestHandler[]>();
  /** Tried after every ordinary handler has declined. */
  private fallbackRequestHandlers = new Map<string, RequestHandler[]>();
  /**
   * Threads this connection forked as ephemeral — they exist only in this
   * process's memory, so they are gone the moment it is. Lets a caller tell
   * "my thread is still here" from "the server that held it has been replaced",
   * which a thread id alone cannot answer.
   */
  private ephemeralThreads = new Set<string>();
  private threadOwners = new Map<string, Set<() => void>>();
  private initialized = false;
  private starting: Promise<void> | null = null;
  private logger: Logger;

  constructor(private settings: CodexAppServerSettings) {
    this.logger = this.createLogger();
  }

  private resolveCodexCommand(): { cmd: string; args: string[] } {
    const codexPath = this.settings.codexPath ?? 'codex';
    const lower = codexPath.toLowerCase();
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      return { cmd: process.execPath, args: [codexPath] };
    }
    return { cmd: codexPath, args: [] };
  }

  private createLogger(): Logger {
    if (this.settings.logger === false) {
      return {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
      };
    }

    if (this.settings.logger) {
      return this.settings.logger;
    }

    const verbose = this.settings.verbose ?? false;
    return {
      debug: verbose ? (msg) => console.debug(`[codex-app-server] ${msg}`) : () => {},
      info: verbose ? (msg) => console.info(`[codex-app-server] ${msg}`) : () => {},
      warn: (msg) => console.warn(`[codex-app-server] ${msg}`),
      error: (msg) => console.error(`[codex-app-server] ${msg}`),
    };
  }

  /**
   * Ensure the app-server process is started and initialized
   */
  private retired = false;
  private runningThreads = new Set<string>();
  private idleWaiters = new Set<() => void>();

  waitForIdle(): Promise<void> {
    if (!this.runningThreads.size) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.add(resolve));
  }

  private notifyIdle(): void {
    if (this.runningThreads.size) return;
    for (const resolve of this.idleWaiters) resolve();
    this.idleWaiters.clear();
  }

  async ensureStarted(): Promise<void> {
    if (this.retired) throw new Error('Codex account changed. Reopen the connection.');
    if (this.initialized) return;

    if (this.starting) {
      await this.starting;
      return;
    }

    this.starting = this.start();
    await this.starting;
  }

  private async start(): Promise<void> {
    const { cmd, args } = this.resolveCodexCommand();

    this.logger.info(`Starting codex app-server: ${cmd} ${[...args, 'app-server'].join(' ')}`);

    const authArgs = this.settings.fileCredentials ? ['-c', 'cli_auth_credentials_store="file"'] : [];
    this.process = spawn(cmd, [...args, 'app-server', ...authArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...this.settings.env,
      },
      cwd: this.settings.cwd,
    });

    if (!this.process.stdout || !this.process.stdin) {
      throw new Error('Failed to spawn codex app-server: no stdio');
    }

    // Set up line-delimited JSON parsing on stdout
    const rl = createInterface({ input: this.process.stdout });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line) as JSONRPCResponse | JSONRPCError | JSONRPCNotification;
        // Official login replies contain authorization URLs or one-time device codes.
        if (!('id' in msg) || this.pendingRequests.get(msg.id)?.method !== 'account/login/start') {
          logProviderRaw('codex', msg);
        }
        this.handleMessage(msg);
      } catch (err) {
        this.logger.error(`Failed to parse JSON line: ${line}`);
      }
    });

    // Capture stderr for debugging
    if (this.process.stderr) {
      const stderrRl = createInterface({ input: this.process.stderr });
      stderrRl.on('line', (line) => {
        this.logger.debug(`[stderr] ${line}`);
      });
    }

    // Handle process exit
    this.process.on('exit', (code, signal) => {
      this.logger.info(`codex app-server exited with code ${code}, signal ${signal}`);
      this.cleanup();
    });

    this.process.on('error', (err) => {
      this.logger.error(`codex app-server process error: ${err.message}`);
      this.cleanup();
    });

    // Perform initialization handshake (direct send to avoid recursion)
    const initParams: InitializeParams = {
      clientInfo: {
        name: CLIENT_NAME,
        title: CLIENT_NAME,
        version: clientVersion(),
      },
      capabilities: {
        experimentalApi: true,
      },
    };

    await this.sendRequest<InitializeResult>('initialize', initParams);
    this.notify('initialized', {});
    this.initialized = true;

    this.logger.info('codex app-server initialized');
  }

  /**
   * Send a request without checking ensureStarted (for internal use during init)
   */
  private sendRequest<T>(
    method: string,
    params?: unknown,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT,
    id: string = randomUUID(),
  ): Promise<T> {
    const message: JSONRPCRequest = { id, method };
    if (params !== undefined) {
      message.params = params as Record<string, unknown>;
    }

    this.logger.debug(`Request ${id}: ${method}`);

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingRequests.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timeout,
      });
      this.send(message);
    });
  }

  private cleanup(): void {
    this.initialized = false;
    this.starting = null;
    this.process = null;
    // Ephemeral threads died with the process, whether it exited or crashed.
    this.ephemeralThreads.clear();
    for (const id of this.threadOwners.keys()) this.forgetThread(id);
    this.rateLimitsCache = null;
    this.runningThreads.clear();
    this.notifyIdle();

    // Reject all pending requests
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('App server connection closed'));
      this.pendingRequests.delete(id);
    }
  }

  /**
   * Send a JSON-RPC request and wait for response
   */
  async request<T>(method: string, params?: unknown, timeoutMs = DEFAULT_REQUEST_TIMEOUT): Promise<T> {
    await this.ensureStarted();
    return this.sendRequest<T>(method, params, timeoutMs);
  }

  /**
   * Send a JSON-RPC notification (no response expected)
   */
  notify(method: string, params?: unknown): void {
    if (!this.process?.stdin) {
      this.logger.warn(`Cannot send notification ${method}: process not started`);
      return;
    }

    const message: JSONRPCNotification = { method };
    if (params !== undefined) {
      message.params = params as Record<string, unknown>;
    }

    this.logger.debug(`Notification: ${method}`);
    this.send(message);
  }

  private send(message: JSONRPCRequest | JSONRPCNotification): void {
    if (!this.process?.stdin) {
      throw new Error('Cannot send: process not started');
    }

    const line = JSON.stringify(message) + '\n';
    this.process.stdin.write(line);
  }

  private handleMessage(msg: JSONRPCResponse | JSONRPCError | JSONRPCNotification | JSONRPCRequest): void {
    const hasId = 'id' in msg && msg.id !== undefined;
    const hasMethod = 'method' in msg && msg.method !== undefined;

    // Case 1: Response to our pending request (has id, no method, or has id and is in pendingRequests)
    if (hasId && !hasMethod) {
      this.handleResponse(msg as JSONRPCResponse | JSONRPCError);
      return;
    }

    // Case 2: Server-initiated Request (has both id and method, not in our pendingRequests)
    if (hasId && hasMethod) {
      const typedMsg = msg as JSONRPCRequest;
      // Check if this is actually a response we're waiting for (shouldn't happen, but be safe)
      if (this.pendingRequests.has(typedMsg.id!)) {
        this.handleResponse(msg as JSONRPCResponse | JSONRPCError);
        return;
      }
      // This is a server-initiated request
      this.handleServerRequest(typedMsg);
      return;
    }

    // Case 3: Notification (has method, no id)
    if (hasMethod && !hasId) {
      this.handleNotification(msg as JSONRPCNotification);
    }
  }

  private handleResponse(msg: JSONRPCResponse | JSONRPCError): void {
    const pending = this.pendingRequests.get(msg.id!);
    if (!pending) {
      this.logger.warn(`Received response for unknown request id: ${msg.id}`);
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingRequests.delete(msg.id!);

    if ('error' in msg && msg.error) {
      this.logger.debug(`Response ${msg.id} (${pending.method}): error - ${msg.error.message}`);
      pending.reject(new CodexRpcError(msg.error.message, msg.error.code));
    } else if ('result' in msg) {
      this.logger.debug(`Response ${msg.id} (${pending.method}): success`);
      pending.resolve(msg.result);
    }
  }

  private handleServerRequest(msg: JSONRPCRequest): void {
    this.logger.debug(`Server request received: ${msg.method} (id: ${msg.id})`);

    const candidates = [
      ...(this.requestHandlers.get(msg.method) ?? []),
      ...(this.fallbackRequestHandlers.get(msg.method) ?? []),
    ];
    if (candidates.length === 0) {
      this.logger.warn(`No handler registered for server request: ${msg.method}`);
      // Send error response
      this.sendResponse(msg.id!, undefined, {
        code: -32601,
        message: `Method not found: ${msg.method}`,
      });
      return;
    }

    // Offer the request to each handler until one claims it. Handlers that
    // belong to another thread decline, which is what keeps one shared
    // app-server from answering a conversation with another's policy.
    void (async () => {
      try {
        for (const handler of candidates) {
          const result = await handler(msg.params, msg.id!);
          if (result === REQUEST_NOT_HANDLED) continue;
          this.sendResponse(msg.id!, result);
          return;
        }
        // Every handler declined: the thread this belongs to has no live owner.
        const threadId = (msg.params as { threadId?: unknown } | undefined)?.threadId;
        this.logger.warn(
          `No handler claimed server request ${msg.method} (threadId: ${String(threadId)})`,
        );
        this.sendResponse(msg.id!, undefined, {
          code: -32000,
          message: `No live handler for ${msg.method}`,
        });
      } catch (err) {
        this.logger.error(`Handler error for ${msg.method}: ${err}`);
        this.sendResponse(msg.id!, undefined, {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }

  private handleNotification(msg: JSONRPCNotification): void {
    // Include server-initiated subagent turns which can outlive the parent stream.
    const threadId = msg.params?.threadId;
    if (typeof threadId === 'string') {
      if (msg.method === 'thread/closed') this.forgetThread(threadId);
      if (msg.method === 'turn/started') this.runningThreads.add(threadId);
      if (msg.method === 'turn/completed' || msg.method === 'thread/closed') {
        this.runningThreads.delete(threadId);
        this.notifyIdle();
      }
    }
    if (msg.method === 'mcpServer/startupStatus/updated') {
      this.logger.debug(
        `Notification received: ${msg.method} ${JSON.stringify(msg.params)}`,
      );
    } else {
      this.logger.debug(`Notification received: ${msg.method}`);
    }
    const handlers = this.notificationHandlers.get(msg.method);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(msg.params);
        } catch (err) {
          this.logger.error(`Notification handler error for ${msg.method}: ${err}`);
        }
      }
    }
  }

  private sendResponse(id: string | number, result?: unknown, error?: { code: number; message: string }): void {
    if (!this.process?.stdin) {
      this.logger.warn(`Cannot send response: process not started`);
      return;
    }

    const response: JSONRPCResponse | JSONRPCError = error
      ? { id, error }
      : { id, result: result ?? null };

    const line = JSON.stringify(response) + '\n';
    this.process.stdin.write(line);
    this.logger.debug(`Sent response for ${id}: ${error ? 'error' : 'success'}`);
  }

  /** Record a thread that lives only in this process (see {@link ephemeralThreads}). */
  markEphemeralThread(threadId: string): void {
    this.ephemeralThreads.add(threadId);
  }

  /** Whether this connection is still the one holding `threadId`. */
  hasEphemeralThread(threadId: string): boolean {
    return this.ephemeralThreads.has(threadId);
  }

  /**
   * Subscribe to server notifications
   * @returns Unsubscribe function
   */
  onNotification(method: string, handler: NotificationHandler): () => void {
    if (!this.notificationHandlers.has(method)) {
      this.notificationHandlers.set(method, new Set());
    }
    this.notificationHandlers.get(method)!.add(handler);

    return () => {
      this.notificationHandlers.get(method)?.delete(handler);
    };
  }

  /**
   * Register a handler for server-initiated requests (requires a response).
   *
   * Several handlers may share a method — one app-server carries every thread,
   * so each live turn registers its own. They are offered the request in
   * registration order and should return {@link REQUEST_NOT_HANDLED} for a
   * thread that is not theirs; `fallback` handlers are tried only after all the
   * others have declined.
   *
   * @returns Unregister function
   */
  onRequest(
    method: string,
    handler: RequestHandler,
    options?: { fallback?: boolean },
  ): () => void {
    const registry = options?.fallback ? this.fallbackRequestHandlers : this.requestHandlers;
    const handlers = registry.get(method) ?? [];
    handlers.push(handler);
    registry.set(method, handlers);

    return () => {
      const current = registry.get(method);
      if (!current) return;
      const index = current.indexOf(handler);
      if (index >= 0) current.splice(index, 1);
      if (current.length === 0) registry.delete(method);
    };
  }

  private forgetThread(threadId: string): void {
    const owners = this.threadOwners.get(threadId);
    this.threadOwners.delete(threadId);
    for (const onClosed of owners ?? []) onClosed();
  }

  /** The subscription belongs to the shared connection. Release it with the last local owner. */
  retainThread(threadId: string, onClosed: () => void): () => Promise<void> {
    const owners = this.threadOwners.get(threadId) ?? new Set<() => void>();
    this.threadOwners.set(threadId, owners);
    owners.add(onClosed);
    return async () => {
      if (this.threadOwners.get(threadId) !== owners || !owners.delete(onClosed) || owners.size) return;
      this.threadOwners.delete(threadId);
      await this.unsubscribeUnusedThread(threadId);
    };
  }

  async unsubscribeUnusedThread(threadId: string): Promise<void> {
    // Ephemeral forks must survive a side chat's session rebuild. A dead connection
    // already released its subscriptions and must never be restarted for cleanup.
    if (this.threadOwners.has(threadId) || this.hasEphemeralThread(threadId) || !this.initialized || this.retired) return;
    try {
      await this.sendRequest('thread/unsubscribe', { threadId }, 5000);
    } catch (error) {
      this.logger.warn(`Could not unsubscribe from Codex thread ${threadId}: ${error}`);
    }
  }

  // ============ High-level API Methods ============

  /**
   * Start a new thread
   */
  async startThread(params: ThreadStartParams): Promise<ThreadStartResult> {
    // No serviceName default: the field is optional and the server behaves the same
    // without it. A caller that genuinely needs one still passes it through params.
    return this.request<ThreadStartResult>('thread/start', params);
  }

  /**
   * Resume an existing thread
   */
  async resumeThread(params: ThreadResumeParams): Promise<ThreadStartResult> {
    return this.request<ThreadStartResult>('thread/resume', params);
  }

  /**
   * Branch a thread. The fork inherits the source thread's history as model
   * context; pass `excludeTurns` to keep the app server from replaying that
   * history back to us (see {@link ThreadForkParams}).
   */
  async forkThread(params: ThreadForkParams): Promise<ThreadStartResult> {
    return this.request<ThreadStartResult>('thread/fork', params);
  }

  /**
   * Append items to a thread's history without running a turn.
   */
  async injectItems(params: ThreadInjectItemsParams): Promise<void> {
    await this.request<unknown>('thread/inject_items', params);
  }

  /**
   * Start a turn on a thread
   */
  async startTurn(params: TurnStartParams): Promise<TurnStartResult> {
    return this.request<TurnStartResult>('turn/start', params);
  }

  async steerTurn(params: TurnSteerParams): Promise<{ turnId: string }> {
    return this.request<{ turnId: string }>('turn/steer', params);
  }

  /** Change the running turn's reviewer / model / effort / tier (experimental API). */
  async updateTurnSettings(params: TurnSettingsUpdateParams): Promise<TurnSettingsUpdateResult> {
    return this.request<TurnSettingsUpdateResult>('turn/settings/update', params);
  }

  /**
   * One response on top of a finished thread, outside its history. Aborting asks
   * Codex to cancel it, which rejects the request. Never starts a stopped
   * app-server: the thread would not be loaded in it.
   */
  async sampleThread(params: ThreadSampleParams, signal: AbortSignal): Promise<ThreadSampleResult> {
    signal.throwIfAborted();
    if (!this.initialized || this.retired) throw new Error('App server is not running');
    const id = randomUUID();
    const cancel = () => {
      if (!this.initialized) return;
      void this.sendRequest('thread/sample/cancel', { requestId: id }, 5000).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await this.sendRequest<ThreadSampleResult>('thread/sample', params, DEFAULT_REQUEST_TIMEOUT, id);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  /**
   * Interrupt an active turn
   */
  async interruptTurn(params: TurnInterruptParams): Promise<void> {
    await this.request<void>('turn/interrupt', params);
  }

  /**
   * List available models
   */
  async listModels(params?: ModelListParams): Promise<ModelListResult> {
    return this.request<ModelListResult>('model/list', params ?? {});
  }

  /**
   * List available skills
   */
  async listSkills(params?: SkillListParams): Promise<SkillListResult> {
    return this.request<SkillListResult>('skills/list', params ?? {});
  }

  /**
   * Set (or continue) a thread goal. Setting status:'active' makes codex
   * autonomously start one turn toward the objective.
   */
  async setGoal(params: GoalSetParams): Promise<GoalResult> {
    return this.request<GoalResult>('thread/goal/set', params);
  }

  /**
   * Get the current thread goal.
   */
  async getGoal(params: GoalGetParams): Promise<GoalGetResult> {
    return this.request<GoalGetResult>('thread/goal/get', params);
  }

  /**
   * Clear the thread goal.
   */
  async clearGoal(params: GoalClearParams): Promise<GoalClearResult> {
    return this.request<GoalClearResult>('thread/goal/clear', params);
  }

  /**
   * Read every rate-limit bucket at once.
   *
   * The `account/rateLimits/updated` notification only reports the bucket the
   * last request was billed against, so it cannot be relied on for a full
   * picture — see {@link AccountRateLimitsReadResult}. Results are cached and
   * de-duplicated because this goes out to the API and a turn only needs the
   * buckets it was never told about.
   */
  async readRateLimits(maxAgeMs = RATE_LIMITS_CACHE_TTL): Promise<AccountRateLimitsReadResult | null> {
    const cached = this.rateLimitsCache
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.value

    if (!this.rateLimitsInFlight) {
      this.rateLimitsInFlight = this.request<AccountRateLimitsReadResult>('account/rateLimits/read', {})
        .then((value) => {
          if (!value) return null
          const at = Date.now()
          this.rateLimitsCache = { at, value: { ...value, fetchedAt: at } }
          return this.rateLimitsCache.value
        })
        .catch((error: unknown) => {
          this.logger.debug(
            `account/rateLimits/read failed: ${error instanceof Error ? error.message : String(error)}`,
          )
          return null
        })
        .finally(() => {
          this.rateLimitsInFlight = null
        })
    }

    return this.rateLimitsInFlight
  }

  /**
   * Dispose of the client and kill the process
   */
  async retire(): Promise<void> {
    this.retired = true;
    const child = this.process;
    if (!child) return;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    this.dispose();
    await closed;
  }

  dispose(): void {
    if (this.process) {
      this.logger.info('Disposing codex app-server client');
      this.process.kill('SIGTERM');
      this.cleanup();
    }
  }
}

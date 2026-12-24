/**
 * Transport for `cua-driver serve`: line-delimited JSON over a Unix socket
 * (a named pipe on Windows), one long-lived connection.
 *
 * Wire shapes, from `rust/crates/cua-driver-core/src/daemon.rs`:
 *
 *   request   {"method":"call","name":"<tool>","args":{...}}
 *             {"method":"list"} | {"method":"describe","name":...}
 *             {"method":"metadata"}
 *   response  {"ok":true,"result":...}
 *             {"ok":false,"error":"...","exit_code":1}
 *
 * Two properties of that protocol drive the design here.
 *
 * **There are no request ids.** Responses come back in send order, so matching
 * is strictly FIFO. The daemon guarantees it: each connection is handled by one
 * task that awaits a request to completion before reading the next line. The
 * consequence is that a timeout cannot simply reject one call — a late reply
 * would then be handed to the *next* caller. A timeout therefore poisons the
 * whole connection, and the next call reconnects.
 *
 * **The connection may be long-lived even though their own Rust client opens a
 * fresh one per request.** The server loops on lines within a connection.
 *
 * What the daemon keeps for a caller (the agent cursor, snapshots, launch
 * records) belongs to a session, named by the `session` argument of each call.
 * Calls without one share a single unnamed session across every connection, so
 * a conversation always passes its own label: ending it must not end another's.
 * A label is not tied to a connection either, which is what lets the host end a
 * conversation's session when its turn is over.
 *
 * See docs/cua-driver-migration/design.md.
 */
import type { NativePipeConnection } from "../wire.ts";
import { SkyComputerUseError, SkyComputerUseTransportError } from "../wire.ts";

/** A cua-driver tool result, the payload of a successful `call`. */
export interface CuaToolResult {
  content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

interface DaemonEnvelope {
  ok: boolean;
  result?: unknown;
  error?: string;
  exit_code?: number;
}

export interface CuaDaemonRequest {
  method: string;
  name?: string;
  args?: Record<string, unknown>;
  session?: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** The driver session of one conversation. The kernel opens it and the host ends
 *  it, so both name it here. */
export function cuaSessionLabel(sessionId: string): string {
  return `operon-${sessionId}`;
}

export class CuaDaemonTransport {
  private readonly socket: NativePipeConnection;
  /** FIFO, because the protocol carries no request ids. */
  private readonly pending: Array<{
    resolve: (value: DaemonEnvelope) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    method: string;
  }> = [];
  private buffer = "";
  private closed = false;
  /** The session label calls run under, or undefined for the shared unnamed one. */
  private readonly session: string | undefined;

  constructor(socket: NativePipeConnection, options: { session?: string } = {}) {
    this.socket = socket;
    this.session = options.session;
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("error", (error) =>
      this.fail(new SkyComputerUseTransportError(error.message, { cause: error })),
    );
    socket.on("close", () => this.fail(new SkyComputerUseTransportError("cua-driver connection closed")));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private onData(chunk: Uint8Array): void {
    this.buffer += Buffer.from(chunk).toString("utf8");
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === "") continue;
      const waiter = this.pending.shift();
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      try {
        waiter.resolve(JSON.parse(line) as DaemonEnvelope);
      } catch (cause) {
        waiter.reject(
          new SkyComputerUseTransportError(`cua-driver sent malformed JSON: ${line.slice(0, 200)}`, { cause }),
        );
      }
    }
  }

  private fail(error: Error): void {
    this.closed = true;
    while (this.pending.length > 0) {
      const waiter = this.pending.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  /** Send one request and await its reply. A timeout closes the connection: see
   *  the FIFO note at the top of the file. */
  send(request: CuaDaemonRequest, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<DaemonEnvelope> {
    if (this.closed) {
      return Promise.reject(new SkyComputerUseTransportError("cua-driver connection is closed"));
    }
    return new Promise<DaemonEnvelope>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(
          new SkyComputerUseTransportError(
            `cua-driver request timed out after ${timeoutMs}ms (${request.method}${request.name ? ` ${request.name}` : ""}); connection dropped because replies are matched in order`,
          ),
        );
        this.socket.end();
      }, timeoutMs);
      this.pending.push({ resolve, reject, timer, method: request.method });
      try {
        this.socket.write(Buffer.from(`${JSON.stringify(request)}\n`, "utf8"));
      } catch (cause) {
        clearTimeout(timer);
        this.pending.pop();
        reject(new SkyComputerUseTransportError(`cua-driver write failed: ${String(cause)}`, { cause }));
      }
    });
  }

  /**
   * Invoke a tool. A transport-level failure and a tool-level refusal are
   * different things and stay different here: the first throws a transport
   * error, the second throws `SkyComputerUseError` carrying whatever structured
   * code the driver returned, so the policy layer can tell "the engine is gone"
   * from "the engine says no".
   */
  async call(name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<CuaToolResult> {
    const request = {
      method: "call",
      name,
      args: this.session == null ? args : { ...args, session: this.session },
    };
    let envelope = await this.send(request, timeoutMs);
    /**
     * A session ends with the conversation's turn, or after five idle minutes,
     * and from then on the daemon refuses every call under it until
     * `start_session` revives the label. Reconnecting does not help, because the
     * session is not the connection's.
     *
     * Retrying is safe: a refusal means the call was never dispatched, so an
     * action cannot run twice. Only once, so a revival that does not take
     * surfaces the original refusal instead of looping.
     */
    if (name !== "start_session" && isSessionEnded(envelope)) {
      if (await this.startSession(timeoutMs)) envelope = await this.send(request, timeoutMs);
    }
    if (!envelope.ok) {
      throw new SkyComputerUseError({
        code: envelope.exit_code ?? -32_000,
        message: envelope.error ?? `cua-driver call ${name} failed`,
        request: args,
        requestType: name,
      });
    }
    const result = (envelope.result ?? {}) as CuaToolResult;
    if (result.isError === true) {
      const text = result.content?.map((part) => part.text ?? "").join(" ").trim();
      const structured = result.structuredContent;
      throw new SkyComputerUseError({
        code: typeof structured?.code === "string" ? -32_000 : -32_000,
        message: text && text !== "" ? text : `cua-driver tool ${name} reported an error`,
        request: args,
        requestType: name,
      });
    }
    return result;
  }

  /** Start this connection's session, or revive it. False if the daemon refused. */
  async startSession(timeoutMs?: number): Promise<boolean> {
    const args = this.session == null
      ? {}
      // The label is an internal id, so it is not shown under the agent cursor.
      : { session: this.session, cursor_badge: { show_session_label: false } };
    const started = await this.send({ method: "call", name: "start_session", args }, timeoutMs);
    return started.ok && (started.result as CuaToolResult | undefined)?.isError !== true;
  }

  end(): void {
    this.closed = true;
    this.socket.end();
  }
}

/** Whether `envelope` is the daemon refusing a call because its session ended. */
function isSessionEnded(envelope: DaemonEnvelope): boolean {
  if (!envelope.ok) return false;
  const result = envelope.result as CuaToolResult | undefined;
  const refusal = result?.structuredContent?.refusal as { code?: unknown } | undefined;
  return result?.isError === true && refusal?.code === "session_ended";
}

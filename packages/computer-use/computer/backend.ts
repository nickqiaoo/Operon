/**
 * The seam between Operon's Computer Use policy layer and the engine that
 * actually drives the desktop.
 *
 * Everything above this line is product logic and stays engine-agnostic:
 * argument validation, app policy, approval elicitation, appPath substitution,
 * screenshot materialisation, tool-surface reporting. Everything below is
 * engine-specific: request encoding, framing, transport.
 *
 * One implementation: `CuaDriverBackend` (computer/cua/backend.ts), which
 * speaks the line-delimited JSON daemon protocol to `cua-driver serve`.
 *
 * The in-tree Swift engine used to be the other one, selected by the absence of
 * the socket env var below. Its TypeScript half — the client, the service that
 * spawned it, and its wire protocol — has been removed; the Swift package itself
 * is still in `native/computer-use`, so switching back means restoring that half
 * from git history rather than rewriting the engine.
 *
 * See docs/cua-driver-migration/design.md.
 */
import type { CodexMetadata } from "./wire.ts";
import { CODEX_TURN_METADATA_HEADER, type CodexTurnMetadata, type UserInput } from "../ipc.ts";

// ---------------------------- Vocabulary ----------------------------
//
// The shapes the policy layer (`index.ts`) speaks in; `CuaDriverBackend`
// translates cua-driver's vocabulary into these.

export type AppIdentifier = string;
export type MouseButtonName = "left" | "right" | "middle" | "l" | "r" | "m";
export type DirectionName = "up" | "down" | "left" | "right" | "u" | "d" | "l" | "r";
export interface SkyDiscoveredApp {
  appPath?: string | null;
  bundleIdentifier?: string;
  displayName?: string;
  isFrontmost?: boolean;
  isRunning?: boolean;
  lastUsedDate?: string | null;
  useCount?: number | null;
}

export interface MacAppPolicyTarget {
  appPath: string;
  bundleIdentifier: string;
  displayName: string;
  risk: "high" | "low";
  warningSubtitle?: string | null;
}

export interface MacAppPolicyResult {
  allowPersistentApproval: boolean;
  decision: "allowed" | "denied";
  target: MacAppPolicyTarget;
}

export interface MacWindowSkyshot {
  text: string;
  screenshot?: { url?: string | null; mimeType?: string | null } | null;
}

export interface MacWindowAppState {
  app: { bundleIdentifier?: string; pid?: number };
  skyshot: MacWindowSkyshot;
}

export interface RequestOptions {
  codexMetadata?: CodexMetadata;
  timeoutSeconds?: number;
}

export interface ComputerUseBackend {
  listApps(options?: RequestOptions): Promise<SkyDiscoveredApp[]>;
  getAppPolicy(app: AppIdentifier, options?: RequestOptions): Promise<MacAppPolicyResult>;
  getAppState(
    args: {
      app: AppIdentifier;
      /** Always the whole tree. Otherwise a small change comes back as a diff
       *  against the last tree this conversation read. */
      disableDiff?: boolean;
      /** Default true; false captures only the screenshot. */
      includeTree?: boolean;
      /** Default false. */
      includeScreenshot?: boolean;
      /** Case-insensitive filter: matching actionable rows plus their ancestors.
       *  A Chrome window reports 1500+ nodes; this is how the model asks for the
       *  few it cares about instead of paying for all of them. */
      query?: string;
      /** Cap on nodes walked. */
      maxElements?: number;
      /** Cap on walk depth (daemon default 25). */
      maxDepth?: number;
    },
    options?: RequestOptions,
  ): Promise<MacWindowAppState>;
  /** Make the next read of every app a whole tree. */
  forgetTrees(): void;
  click(
    args: {
      app: AppIdentifier;
      clickCount?: number;
      elementIndex?: number;
      mouseButton?: MouseButtonName;
      /** Modifier keys held around the click. The window comes to the front for it. */
      key?: string;
      x?: number;
      y?: number;
    },
    options?: RequestOptions,
  ): Promise<void>;
  /** Invoke an action the element's row lists, by name. */
  performAction(
    args: { app: AppIdentifier; elementIndex: number; action: string },
    options?: RequestOptions,
  ): Promise<void>;
  /** One key or a chord, in xdotool syntax ("Return", "super+c"). */
  pressKey(args: { app: AppIdentifier; key: string }, options?: RequestOptions): Promise<void>;
  /** Into the focused field, or the element given. */
  typeText(args: { app: AppIdentifier; text: string; elementIndex?: number }, options?: RequestOptions): Promise<void>;
  scroll(
    args: {
      app: AppIdentifier;
      direction: DirectionName;
      elementIndex?: number;
      x?: number;
      y?: number;
      pages?: number;
    },
    options?: RequestOptions,
  ): Promise<void>;
  setValue(
    args: { app: AppIdentifier; elementIndex: number; value: string },
    options?: RequestOptions,
  ): Promise<void>;
  drag(
    args: { app: AppIdentifier; fromX: number; fromY: number; toX: number; toY: number },
    options?: RequestOptions,
  ): Promise<void>;
  /** Raise the app's window without clicking in it. */
  bringToFront(args: { app: AppIdentifier }, options?: RequestOptions): Promise<void>;

  /**
   * Walk an application menu by path and invoke the final item.
   *
   * Menu bars live outside any window, so their elements cannot be addressed by
   * the window-scoped element index that every action above uses. This is the
   * only way to reach them.
   */
  invokeMenu(
    args: { app: AppIdentifier; path: readonly string[] },
    options?: RequestOptions,
  ): Promise<void>;

  /**
   * Resize/move a window, verified by an independent read-back.
   *
   * More than a convenience: a list that virtualises its rows only materialises
   * what fits, so an element below the fold has no frame and cannot be acted on
   * at all. Growing the window is often a cleaner fix than scrolling, because it
   * leaves the scroll position alone.
   */
  setWindowFrame(
    args: { app: AppIdentifier; x: number; y: number; width: number; height: number },
    options?: RequestOptions,
  ): Promise<WindowFrame>;

  /** A cropped, magnified capture of one window region. */
  zoom(
    args: { app: AppIdentifier; x1: number; y1: number; x2: number; y2: number },
    options?: RequestOptions,
  ): Promise<{ screenshot: { url?: string | null; mimeType?: string | null } | null }>;

  /** Force-terminate the app. The cooperative path (⌘Q) comes first. */
  killApp(args: { app: AppIdentifier }, options?: RequestOptions): Promise<void>;

  /** Check bounded predicates against the app's window, with a bounded wait. */
  verifyState(
    args: {
      app: AppIdentifier;
      expect: readonly unknown[];
      timeoutMs?: number;
      stableSamples?: number;
    },
    options?: RequestOptions,
  ): Promise<VerifyStateResult>;

  // ---- Not scoped to an app ----

  /** Logical display size plus the backing scale factor (2.0 on Retina). */
  getScreenSize(options?: RequestOptions): Promise<ScreenSize>;

  /** Full-display capture at true pixel size. Vision only: no accessibility walk. */
  getDesktopState(
    options?: RequestOptions,
  ): Promise<{ screenshot: { url?: string | null; mimeType?: string | null } | null; width?: number; height?: number }>;

  clipboardRead(args?: { includeText?: boolean }, options?: RequestOptions): Promise<ClipboardContents>;

  clipboardWrite(
    args: { text?: string; imagePath?: string; filePath?: string },
    options?: RequestOptions,
  ): Promise<{ types: string[] }>;
}

export interface WindowFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenSize {
  width: number;
  height: number;
  scaleFactor: number;
}

export interface ClipboardContents {
  types: string[];
  text?: string;
}

export interface VerifyStateResult {
  /** `satisfied` / `unsatisfied` / `unknown` — unknown never implies success. */
  status: string;
  results?: unknown[];
}

/**
 * Environment variable naming the cua-driver daemon socket. `CuaDriverService`
 * sets it on the kernel it spawns, so the path is decided by the host, not by
 * the model or by kernel code. Its absence means Computer Use is off (or the
 * daemon failed to start), which surfaces as an error on the first call that
 * needs it rather than at fork time.
 */
export const CUA_DRIVER_SOCKET_ENV = "OPERON_CUA_DRIVER_SOCKET";

interface NodeReplLike {
  nativePipe?: { createConnection?: (path: string) => Promise<unknown> };
  env?: Record<string, string | undefined>;
  requestMeta?: Record<string, unknown>;
  userInput?: (pid: number) => Promise<unknown>;
}

/** Read afresh for every use: the host replaces it each turn. */
function turnMetadata(repl: NodeReplLike | undefined): CodexTurnMetadata | undefined {
  return repl?.requestMeta?.[CODEX_TURN_METADATA_HEADER] as CodexTurnMetadata | undefined;
}

/** The conversation this code runs for, as the host names it. Its own id comes
 *  first: `session_id` can be the one the agent uses for itself. */
function conversationId(repl: NodeReplLike | undefined): string | undefined {
  const meta = turnMetadata(repl);
  return [meta?.operon_session_id, meta?.session_id].find(
    (id): id is string => typeof id === "string" && id !== "",
  );
}

/**
 * Build the backend for this kernel.
 *
 * The socket path comes from `nodeRepl.env`, which the host fixed at fork time.
 * Model code cannot reach it (it lives on the privileged object outside the vm
 * sandbox), so the engine is not model-settable.
 *
 * Reads `nodeRepl.env` rather than `process.env` because there is no `process`
 * inside the sandbox.
 */
export async function selectBackend(): Promise<ComputerUseBackend> {
  const repl = (globalThis as { nodeRepl?: NodeReplLike }).nodeRepl;
  const socketPath = repl?.env?.[CUA_DRIVER_SOCKET_ENV];
  if (typeof socketPath !== "string" || socketPath === "") {
    throw new Error(
      "Computer Use is not running: no cua-driver socket in this kernel's environment.",
    );
  }
  const create = repl?.nativePipe?.createConnection;
  if (typeof create !== "function") {
    throw new Error("the cua-driver backend requires nodeRepl.nativePipe support");
  }
  const sessionId = conversationId(repl);
  const { CuaDriverBackend } = await import("./cua/backend.ts");
  const { cuaSessionLabel } = await import("./cua/daemon.ts");
  return new CuaDriverBackend({
    socketPath,
    connect: create as CuaDriverBackendConnect,
    ...(sessionId != null ? { session: cuaSessionLabel(sessionId) } : {}),
    ...(repl?.userInput ? { userInput: repl.userInput as (pid: number) => Promise<UserInput> } : {}),
    turnId: () => turnMetadata(repl)?.turn_id,
  });
}

type CuaDriverBackendConnect = ConstructorParameters<
  typeof import("./cua/backend.ts").CuaDriverBackend
>[0]["connect"];

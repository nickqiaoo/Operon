/**
 * The policy layer of Operon's Computer Use: what stands between the model's
 * `cua` API (../cua) and the engine (./cua).
 *
 * It does three things, and the order matters:
 *   1. Validate arguments: an object carrying a plain string `app` property.
 *   2. Policy and approval: `getAppPolicy`, decide, `createElicitation`, and
 *      throw unless the user explicitly accepts.
 *   3. Substitute appPath: once approved, the `app` that actually goes on the
 *      wire is `target.appPath` from the policy, not the caller's string.
 *
 * Every call goes through all three. The model holds an `App` object bound to
 * one app, but nothing about holding it counts as permission: the user can
 * withdraw an approval at any time, and the host is the one that remembers it.
 */
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type {
  AppIdentifier,
  ClipboardContents,
  ComputerUseBackend,
  DirectionName,
  MacAppPolicyResult,
  MouseButtonName,
  ScreenSize,
  SkyDiscoveredApp,
  VerifyStateResult,
  WindowFrame,
} from "./backend.ts";
import { selectBackend } from "./backend.ts";

export type {
  ClipboardContents,
  ComputerUseBackend,
  DirectionName,
  MouseButtonName,
  ScreenSize,
  VerifyStateResult,
  WindowFrame,
} from "./backend.ts";

export {
  SkyComputerUseError,
  SkyComputerUseTransportError,
  ServerErrorCode,
} from "./wire.ts";

export interface AppInfo {
  id: AppIdentifier;
  displayName?: string;
  isRunning?: boolean;
  lastUsedDate?: string;
  useCount?: number;
}

export interface AppState {
  /** The app as the policy names it, which is what later calls should use. */
  app: AppIdentifier;
  bundleIdentifier?: string;
  text: string;
  screenshot: Uint8Array | undefined;
}

// ------------------------ nodeRepl dependencies ------------------------

interface ElicitationResult {
  action?: string;
  content?: { source?: string } | null;
  _meta?: { persist?: string };
}

interface NodeReplLike {
  createElicitation?: (request: { message: string; meta?: unknown }) => Promise<ElicitationResult>;
  setResponseMeta?: (meta: unknown) => void;
}

/** Missing this is a hard error: approval must never degrade into permission. */
function requireNodeRepl<K extends keyof NodeReplLike>(key: K): NonNullable<NodeReplLike[K]> {
  const repl = (globalThis as { nodeRepl?: NodeReplLike }).nodeRepl;
  const fn = repl?.[key];
  if (typeof fn !== "function") throw new Error(`Computer Use requires nodeRepl.${String(key)}`);
  return fn as NonNullable<NodeReplLike[K]>;
}

const TOOL_SURFACE_META_KEY = "codex/toolSurface";

/** Report the app being operated on to the host, for display. A missing
 *  setResponseMeta is not an error. */
function reportToolSurface(bundleIdentifier: string | null): void {
  const repl = (globalThis as { nodeRepl?: NodeReplLike }).nodeRepl;
  repl?.setResponseMeta?.({
    [TOOL_SURFACE_META_KEY]: {
      app: bundleIdentifier == null ? null : { appId: bundleIdentifier, kind: "appId" },
      kind: "computerUse",
    },
  });
}

// -------------------------- Argument validation --------------------------

/**
 * Validate and freeze the arguments, optionally substituting `app` with another
 * value (appPath, after approval).
 *
 * The strictness is deliberate: `app` has to be a plain data property, never a
 * getter. Otherwise the app shown at approval time and the app actually operated
 * on can differ, which is a time-of-check-to-time-of-use hole. In front of a
 * consent prompt that is not pedantry.
 */
function validateAndFreeze<T extends { app: AppIdentifier }>(input: T, appOverride?: string): T {
  if (typeof input !== "object" || input === null) {
    throw new Error("Computer Use app approval requires an object input");
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const appDescriptor = descriptors.app;
  if (appDescriptor == null || !("value" in appDescriptor)) {
    throw new Error("Computer Use app approval requires app to be a plain data property");
  }
  const app: unknown = appDescriptor.value;
  if (typeof app !== "string" || app.trim() === "") {
    throw new Error("Computer Use app approval requires a non-empty app");
  }
  const out = {} as Record<string, unknown>;
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!("value" in descriptor)) {
      throw new Error(`Computer Use app approval requires ${key} to be a plain data property`);
    }
    Object.defineProperty(out, key, {
      configurable: false,
      enumerable: descriptor.enumerable,
      // Array arguments (hotkey keys, menu path, verify predicates) are copied
      // and frozen, not passed by reference: freezing only the wrapper would
      // leave the caller free to rewrite the contents after approval, which is
      // the same time-of-check-to-time-of-use hole `app` is guarded against.
      value: key === "app"
        ? (appOverride ?? app)
        : Array.isArray(descriptor.value)
          ? Object.freeze([...descriptor.value])
          : descriptor.value,
      writable: false,
    });
  }
  return Object.freeze(out) as T;
}

// -------------------------- Policy and approval --------------------------

function decideTarget(policy: MacAppPolicyResult): MacAppPolicyResult["target"] {
  const { bundleIdentifier } = policy.target;
  switch (policy.decision) {
    case "allowed":
      return policy.target;
    case "denied":
      throw new Error(`Computer Use is blocked from using the app '${bundleIdentifier}' by your organization's policy.`);
  }
}

/**
 * Approval for a capability that is not scoped to one app.
 *
 * The app-approval flow below protects "operate this application". It does not
 * cover reading the whole screen or the clipboard, both of which cross every app
 * boundary — a desktop capture sees apps the user never approved, and the
 * clipboard may hold whatever a password manager last copied. Those get their
 * own prompt rather than inheriting an approval that was about something else.
 *
 * Asked on every call, like app approval: de-duplication is the host's job, so
 * that "always allow" remains the user's decision and not this module's cache.
 */
async function requestSurfaceApproval(args: {
  id: string;
  title: string;
  subtitle?: string;
}): Promise<void> {
  const createElicitation = requireNodeRepl("createElicitation");
  const result = await createElicitation({
    message: args.title,
    meta: {
      codex_approval_kind: "mcp_tool_call",
      connector_id: "computer-use",
      connector_name: "Computer Use",
      persist: ["session", "always"],
      riskLevel: "high",
      ...(args.subtitle == null ? {} : { subtitle: args.subtitle }),
      tool_params: { capability: args.id },
      tool_params_display: [{ name: "capability", display_name: "Capability", value: args.id }],
    },
  });
  if (result?.action !== "accept") {
    throw new Error(`Computer Use was not approved to ${args.title.replace(/^Allow Computer Use to /, "").replace(/\?$/, "")}`);
  }
}

async function requestClipboardWrite(): Promise<void> {
  await requestSurfaceApproval({
    id: "clipboard-write",
    title: "Allow Computer Use to replace the clipboard?",
    subtitle: "Whatever you last copied will be lost.",
  });
}

/** What a copy of plain text puts on the clipboard: the types macOS, Windows and
 *  X11 or Wayland list for it. The last line is not content, only questions every
 *  X11 clipboard answers. */
const PLAIN_TEXT_TYPES = new Set([
  "public.utf8-plain-text", "public.utf16-plain-text", "public.utf16-external-plain-text",
  "public.plain-text", "NSStringPboardType", "com.apple.traditional-mac-plain-text",
  "CF_UNICODETEXT", "CF_TEXT", "CF_OEMTEXT", "CF_LOCALE",
  "UTF8_STRING", "STRING", "TEXT", "COMPOUND_TEXT", "text/plain", "text/plain;charset=utf-8",
  "TARGETS", "TIMESTAMP", "MULTIPLE", "SAVE_TARGETS",
]);
/** How long an app gets to take what was pasted before the clipboard is put back. */
const PASTE_READ_MS = 400;

async function requestApproval(policy: MacAppPolicyResult): Promise<void> {
  const createElicitation = requireNodeRepl("createElicitation");
  const target = policy.target;
  const result = await createElicitation({
    message: `Allow Computer Use to use "${target.displayName}"?`,
    meta: {
      codex_approval_kind: "mcp_tool_call",
      connector_id: "computer-use",
      connector_name: "Computer Use",
      persist: policy.allowPersistentApproval ? ["session", "always"] : ["session"],
      riskLevel: target.risk,
      ...(target.warningSubtitle == null ? {} : { subtitle: target.warningSubtitle }),
      tool_params: { app: target.bundleIdentifier },
      tool_params_display: [{ name: "app", display_name: "App", value: target.displayName }],
    },
  });
  // Fail closed: only an explicit accept proceeds. A host returning undefined,
  // or throwing, counts as refusal.
  if (result?.action !== "accept") {
    throw new Error(`Computer Use was not approved to use ${target.displayName}`);
  }
}

/**
 * The shared shell around every action: validate, apply policy, ask for
 * approval, substitute appPath, then execute.
 */
async function withApproval<TInput extends { app: AppIdentifier }, TOut>(
  input: TInput,
  run: (
    approved: TInput,
    target: MacAppPolicyResult["target"],
    engine: ComputerUseBackend,
  ) => Promise<TOut>,
): Promise<TOut> {
  const validated = validateAndFreeze(input);
  const engine = await backend();
  const policy = await engine.getAppPolicy(validated.app);
  reportToolSurface(policy.target.bundleIdentifier);
  const target = decideTarget(policy);
  await requestApproval(policy);
  // Once approved, the app that goes on the wire is appPath.
  const approved = validateAndFreeze(validated, target.appPath);
  return await run(approved, target, engine);
}

function mapListApps(apps: SkyDiscoveredApp[]): AppInfo[] {
  const out: AppInfo[] = [];
  for (const app of apps) {
    const id =
      typeof app.bundleIdentifier === "string" && app.bundleIdentifier !== ""
        ? app.bundleIdentifier
        : typeof app.displayName === "string" && app.displayName !== ""
          ? app.displayName
          : "unknown";
    const mapped: AppInfo = { id };
    if (app.displayName != null) mapped.displayName = app.displayName;
    if (app.isRunning != null) mapped.isRunning = app.isRunning;
    if (app.lastUsedDate != null) mapped.lastUsedDate = app.lastUsedDate;
    if (app.useCount != null) mapped.useCount = app.useCount;
    // appPath and isFrontmost are deliberately withheld: id is enough for the
    // model, and one fewer confusable identifier is worth having.
    out.push(mapped);
  }
  return out;
}

/** The bytes behind an engine screenshot, which arrives inline or as a file. */
export async function screenshotBytes(url: string | null | undefined): Promise<Uint8Array | undefined> {
  if (url == null || url === "") return undefined;
  if (url.startsWith("file:")) return await fs.readFile(fileURLToPath(url));
  const inline = /^data:[^;,]+(?:;charset=[^;,]+)?;base64,([\s\S]+)$/iu.exec(url);
  return inline ? Buffer.from(inline[1]!, "base64") : undefined;
}

/**
 * What this module keeps per conversation: the engine.
 *
 * Per conversation, not per kernel. This module is loaded once and shared by
 * every conversation's context, so module-level state used to mean one engine
 * for all of them — a single cua-driver connection whose requests are strictly
 * ordered, so conversations queued behind each other, and whose resolution
 * cache and snapshot handle one conversation could consume or clear under
 * another. Keyed by `nodeRepl.contextKey`, each conversation gets its own
 * backend and connection to the one shared daemon (no extra process), and both
 * go away with its context; a reset starts over with a fresh one.
 */
interface ConversationState {
  backend?: Promise<ComputerUseBackend>;
}
const conversations = new WeakMap<object, ConversationState>();
/** For code running with no `nodeRepl` at all. */
const noReplKey = {};

/** The conversation executing now; a host without per-context keys (a
 *  single-context embedding) is one conversation per `nodeRepl`. */
function conversation(): ConversationState {
  const repl = (globalThis as { nodeRepl?: { contextKey?: unknown } }).nodeRepl;
  const key = repl?.contextKey;
  const k = key != null && typeof key === "object" ? key : (repl ?? noReplKey);
  let state = conversations.get(k);
  if (state == null) {
    state = {};
    conversations.set(k, state);
  }
  return state;
}

async function backend(): Promise<ComputerUseBackend> {
  const state = conversation();
  state.backend ??= selectBackend().catch((error: unknown) => {
    // Not cached: the next call should try again rather than repeat this failure.
    state.backend = undefined;
    throw error;
  });
  return await state.backend;
}

export const computer = {
  /** Does not target a specific app, so it needs no approval. */
  async listApps(): Promise<AppInfo[]> {
    reportToolSurface(null);
    return mapListApps(await (await backend()).listApps());
  },

  async getAppState(input: {
    app: AppIdentifier;
    disableDiff?: boolean;
    includeTree?: boolean;
    includeScreenshot?: boolean;
    query?: string;
    maxElements?: number;
    maxDepth?: number;
  }): Promise<AppState> {
    return await withApproval(input, async (approved, target, engine) => {
      const { skyshot } = await engine.getAppState(approved);
      return {
        app: approved.app,
        bundleIdentifier: target.bundleIdentifier,
        text: skyshot.text,
        screenshot: await screenshotBytes(skyshot.screenshot?.url),
      };
    });
  },

  /** For a conversation that lost its earlier trees; opens no connection. */
  async forgetTrees(): Promise<void> {
    (await conversation().backend)?.forgetTrees();
  },

  async click(input: {
    app: AppIdentifier;
    elementIndex?: number;
    x?: number;
    y?: number;
    mouseButton?: MouseButtonName;
    clickCount?: number;
    key?: string;
  }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.click(a));
  },

  async performAction(input: { app: AppIdentifier; elementIndex: number; action: string }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.performAction(a));
  },

  async pressKey(input: { app: AppIdentifier; key: string }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.pressKey(a));
  },

  async typeText(input: { app: AppIdentifier; text: string; elementIndex?: number }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.typeText(a));
  },

  /**
   * Paste text at the focus, leaving the user's clipboard as it was. The engine
   * can only put plain text back, so when anything else is on it the user is
   * asked first.
   */
  async paste(input: { app: AppIdentifier; text: string }): Promise<void> {
    await withApproval(input, async ({ app, text }, _target, engine) => {
      const { types } = await engine.clipboardRead();
      const restorable = types.every((type) => PLAIN_TEXT_TYPES.has(type));
      if (!restorable) await requestClipboardWrite();
      const previous = restorable && types.length > 0
        ? (await engine.clipboardRead({ includeText: true })).text
        : undefined;
      await engine.clipboardWrite({ text });
      try {
        await engine.pressKey({ app, key: process.platform === "darwin" ? "super+v" : "ctrl+v" });
        await new Promise((resolve) => setTimeout(resolve, PASTE_READ_MS));
      } finally {
        if (previous != null) await engine.clipboardWrite({ text: previous });
      }
    });
  },

  async scroll(input: {
    app: AppIdentifier;
    direction: DirectionName;
    elementIndex?: number;
    x?: number;
    y?: number;
    pages?: number;
  }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.scroll(a));
  },

  async setValue(input: { app: AppIdentifier; elementIndex: number; value: string }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.setValue(a));
  },

  async drag(input: { app: AppIdentifier; fromX: number; fromY: number; toX: number; toY: number }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.drag(a));
  },

  async bringToFront(input: { app: AppIdentifier }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.bringToFront(a));
  },

  async invokeMenu(input: { app: AppIdentifier; path: string[] }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.invokeMenu(a));
  },

  async setWindowFrame(input: {
    app: AppIdentifier;
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<WindowFrame> {
    return await withApproval(input, (a, _t, engine) => engine.setWindowFrame(a));
  },

  async zoom(input: {
    app: AppIdentifier;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }): Promise<Uint8Array | undefined> {
    return await withApproval(input, async (a, _t, engine) =>
      await screenshotBytes((await engine.zoom(a)).screenshot?.url));
  },

  async kill(input: { app: AppIdentifier }): Promise<void> {
    await withApproval(input, (a, _t, engine) => engine.killApp(a));
  },

  async verifyState(input: {
    app: AppIdentifier;
    expect: unknown[];
    timeoutMs?: number;
    stableSamples?: number;
  }): Promise<VerifyStateResult> {
    return await withApproval(input, (a, _t, engine) => engine.verifyState(a));
  },

  // ---- Not scoped to an app ----

  /** No approval: it reads display geometry, not content, and needs no TCC grant. */
  async getScreenSize(): Promise<ScreenSize> {
    reportToolSurface(null);
    return await (await backend()).getScreenSize();
  },

  async getDesktopState(): Promise<Uint8Array | undefined> {
    reportToolSurface(null);
    await requestSurfaceApproval({
      id: "desktop-capture",
      title: "Allow Computer Use to capture the whole screen?",
      subtitle: "This sees every open app, including ones you have not approved.",
    });
    const result = await (await backend()).getDesktopState();
    return await screenshotBytes(result.screenshot?.url);
  },

  async clipboardRead(input?: { includeText?: boolean }): Promise<ClipboardContents> {
    reportToolSurface(null);
    // Only the text read needs consent; listing the available types reveals
    // nothing about the content.
    if (input?.includeText) {
      await requestSurfaceApproval({
        id: "clipboard-read",
        title: "Allow Computer Use to read the clipboard?",
        subtitle: "The clipboard is shared by every app and may hold passwords or other secrets.",
      });
    }
    return await (await backend()).clipboardRead({ includeText: input?.includeText });
  },

  async clipboardWrite(input: { text?: string; imagePath?: string; filePath?: string }): Promise<{ types: string[] }> {
    reportToolSurface(null);
    await requestClipboardWrite();
    return await (await backend()).clipboardWrite({
      text: input.text,
      imagePath: input.imagePath,
      filePath: input.filePath,
    });
  },
};

export type ComputerClient = typeof computer;

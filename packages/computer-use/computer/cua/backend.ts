/**
 * `ComputerUseBackend` on top of the cua-driver daemon.
 *
 * Above this file an app is named by bundle id or path and an element by the
 * index its row has in the last tree. cua-driver addresses a pid, a window id
 * and an element token from one snapshot; this file translates.
 *
 * Two translations carry the weight:
 *
 *   1. **app to (pid, window_id)**. Operon's API is app-centric and cua-driver's
 *      is window-centric, so every call resolves the app to a live window first.
 *      The resolution is cached briefly, because an app that just restarted has
 *      a new pid and a cache that outlives that is worse than no cache.
 *   2. **tree text**. The model reads cua-driver's markdown as is: it is compact
 *      and carries the static text the structured `elements` array leaves out.
 *      The one thing markdown does not say is which rows are selected, so
 *      `elements` is used for that and nothing else.
 *
 * See docs/cua-driver-migration/design.md.
 */
import type {
  AppIdentifier,
  ClipboardContents,
  ComputerUseBackend,
  DirectionName,
  MacAppPolicyResult,
  MacWindowAppState,
  MouseButtonName,
  RequestOptions,
  ScreenSize,
  SkyDiscoveredApp,
  VerifyStateResult,
  WindowFrame,
} from "../backend.ts";
import { ServerErrorCode, SkyComputerUseError, SkyComputerUseTransportError, type NativePipeConnection } from "../wire.ts";
import type { UserInput } from "../../ipc.ts";
import { CuaDaemonTransport, type CuaToolResult } from "./daemon.ts";
import { parseKey, parseModifiers } from "./keys.ts";
import { diffTrees } from "./tree-diff.ts";

/** How long a resolved (app -> pid, window) mapping is trusted. */
const RESOLUTION_TTL_MS = 1_500;

/** A read this long after the last action is trusted as it is. */
const SETTLE_MS = 350;
/** Nothing at all changed yet: give a slow reaction (a window opening) longer. */
const SETTLE_UNCHANGED_MS = 600;
/** Stop waiting for a UI that keeps changing (a progress bar, a clock). */
const SETTLE_LIMIT_MS = 1_500;
const SETTLE_POLL_MS = 100;
/** A tree that takes this long to walk is read once, after the settle time:
 *  confirming it with a second walk would cost more than it saves. */
const SLOW_WALK_MS = 200;

/** How long a window that was closed can still be listed. */
const WINDOW_CLOSE_MS = 400;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An app the user touched this recently is one they are still using. */
const USER_IDLE_MS = 3_000;

/** Escape stops an agent that used the app within this time before. Later than
 *  that the user is most likely closing something of their own. */
const ESCAPE_REACH_MS = 60_000;

/** Ordinary windows, and the modal panels (alerts, open and save dialogs) an app
 *  puts above them. Menus, tooltips and palettes are on other layers. */
const WINDOW_LAYERS = new Set([0, 8]);

/** The window an action should address: frontmost of the ordinary, on-screen
 *  ones, falling back to any window when none is on screen. `z_index` grows
 *  toward the front, and is null when the driver cannot tell the stacking. The
 *  indicator macOS attaches to an app being captured is never a target. */
function pickWindow(windows: CuaWindow[]): CuaWindow | undefined {
  const own = windows.filter((w) => w.kind !== "window_sharing_indicator");
  const onScreen = own.filter((w) => w.is_on_screen && WINDOW_LAYERS.has(w.layer ?? 0));
  const pool = onScreen.length > 0 ? onScreen : own;
  return [...pool].sort((a, b) => (b.z_index ?? -1) - (a.z_index ?? -1))[0];
}

interface CuaApp {
  bundle_id?: string;
  name?: string;
  launch_path?: string;
  active?: boolean;
  last_used?: string;
  kind?: string;
  /** False for an installed-but-not-running app, whose `pid` is then 0. */
  running?: boolean;
  pid?: number;
}

interface CuaWindow {
  app_name?: string;
  pid: number;
  window_id: number;
  title?: string;
  is_on_screen?: boolean;
  layer?: number;
  z_index?: number | null;
  kind?: string;
}

interface CuaElement {
  element_index?: number;
  /** Current selection state, for rows, cells, tabs and radio buttons. */
  selected?: boolean;
}

interface Resolved {
  pid: number;
  windowId: number;
  bundleId: string;
  at: number;
}

/**
 * What the model last saw of an app: the window its element indexes and
 * screenshot coordinates refer to.
 *
 * Separate from `Resolved`, which is only a short-lived guess at which window is
 * in front. An element-indexed action goes to the window and snapshot the index
 * was read from, however long ago that was and whatever opened since, carried as
 * `<snapshot_id>:<element_index>`, the `element_token` the driver addresses
 * elements by. The token stays good until the window is read again and then
 * fails closed, so a click planned from an old tree is refused rather than
 * landing on whatever now has that number.
 */
interface Observation {
  pid: number;
  windowId: number;
  snapshotId?: string;
  /** When the read began: what the user did in the app since is not in it. */
  readAt: number;
  /** The last unfiltered tree shown, which the next diff is made against. */
  tree?: string;
}

/** One `get_window_state` reply, as text. */
interface TreeRead {
  snapshotId?: string;
  readAt: number;
  text: string;
  screenshot: { url: string } | null;
}

export interface CuaDriverBackendOptions {
  /** Opens the daemon socket. In the kernel this is `nodeRepl.nativePipe.createConnection`. */
  connect: (socketPath: string) => Promise<NativePipeConnection>;
  socketPath: string;
  /** The label of this conversation's driver session; see `cuaSessionLabel`. */
  session?: string;
  /** What the user did lately in the app with this pid. Without it, nothing here
   *  makes way for them. */
  userInput?: (pid: number) => Promise<UserInput>;
  /** The chat turn this call belongs to. Stopping with Escape lasts for one. */
  turnId?: () => string | undefined;
  /** The platform the driver runs on; this process's own by default. */
  platform?: NodeJS.Platform;
}

export class CuaDriverBackend implements ComputerUseBackend {
  private readonly options: CuaDriverBackendOptions;
  private readonly platform: NodeJS.Platform;
  /**
   * Actions return as soon as their input is delivered; the wait for the UI to
   * react belongs to the read that follows, and is paid once however many
   * actions came before it. The driver's own wait is up to 300 ms per action.
   *
   * Only the macOS driver has that wait. The others do not know the argument,
   * and refuse a call with one they do not know.
   */
  private readonly noActionWait: Record<string, unknown>;
  private transport: CuaDaemonTransport | undefined;
  private connecting: Promise<CuaDaemonTransport> | undefined;
  private readonly resolutions = new Map<string, Resolved>();
  private readonly observations = new Map<string, Observation>();
  /** When the last action on an app was delivered, and how long its tree last
   *  took to walk; together they decide how a read settles. */
  private readonly lastActionAt = new Map<string, number>();
  private readonly lastWalkMs = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  /** The apps used in the current turn: when each last was, by pid. */
  private turn: { id: string; usedAt: Map<number, number>; stopped: boolean } | undefined;

  constructor(options: CuaDriverBackendOptions) {
    this.options = options;
    this.platform = options.platform ?? process.platform;
    this.noActionWait = this.platform === "darwin" ? { post_action_wait: "none" } : {};
  }

  // ------------------------------- transport -------------------------------

  private async getTransport(): Promise<CuaDaemonTransport> {
    if (this.transport && !this.transport.isClosed) return this.transport;
    if (this.connecting) return await this.connecting;
    this.connecting = (async () => {
      const socket = await this.options.connect(this.options.socketPath);
      const transport = new CuaDaemonTransport(socket, { session: this.options.session });
      const meta = await transport.send({ method: "metadata" });
      if (!meta.ok) throw new SkyComputerUseTransportError("cua-driver did not answer metadata");
      if (this.options.session != null) await transport.startSession();
      this.transport = transport;
      return transport;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  /** Serialised like the Swift client's request queue, and for a second reason
   *  here: replies are matched in send order. */
  private run<T>(fn: (transport: CuaDaemonTransport) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => fn(await this.getTransport()));
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private async call(name: string, args: Record<string, unknown>, options?: RequestOptions): Promise<CuaToolResult> {
    // The clipboard still goes back to what the user had in it.
    if (name !== "clipboard_write") this.refuseIfStopped(name);
    const timeoutMs = options?.timeoutSeconds != null ? options.timeoutSeconds * 1000 : undefined;
    return await this.run(async (t) => {
      try {
        return await t.call(name, args, timeoutMs);
      } catch (error) {
        if (error instanceof SkyComputerUseError) error.message = translateDriverMessage(error.message, error.details);
        throw error;
      }
    });
  }

  // ------------------------------ resolution -------------------------------

  private async listCuaApps(): Promise<CuaApp[]> {
    const result = await this.call("list_apps", {});
    const apps = result.structuredContent?.apps;
    if (!Array.isArray(apps)) return [];
    // Loose Windows executables and Linux processes without a desktop
    // entry have no installed identity. Allow session approval by PID only.
    return (apps as CuaApp[]).map(app =>
      this.platform !== "darwin" && !app.bundle_id && app.pid
        ? { ...app, bundle_id: `process:${app.pid}:${app.name ?? ""}` }
        : app);
  }

  private static matchesQuery(app: CuaApp, query: string): boolean {
    const q = query.toLowerCase();
    if ((app.bundle_id ?? "").toLowerCase() === q) return true;
    if ((app.name ?? "").toLowerCase() === q) return true;
    const launchPath = (app.launch_path ?? "").toLowerCase();
    if (launchPath !== "" && (launchPath === q || q === launchPath.replace(/\/$/, ""))) return true;
    // `app` is often an .app bundle path once policy substituted appPath.
    if (launchPath !== "" && q.endsWith(".app") && launchPath === q) return true;
    /**
     * The bundle's own name, which is not localized.
     *
     * `name` is: a running System Settings reports "系统设置" on a Chinese Mac,
     * so an English request stops matching the moment the app is open — the app
     * resolves while closed, then vanishes once launched. The Swift engine
     * avoids this by also comparing the executable name
     * (`AppDiscovery.resolvedRunningApp`), and `launch_path`'s basename is the
     * same string.
     */
    const bundleName = launchPath.split("/").pop()?.replace(/\.app$/, "") ?? "";
    if (bundleName !== "" && bundleName === q.replace(/\.app$/, "")) return true;
    /**
     * Last resort: the bundle id's final segment ("com.apple.finder" → "finder").
     * Some system apps report no `launch_path` at all — Finder is one — and
     * would otherwise be unreachable by their English name on a localized Mac.
     * Guarded to non-bundle-id queries so "com.apple.mail" cannot match some
     * other app whose id happens to end in "mail".
     */
    if (!q.includes(".") && q.length >= 3) {
      const tail = (app.bundle_id ?? "").toLowerCase().split(".").pop() ?? "";
      if (tail !== "" && tail === q.replace(/\s+/g, "")) return true;
    }
    return false;
  }

  /** The frontmost ordinary window belonging to `pid`, or undefined. */
  private async windowFor(pid: number): Promise<CuaWindow | undefined> {
    const result = await this.call("list_windows", { pid });
    const windows = (result.structuredContent?.windows ?? []) as CuaWindow[];
    // Filter by pid again: the parameter is documented as a filter, but a window
    // addressed by the wrong pid is the exact failure this whole function exists
    // to prevent, so it is not worth trusting on the driver's word alone.
    return pickWindow(windows.filter((w) => w.pid === pid));
  }

  /**
   * Resolve an Operon `app` to the window cua-driver should act on.
   *
   * Two things here are load-bearing, and both were learned the hard way.
   *
   * **A closed app is launched, not failed.** `list_apps` reports every
   * *installed* app, so an app the user has never opened matches by name and
   * then has no window at all. The Swift engine launches it and polls for up to
   * five seconds (`AppDiscovery.resolve`), and every model prompt written
   * against this product assumes that: "open System Settings and…" is a single
   * request, not two.
   *
   * **Never fall back to another app's window.** The first version of this
   * picked the frontmost window of *any* app when the target had none, so
   * asking for a closed System Settings silently returned whatever happened to
   * be in front — OrbStack, in the report that found this — and every following
   * click landed there, cached for the resolution TTL. Addressing the wrong
   * application is far worse than refusing, so an unresolvable app now throws.
   */
  private async resolve(app: AppIdentifier): Promise<Resolved> {
    const cached = this.resolutions.get(app);
    if (cached && Date.now() - cached.at < RESOLUTION_TTL_MS) return cached;
    if (cached) {
      // Same process, possibly a different window in front: no need to list
      // every installed app again to find that out.
      const front = await this.windowFor(cached.pid);
      if (front) return this.remember(app, front, cached.bundleId);
    }

    const find = async () => {
      const apps = await this.listCuaApps();
      return apps.find((candidate) => CuaDriverBackend.matchesQuery(candidate, app));
    };
    let match = await find();
    if (!match) {
      throw new SkyComputerUseError({
        code: -32_000,
        message: `Computer Use could not find the app '${app}'.`,
        request: { app },
        requestType: "resolve",
      });
    }
    const bundleId = match.bundle_id ?? app;

    let best = match.pid ? await this.windowFor(match.pid) : undefined;
    if (!best) {
      // Not running, or running with no addressable window yet (a just-launched
      // app answers `list_apps` before its window exists). Launching counts as an
      // action: the first read waits for the window to fill in.
      this.lastActionAt.set(app, Date.now());
      const launched = await this.call(
        "launch_app",
        match.bundle_id ? { bundle_id: match.bundle_id } : { name: match.name ?? app },
      );
      // `launch_app` already reports the app it started, windows included, so the
      // common case costs no extra round trip.
      const app_ = (launched.structuredContent?.app ?? {}) as CuaApp & { windows?: CuaWindow[] };
      let pid = typeof app_.pid === "number" && app_.pid > 0 ? app_.pid : 0;
      if (pid) best = pickWindow((app_.windows ?? []).filter((w) => w.pid === pid));
      // Re-find by bundle id, never by the original query: a launched app reports
      // its *localized* name ("系统设置" for a "System Settings" request), so
      // re-running the name match here would lose the app it just started.
      for (let attempt = 0; attempt < 20 && !best; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (!pid) {
          const again = (await this.listCuaApps()).find(
            (candidate) => candidate.bundle_id != null && candidate.bundle_id === match.bundle_id,
          );
          pid = typeof again?.pid === "number" && again.pid > 0 ? again.pid : 0;
        }
        if (pid) best = await this.windowFor(pid);
      }
    }
    if (!best) {
      throw new SkyComputerUseError({
        code: -32_000,
        message: `The app '${app}' has no window Computer Use can address.`,
        request: { app },
        requestType: "resolve",
      });
    }
    return this.remember(app, best, bundleId);
  }

  private remember(app: AppIdentifier, window: CuaWindow, bundleId: string): Resolved {
    const resolved: Resolved = { pid: window.pid, windowId: window.window_id, bundleId, at: Date.now() };
    this.resolutions.set(app, resolved);
    return resolved;
  }

  /** Record a delivered action. The window in front may be another one now, so
   *  the resolution is re-checked; the snapshot the model is working from stays
   *  valid until it reads again. */
  private acted(app: AppIdentifier): void {
    this.lastActionAt.set(app, Date.now());
    const resolved = this.resolutions.get(app);
    if (resolved) resolved.at = 0;
  }

  // ------------------------------- the user --------------------------------

  /** The current turn, or undefined when the host does not name turns. */
  private currentTurn() {
    const id = this.options.turnId?.();
    if (id == null) return undefined;
    if (this.turn?.id !== id) this.turn = { id, usedAt: new Map(), stopped: false };
    return this.turn;
  }

  private refuseIfStopped(requestType: string): void {
    if (!this.currentTurn()?.stopped) return;
    throw new SkyComputerUseError({
      code: ServerErrorCode.userStoppedSession,
      message: "The user pressed Escape to stop Computer Use for this turn. Do not try again or look for another way: "
        + "end the turn with a short message that says they stopped you, what is done so far, and that you can continue if they want.",
      request: {},
      requestType,
    });
  }

  /** Note a use of the app, and learn what the user did in it. */
  private async noticeUser(pid: number, requestType: string): Promise<UserInput> {
    const input = await this.options.userInput?.(pid);
    if (!input) return {};
    const turn = this.currentTurn();
    if (turn) {
      for (const escape of input.escapes ?? []) {
        const used = turn.usedAt.get(escape.pid);
        if (used != null && escape.at > used && escape.at - used < ESCAPE_REACH_MS) turn.stopped = true;
      }
      this.refuseIfStopped(requestType);
      turn.usedAt.set(pid, Date.now());
    }
    return input;
  }

  /** Before an action: the user goes first. What they did since the last read may
   *  have moved what the action is aimed at. */
  private async makeWay(app: AppIdentifier, pid: number, requestType: string): Promise<void> {
    const { lastInputAt } = await this.noticeUser(pid, requestType);
    if (lastInputAt == null) return;
    const idle = Date.now() - lastInputAt;
    const readAt = this.observations.get(app)?.readAt;
    // Often a path by now, which approval put in the place of the name.
    const name = app.split("/").pop()!.replace(/\.app$/u, "");
    let message: string;
    if (idle < USER_IDLE_MS) {
      message = `The user is using '${name}' right now, so nothing was done. Wait ${Math.ceil((USER_IDLE_MS - idle) / 1000)} seconds, `
        + "call getAXState(), and go on from what it shows.";
    } else if (readAt != null && lastInputAt > readAt) {
      message = `The user did something in '${name}' since you last read it, so nothing was done. `
        + "Call getAXState() and go on from what it shows.";
    } else {
      return;
    }
    throw new SkyComputerUseError({ code: ServerErrorCode.userIntervened, message, request: { app }, requestType });
  }

  /**
   * Deliver an action. Everything that changes the UI goes through here.
   *
   * Without disturbing the user's own window where that is possible. On Windows
   * and Linux it often is not: a Chromium window, which is most desktop apps,
   * takes no typing, keys, scrolling or clicks at a point unless it is in front.
   * The driver says so before it sends anything, and the action is then given to
   * it once more to do in front: it activates the window, acts, and puts the
   * user's window back.
   *
   * macOS delivers to a window behind others, so a refusal there means something
   * else and stays one.
   */
  private async act(
    app: AppIdentifier,
    name: string,
    args: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<CuaToolResult> {
    if (typeof args.pid === "number") await this.makeWay(app, args.pid, name);
    try {
      return await this.call(name, args, options);
    } catch (error) {
      if (this.platform === "darwin" || args.delivery_mode != null || !needsForeground(error)) throw error;
      return await this.call(name, { ...args, delivery_mode: "foreground" }, options);
    } finally {
      // Also after a failure: a refused click can still have opened a menu.
      this.acted(app);
    }
  }

  // ------------------------------- tree text -------------------------------

  /**
   * The model-facing tree: cua-driver's markdown, with `(selected)` added after
   * the role on the rows that are selected.
   *
   * After the role rather than at the end of the line because a label or an
   * action name can contain newlines, so a row's first line may stop inside a
   * quoted string. Rows that appear only in `elements` are ignored: every number
   * the model can see comes from the markdown.
   */
  static renderTree(markdown: string, elements: CuaElement[]): string {
    const selected = new Set(
      elements.filter((element) => element.selected === true).map((element) => element.element_index),
    );
    if (selected.size === 0) return markdown;
    return markdown.replace(/^(\s*- \[(\d+)\] \S+)/gm, (row: string, _head: string, index: string) =>
      selected.has(Number(index)) ? `${row} (selected)` : row);
  }

  /**
   * A header for the tree, when there is something about it the model must know.
   *
   * A walk that ran out of budget needs no note here: the markdown says so
   * itself, in a PARTIAL TREE line. That leaves two facts it does not carry:
   *
   *  - how much of the window a `query` matched;
   *  - an input route the daemon has already refused for this window, which
   *    predicts the failure of an action rather than reporting it afterwards.
   *
   * Empty when there is nothing to say, so an ordinary tree gains no preamble.
   */
  static renderTreeNotes(structured: Record<string, unknown>, filtered = false): string {
    const notes: string[] = [];
    const returned = numberOr(structured.returned_element_count, NaN);
    const total = numberOr(structured.total_element_count, NaN);
    if (filtered && Number.isFinite(returned) && Number.isFinite(total) && returned < total) {
      notes.push(`query matched ${returned} of ${total} elements`);
    }
    const routes = (structured.background_input as { routes?: unknown } | undefined)?.routes;
    if (Array.isArray(routes)) {
      const refused = routes
        .filter((r): r is { route?: string; status?: string; reason?: string } =>
          typeof r === "object" && r != null)
        .filter((r) => r.status === "refused" && typeof r.route === "string");
      for (const route of refused) {
        notes.push(
          `the '${route.route}' input route is refused for this window`
          + `${route.reason ? ` (${route.reason})` : ""} — actions using it will fail`,
        );
      }
    }
    return notes.length === 0 ? "" : notes.map((note) => `[${note}]`).join("\n");
  }

  // ------------------------------ the interface -----------------------------

  async listApps(_options?: RequestOptions): Promise<SkyDiscoveredApp[]> {
    const apps = await this.listCuaApps();
    return apps.map((app) => ({
      appPath: app.launch_path ?? null,
      bundleIdentifier: app.bundle_id,
      displayName: app.name,
      isFrontmost: app.active === true,
      isRunning: app.running === true,
      lastUsedDate: app.last_used ?? null,
    }));
  }

  /**
   * Policy is Operon's, not the driver's, so it is computed here from the app
   * listing rather than asked of cua-driver, which has no equivalent concept.
   * The decision rules mirror the Swift `AppDiscovery.policyTarget`.
   */
  async getAppPolicy(app: AppIdentifier, _options?: RequestOptions): Promise<MacAppPolicyResult> {
    const query = app.trim();
    if (query === "") {
      throw new SkyComputerUseError({
        code: -32_000,
        message: "Computer Use needs an app name, bundle identifier or path.",
        request: { app },
        requestType: "getAppPolicy",
      });
    }
    const apps = await this.listCuaApps();
    const match = apps.find((candidate) => CuaDriverBackend.matchesQuery(candidate, query));
    const bundleIdentifier = match?.bundle_id ?? (query.includes(".") && !query.includes("/") ? query : "");
    if (bundleIdentifier === "") {
      throw new SkyComputerUseError({
        code: -32_000,
        message: `Computer Use could not find the app '${app}'.`,
        request: { app },
        requestType: "getAppPolicy",
      });
    }
    // No built-in block list: every app goes through the normal approval flow
    // (ask, or the user's own allow / block rules).
    return {
      allowPersistentApproval: !bundleIdentifier.startsWith("process:"),
      decision: "allowed",
      target: {
        appPath: match?.launch_path ?? bundleIdentifier,
        bundleIdentifier,
        displayName: match?.name ?? bundleIdentifier,
        risk: "low",
        warningSubtitle: null,
      },
    };
  }

  /** One read of a window. `tree` and `screenshot` choose what it captures. */
  private async readWindow(
    target: { pid: number; windowId: number },
    want: { tree: boolean; screenshot: boolean; query?: string; maxElements?: number; maxDepth?: number },
    options?: RequestOptions,
  ): Promise<TreeRead> {
    const request: Record<string, unknown> = {
      pid: target.pid,
      window_id: target.windowId,
      include_screenshot: want.screenshot,
    };
    // Only the macOS driver takes a format; the others answer with PNG.
    if (want.screenshot && this.platform === "darwin") request.screenshot_format = "jpeg";
    if (want.tree) {
      // `both` because the markdown does not say which rows are selected, and
      // `verbose` because the report of refused input routes is dropped without it.
      request.tree_format = "both";
      request.verbose = true;
      if (want.query != null && want.query !== "") request.query = want.query;
      if (want.maxElements != null) request.max_elements = want.maxElements;
      if (want.maxDepth != null) request.max_depth = want.maxDepth;
    } else {
      // Keeps the current snapshot's tokens valid.
      request.include_accessibility_tree = false;
    }
    const readAt = Date.now();
    const result = await this.call("get_window_state", request, options);
    const structured = result.structuredContent ?? {};
    const elements = Array.isArray(structured.elements) ? (structured.elements as CuaElement[]) : [];
    const markdown = typeof structured.tree_markdown === "string" ? structured.tree_markdown : "";
    const notes = CuaDriverBackend.renderTreeNotes(structured, request.query != null);
    const tree = CuaDriverBackend.renderTree(markdown, elements);
    return {
      snapshotId: typeof structured.snapshot_id === "string" ? structured.snapshot_id : undefined,
      readAt,
      text: notes === "" ? tree : `${notes}\n${tree}`,
      screenshot: want.screenshot ? screenshotUrl(result) : null,
    };
  }

  /**
   * Read the tree once the UI has stopped reacting to the last action.
   *
   * Settled means two reads in a row agree, or the read began late enough after
   * the action. A window whose tree is slow to walk is read once, after the
   * settle time: the walk itself is a wait, and a second one would double it.
   */
  private async settledTree(
    app: AppIdentifier,
    read: () => Promise<TreeRead>,
    before: string | undefined,
  ): Promise<TreeRead> {
    const actedAt = this.lastActionAt.get(app);
    const sinceAction = () => (actedAt == null ? Infinity : Date.now() - actedAt);
    const timed = async (): Promise<TreeRead> => {
      const started = Date.now();
      const result = await read();
      this.lastWalkMs.set(app, Date.now() - started);
      return result;
    };
    if (sinceAction() < SETTLE_MS && (this.lastWalkMs.get(app) ?? 0) > SLOW_WALK_MS) {
      await delay(SETTLE_MS - sinceAction());
    }
    let startedAt = sinceAction();
    let current = await timed();
    for (;;) {
      const enough = current.text === before ? SETTLE_UNCHANGED_MS : SETTLE_MS;
      if (startedAt >= enough || sinceAction() >= SETTLE_LIMIT_MS) break;
      await delay(SETTLE_POLL_MS);
      startedAt = sinceAction();
      const next = await timed();
      const same = next.text === current.text;
      current = next;
      if (same && current.text !== before) break;
    }
    // Waited out: the next read does not wait for this action again.
    if (this.lastActionAt.get(app) === actedAt) this.lastActionAt.delete(app);
    return current;
  }

  async getAppState(
    args: {
      app: AppIdentifier;
      /** Always the whole tree, even when little changed since the last one. */
      disableDiff?: boolean;
      /** Default true. */
      includeTree?: boolean;
      /** Default false. */
      includeScreenshot?: boolean;
      query?: string;
      maxElements?: number;
      maxDepth?: number;
    },
    options?: RequestOptions,
  ): Promise<MacWindowAppState> {
    try {
      return await this.readAppState(args, options);
    } catch (error) {
      // The window went away between being resolved and being read: an app that
      // rebuilt its window, or a dialog that closed. Resolve afresh, once.
      if (!isMissingWindow(error)) throw error;
      await this.forgetWindow(args.app);
      return await this.readAppState(args, options);
    }
  }

  /** The window this app was being addressed by is gone. A closing window stays
   *  listed for a moment, so looking for another one waits that moment out. */
  private async forgetWindow(app: AppIdentifier): Promise<void> {
    this.resolutions.delete(app);
    this.observations.delete(app);
    await delay(WINDOW_CLOSE_MS);
  }

  private async readAppState(
    args: Parameters<CuaDriverBackend["getAppState"]>[0],
    options?: RequestOptions,
  ): Promise<MacWindowAppState> {
    const includeTree = args.includeTree !== false;
    const includeScreenshot = args.includeScreenshot === true;
    const resolved = await this.resolve(args.app);
    const { pid, windowId } = resolved;
    const app = { bundleIdentifier: resolved.bundleId, pid };
    await this.noticeUser(pid, "getAppState");
    const previous = this.observations.get(args.app);
    const sameWindow = previous?.pid === pid && previous.windowId === windowId ? previous : undefined;

    if (!includeTree) {
      const acted = this.lastActionAt.get(args.app);
      if (acted != null && Date.now() - acted < SETTLE_MS) await delay(SETTLE_MS - (Date.now() - acted));
      const shot = await this.readWindow({ pid, windowId }, { tree: false, screenshot: true }, options);
      // The screenshot's coordinates belong to this window; a tree of another
      // one stops being what element indexes refer to.
      this.observations.set(args.app, { ...(sameWindow ?? { pid, windowId }), readAt: shot.readAt });
      return { app, skyshot: { text: "", screenshot: shot.screenshot } };
    }

    const filtered = (args.query != null && args.query !== "") || args.maxElements != null || args.maxDepth != null;
    const want = {
      tree: true,
      screenshot: false,
      query: args.query,
      maxElements: args.maxElements,
      maxDepth: args.maxDepth,
    };
    const read = await this.settledTree(
      args.app,
      () => this.readWindow({ pid, windowId }, want, options),
      filtered ? undefined : sameWindow?.tree,
    );
    const screenshot = includeScreenshot
      ? (await this.readWindow({ pid, windowId }, { tree: false, screenshot: true }, options)).screenshot
      : null;
    const change = filtered || args.disableDiff === true || sameWindow?.tree == null
      ? undefined
      : diffTrees(sameWindow.tree, read.text);
    this.observations.set(args.app, {
      pid,
      windowId,
      snapshotId: read.snapshotId,
      readAt: read.readAt,
      // A filtered read shows part of the window, so it is not a baseline.
      tree: filtered ? sameWindow?.tree : read.text,
    });
    return { app, skyshot: { text: change ?? read.text, screenshot } };
  }

  /** Make the next read of every app a whole tree, for a model that no longer
   *  has the earlier ones in front of it. */
  forgetTrees(): void {
    for (const observation of this.observations.values()) observation.tree = undefined;
  }

  /** The window the model is looking at, or the one in front when it has not looked. */
  private async windowTarget(app: AppIdentifier): Promise<Record<string, unknown>> {
    const seen = this.observations.get(app) ?? (await this.resolve(app));
    return { pid: seen.pid, window_id: seen.windowId };
  }

  /** Deliver an action to the window in front, which is where keys go. Refused
   *  because that window has just gone, it is delivered to the next one: the
   *  driver checks before it sends anything, so nothing happens twice. */
  private async actInFront(
    app: AppIdentifier,
    name: string,
    args: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<void> {
    const send = async () => {
      const front = await this.resolve(app);
      await this.act(app, name, { pid: front.pid, window_id: front.windowId, ...args }, options);
    };
    try {
      await send();
    } catch (error) {
      if (!isMissingWindow(error)) throw error;
      await this.forgetWindow(app);
      await send();
    }
  }

  private elementTarget(app: AppIdentifier, elementIndex: number): Record<string, unknown> {
    const seen = this.observations.get(app);
    if (seen?.snapshotId == null) {
      throw refusal("resolve", `There is no accessibility state of '${app}' to find element ${elementIndex} in. Call getAXState() first.`, { app, elementIndex });
    }
    return { pid: seen.pid, window_id: seen.windowId, element_token: `${seen.snapshotId}:${elementIndex}` };
  }

  async click(
    args: {
      app: AppIdentifier;
      clickCount?: number;
      elementIndex?: number;
      mouseButton?: MouseButtonName;
      key?: string;
      x?: number;
      y?: number;
    },
    options?: RequestOptions,
  ): Promise<void> {
    const count = args.clickCount ?? 1;
    const button = normalizeButton(args.mouseButton);
    // Only a window in front sees a held modifier, so the driver brings it there
    // for the click and puts the user's app back.
    const held = args.key == null ? {} : { modifier: parseModifiers(args.key, this.platform), delivery_mode: "foreground" };
    if (!Number.isInteger(count) || count < 1 || count > 3) {
      throw refusal("click", "clickCount must be 1, 2 or 3.", args);
    }
    if (args.elementIndex != null) {
      const target = this.elementTarget(args.app, args.elementIndex);
      // The driver presses an element through accessibility, which has no
      // keyboard: it accepts a modifier there and drops it without a word.
      if (args.key == null && count === 1) {
        await this.act(args.app, "click", { ...target, button, ...this.noActionWait }, options);
      } else if (args.key == null && count === 2 && button === "left") {
        await this.act(args.app, "double_click", { ...target, ...this.noActionWait }, options);
      } else {
        throw refusal(
          "click",
          `Clicking an element${count === 1 ? "" : ` ${count} times`}${button === "left" ? "" : ` with the ${button} button`}${args.key == null ? "" : ` with ${args.key} held`} is not available. Take a screenshot and click a point instead.`,
          args,
        );
      }
      return;
    }
    if (args.x == null || args.y == null) {
      throw refusal("click", "click needs an element index or a point.", args);
    }
    await this.act(
      args.app,
      "click",
      { ...(await this.windowTarget(args.app)), x: args.x, y: args.y, count, button, ...held, ...this.noActionWait },
      options,
    );
  }

  /**
   * Invoke an action an element lists in the tree: one of the standard ones
   * (`press`, `showmenu`, `pick`, …) or a name from its `custom_actions`.
   *
   * `raise` is the one listed name the driver's click does not take; it means
   * bringing the window forward, which is its own tool.
   */
  async performAction(
    args: { app: AppIdentifier; elementIndex: number; action: string },
    options?: RequestOptions,
  ): Promise<void> {
    const target = this.elementTarget(args.app, args.elementIndex);
    if (args.action.trim().toLowerCase() === "raise") {
      await this.bringToFront({ app: args.app }, options);
      return;
    }
    // The Linux driver takes no name: a click there does what the element is for.
    if (this.platform === "linux") {
      if (!/^(?:press|click|activate|jump|dodefault)$/iu.test(args.action.trim())) {
        throw refusal(
          "performSecondaryAction",
          `Only an element's main action can be invoked by name on Linux, not "${args.action}". For its menu, take a screenshot and click a point with mouseButton "right".`,
          args,
        );
      }
      await this.act(args.app, "click", { ...target, button: "left" }, options);
      return;
    }
    try {
      await this.act(args.app, "click", { ...target, action: args.action, ...this.noActionWait }, options);
    } catch (error) {
      if (!(error instanceof Error) || !/unknown action/iu.test(error.message)) throw error;
      throw refusal(
        "performSecondaryAction",
        `Element ${args.elementIndex} does not take the action "${args.action}". Use one of the actions or custom_actions its row lists, other than increment, decrement, delete and zoomwindow. For a slider, stepper or text field use setValue(); to delete, select the item and press a key.`,
        args,
      );
    }
  }

  async pressKey(args: { app: AppIdentifier; key: string }, options?: RequestOptions): Promise<void> {
    const { modifiers, key } = parseKey(args.key, this.platform);
    // A chord goes through `hotkey`, which also runs a menu item's shortcut
    // while the app is in the background.
    if (modifiers.length > 0) {
      await this.actInFront(args.app, "hotkey", { keys: [...modifiers, key], ...this.noActionWait }, options);
    } else {
      await this.actInFront(args.app, "press_key", { key, ...this.noActionWait }, options);
    }
  }

  async typeText(
    args: { app: AppIdentifier; text: string; elementIndex?: number },
    options?: RequestOptions,
  ): Promise<void> {
    if (args.elementIndex != null) {
      const target = this.elementTarget(args.app, args.elementIndex);
      await this.act(args.app, "type_text", { ...target, text: args.text, ...this.noActionWait }, options);
      return;
    }
    await this.actInFront(args.app, "type_text", { text: args.text, ...this.noActionWait }, options);
  }

  async scroll(
    args: { app: AppIdentifier; direction: DirectionName; elementIndex?: number; x?: number; y?: number; pages?: number },
    options?: RequestOptions,
  ): Promise<void> {
    const target = args.elementIndex != null
      ? this.elementTarget(args.app, args.elementIndex)
      : await this.windowTarget(args.app);
    const payload: Record<string, unknown> = {
      ...target,
      direction: normalizeDirection(args.direction),
      by: "page",
      amount: args.pages ?? 1,
      ...this.noActionWait,
    };
    if (args.elementIndex == null && args.x != null && args.y != null) {
      payload.x = args.x;
      payload.y = args.y;
    }
    await this.act(args.app, "scroll", payload, options);
  }

  async setValue(
    args: { app: AppIdentifier; elementIndex: number; value: string },
    options?: RequestOptions,
  ): Promise<void> {
    const write = () => this.act(
      args.app,
      "set_value",
      { ...this.elementTarget(args.app, args.elementIndex), value: args.value, ...this.noActionWait },
      options,
    );
    const { structuredContent } = await write();
    // On Linux the driver selects what is in the field and types over it. A busy
    // Chromium can select late, over the first letters typed. The driver reads
    // the field back, so that shows, and writing it again starts from nothing.
    if (this.platform === "linux" && lostItsStart(args.value, structuredContent?.readback)) await write();
  }

  async drag(
    args: { app: AppIdentifier; fromX: number; fromY: number; toX: number; toY: number },
    options?: RequestOptions,
  ): Promise<void> {
    await this.act(
      args.app,
      "drag",
      {
        ...(await this.windowTarget(args.app)),
        from_x: args.fromX, from_y: args.fromY, to_x: args.toX, to_y: args.toY,
        // 2 ms a step. The Linux driver does not count the final release as its
        // own input: more than 10 ms after the last step (default 25) it reads
        // as the user's mouse, and the user's window is not given back.
        ...(this.platform === "linux" ? { steps: 200 } : {}),
        ...this.noActionWait,
      },
      options,
    );
  }

  /** Raise the app's window without clicking in it. */
  async bringToFront(args: { app: AppIdentifier }, options?: RequestOptions): Promise<void> {
    await this.act(args.app, "bring_to_front", await this.windowTarget(args.app), options);
  }

  async invokeMenu(
    args: { app: AppIdentifier; path: readonly string[] },
    options?: RequestOptions,
  ): Promise<void> {
    if (args.path.length === 0) {
      throw refusal("invokeMenu", "invokeMenu needs a path, e.g. ['File', 'Save'].", args);
    }
    // Menu targeting is window-scoped but never element-scoped: the menu bar is
    // not inside the window, so a snapshot handle would mean nothing here.
    await this.actInFront(args.app, "invoke_menu", { path: [...args.path] }, options);
  }

  async setWindowFrame(
    args: { app: AppIdentifier; x: number; y: number; width: number; height: number },
    options?: RequestOptions,
  ): Promise<WindowFrame> {
    const result = await this.act(
      args.app,
      "set_window_frame",
      { ...(await this.windowTarget(args.app)), x: args.x, y: args.y, width: args.width, height: args.height },
      options,
    );
    const structured = result.structuredContent ?? {};
    const frame = (structured.frame ?? structured) as Record<string, unknown>;
    return {
      x: numberOr(frame.x, args.x),
      y: numberOr(frame.y, args.y),
      width: numberOr(frame.width, args.width),
      height: numberOr(frame.height, args.height),
    };
  }

  async zoom(
    args: { app: AppIdentifier; x1: number; y1: number; x2: number; y2: number },
    options?: RequestOptions,
  ): Promise<{ screenshot: { url?: string | null; mimeType?: string | null } | null }> {
    const result = await this.call(
      "zoom",
      { ...(await this.windowTarget(args.app)), x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2 },
      options,
    );
    return { screenshot: screenshotUrl(result) };
  }

  async killApp(args: { app: AppIdentifier }, options?: RequestOptions): Promise<void> {
    const resolved = await this.resolve(args.app);
    await this.makeWay(args.app, resolved.pid, "killApp");
    await this.call("kill_app", { pid: resolved.pid }, options);
    // The pid is gone; anything remembered about it would address nothing.
    this.resolutions.delete(args.app);
    this.observations.delete(args.app);
  }

  async verifyState(
    args: {
      app: AppIdentifier;
      expect: readonly unknown[];
      timeoutMs?: number;
      stableSamples?: number;
    },
    options?: RequestOptions,
  ): Promise<VerifyStateResult> {
    if (args.expect.length === 0 || args.expect.length > 8) {
      throw refusal("verifyState", "verifyState takes one to eight predicates, combined with AND.", args);
    }
    const payload: Record<string, unknown> = {
      ...(await this.windowTarget(args.app)),
      expect: [...args.expect],
      include_screenshot: false,
    };
    if (args.timeoutMs != null) payload.timeout_ms = args.timeoutMs;
    if (args.stableSamples != null) payload.stable_samples = args.stableSamples;
    const result = await this.call("verify_state", payload, options);
    const structured = result.structuredContent ?? {};
    return {
      // `unknown` is the honest default: absence of evidence is never success.
      status: typeof structured.status === "string" ? structured.status : "unknown",
      results: Array.isArray(structured.results) ? structured.results : undefined,
    };
  }

  async getScreenSize(options?: RequestOptions): Promise<ScreenSize> {
    const structured = (await this.call("get_screen_size", {}, options)).structuredContent ?? {};
    return {
      width: numberOr(structured.width, 0),
      height: numberOr(structured.height, 0),
      // Retina reports 2.0. Actions take points, screenshots are in pixels, so a
      // caller mixing the two without this factor clicks at half the intended spot.
      scaleFactor: numberOr(structured.scale_factor ?? structured.backing_scale_factor, 1),
    };
  }

  async getDesktopState(
    options?: RequestOptions,
  ): Promise<{ screenshot: { url?: string | null; mimeType?: string | null } | null; width?: number; height?: number }> {
    const result = await this.call("get_desktop_state", {}, options);
    const structured = result.structuredContent ?? {};
    return {
      screenshot: screenshotUrl(result),
      width: typeof structured.width === "number" ? structured.width : undefined,
      height: typeof structured.height === "number" ? structured.height : undefined,
    };
  }

  async clipboardRead(
    args: { includeText?: boolean } = {},
    options?: RequestOptions,
  ): Promise<ClipboardContents> {
    const structured = (await this.call(
      "clipboard_read",
      args.includeText ? { include_text: true } : {},
      options,
    )).structuredContent ?? {};
    const types = Array.isArray(structured.types)
      ? structured.types.filter((t): t is string => typeof t === "string")
      : [];
    return { types, text: typeof structured.text === "string" ? structured.text : undefined };
  }

  async clipboardWrite(
    args: { text?: string; imagePath?: string; filePath?: string },
    options?: RequestOptions,
  ): Promise<{ types: string[] }> {
    const payload: Record<string, unknown> = {};
    if (args.text != null) payload.text = args.text;
    if (args.imagePath != null) payload.image_path = args.imagePath;
    if (args.filePath != null) payload.file_path = args.filePath;
    // The daemon replaces the clipboard with exactly one value.
    if (Object.keys(payload).length !== 1) {
      throw refusal("clipboardWrite", "clipboardWrite takes exactly one of text, imagePath or filePath.", args);
    }
    const structured = (await this.call("clipboard_write", payload, options)).structuredContent ?? {};
    return {
      types: Array.isArray(structured.types)
        ? structured.types.filter((t): t is string => typeof t === "string")
        : [],
    };
  }

  dispose(): void {
    this.transport?.end();
    this.transport = undefined;
    this.resolutions.clear();
    this.observations.clear();
    this.lastActionAt.clear();
    this.lastWalkMs.clear();
  }
}

function refusal(requestType: string, message: string, request: unknown): SkyComputerUseError {
  return new SkyComputerUseError({ code: -32_000, message, request, requestType });
}

/** The driver sent nothing, because only a window in front takes this action.
 *  Part of an action may have been sent under any other `effect`, and an app
 *  that runs with more rights than the driver takes no input in front either. */
function needsForeground(error: unknown): boolean {
  if (!(error instanceof SkyComputerUseError) || error.details == null) return false;
  const { code, effect, escalation } = error.details;
  return (effect === "refused" || effect === "none")
    && code !== "background_uipi_blocked"
    && (escalation as { recommended?: unknown } | null | undefined)?.recommended === "foreground";
}

/** Whether a field holds only the end of what was written to it. */
function lostItsStart(written: string, readback: unknown): boolean {
  return typeof readback === "string" && readback !== "" && readback !== written && written.endsWith(readback);
}

/** The driver says the window it was given is not there (any more). */
function isMissingWindow(error: unknown): boolean {
  return error instanceof Error
    && /window_id_not_found|window_not_found|not a live window|no record of window|no matching AXWindow|window_owner_pid_mismatch/iu
      .test(error.message);
}

/**
 * A driver message in the words of the API the model is using.
 *
 * The driver writes for a caller of its own tools: it says to call
 * `get_window_state`, to send an `element_token`, to pass `delivery_mode`. None
 * of those exist here, and a model told to use them goes looking for them.
 */
export function translateDriverMessage(message: string, details?: Record<string, unknown>): string {
  if (/element_token.*(?:stale|out of range|unknown)|stale.*element_token/iu.test(message)) {
    return "That element is not in the latest state of the app. Call getAXState() and use an index from what it returns.";
  }
  if (/No screenshot (?:frame|of window)/iu.test(message)) {
    return "Points are in pixels of the latest screenshot of this window, and there is none. Call getScreenshot() first.";
  }
  if (details?.code === "background_uipi_blocked" && details.effect === "refused") {
    return "This app runs as administrator, and Windows lets no input from here reach it. Nothing was done; ask the user to do this step.";
  }
  if (details?.code === "wm_chord_unavailable") {
    return `${String(details.chord)} belongs to the desktop, not to the app, so it was not pressed. Shortcuts of an app mostly use ctrl here, for example ctrl+c.`;
  }
  return message
    .split("\n")
    .filter((line) => !/^\s*Next:/u.test(line))
    .join("\n")
    .replace(/\b(?:re-?)?call (?:`)?get_window_state(?:`)?(?:\([^)]*\))?/giu, "call getAXState()")
    .replace(/`?get_window_state`?(?:\([^)]*\))?/gu, "getAXState()")
    .replace(/`?delivery_mode:?\s*"?foreground"?`?/gu, "bringToFront() first")
    .replace(/\s*Call list_windows for current window_ids\./gu, "")
    .trim();
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * cua-driver normally returns an inline image content block. A caller can also
 * request file output, in which case the path is in structuredContent. The
 * client materializes inline data URLs to short file URLs before returning to
 * the model.
 */
function screenshotUrl(result: CuaToolResult): { url: string } | null {
  const structured = result.structuredContent ?? {};
  for (const key of ["screenshot_file_path", "screenshot_path", "screenshot_file", "screenshot_out_file", "image_path"]) {
    const value = structured[key];
    if (typeof value === "string" && value !== "") {
      return { url: value.startsWith("file:") ? value : `file://${value}` };
    }
  }
  const nested = structured.screenshot;
  if (nested != null && typeof nested === "object") {
    const path = (nested as { path?: unknown; url?: unknown }).path ?? (nested as { url?: unknown }).url;
    if (typeof path === "string" && path !== "") {
      return { url: path.startsWith("file:") ? path : `file://${path}` };
    }
  }
  const image = result.content?.find((item) => item.type === "image" && typeof item.data === "string" && item.data !== "");
  if (image?.data) {
    return { url: `data:${image.mimeType ?? "image/png"};base64,${image.data}` };
  }
  return null;
}

function normalizeButton(button: MouseButtonName | undefined): "left" | "right" | "middle" {
  if (button == null) return "left";
  const value = button.toLowerCase();
  if (value === "r" || value === "right") return "right";
  if (value === "m" || value === "middle") return "middle";
  return "left";
}

function normalizeDirection(direction: DirectionName): string {
  const value = String(direction).toLowerCase();
  if (value === "u" || value === "up") return "up";
  if (value === "d" || value === "down") return "down";
  if (value === "l" || value === "left") return "left";
  if (value === "r" || value === "right") return "right";
  throw new TypeError(`Invalid scroll direction: ${direction}`);
}

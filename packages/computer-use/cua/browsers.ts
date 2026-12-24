import { unavailable } from "./app.ts";
import type { CuaOutput, DocumentedBrowser, ObservationOptions } from "./output.ts";

// ---- The parts of `agent.browsers` (packages/browser-use) used here ----

export interface TabSummary {
  id: string;
  title?: string;
  url?: string;
}

type Vec2 = [x: number, y: number];
type Target = number | Vec2;
type Direction = "up" | "down" | "left" | "right" | "u" | "d" | "l" | "r";

export interface TabClickOptions {
  mouseButton?: "left" | "right" | "middle" | "l" | "r" | "m";
  clickCount?: number;
  key?: string;
  durationMs?: number;
}

/** `tab.ax`: the page as numbered elements, and input aimed at them. */
export interface SdkTabAx {
  get(content: "state", options?: { disableDiffing?: boolean }): Promise<string>;
  get(content: "screenshot"): Promise<Uint8Array>;
  get(content: "both", options?: { disableDiffing?: boolean }): Promise<{ state: string; screenshot: Uint8Array }>;
  move(target: Target): Promise<void>;
  click(target: Target, options?: TabClickOptions): Promise<void>;
  drag(from: Vec2, to: Vec2): Promise<void>;
  scroll(target: Target, direction: Direction, pages?: number): Promise<void>;
  setValue(elementIndex: number, value: string): Promise<void>;
  selectText(
    elementIndex: number,
    text: string,
    options?: { prefix?: string; suffix?: string; selectionType?: "text" | "cursor_before" | "cursor_after" },
  ): Promise<void>;
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;
  paste(elementIndex: number | null, text: string, options?: { format?: "text" | "md" | "html" }): Promise<void>;
  pressKey(elementIndex: number | null, key: string, options?: { durationMs?: number }): Promise<void>;
  typeText(elementIndex: number | null, text: string): Promise<void>;
}

export interface SdkTab {
  readonly id: string;
  /** Absent where the page can only be read as DOM (MCP Apps). */
  readonly ax?: SdkTabAx;
  readonly playwright: {
    domSnapshot(): Promise<string>;
    waitForLoadState?(options: { state: "domcontentloaded"; timeout: number }): Promise<void>;
  };
  screenshot(): Promise<Uint8Array>;
  goto(url: string): Promise<void>;
}

export interface SdkBrowser extends DocumentedBrowser {
  tabs: {
    list(): Promise<TabSummary[]>;
    get(id: string): Promise<SdkTab>;
    "new"(): Promise<SdkTab>;
  };
  /** Members a backend does not support are absent. */
  user: {
    openTabs?(): Promise<TabSummary[]>;
    claimTab?(tab: string | TabSummary): Promise<SdkTab>;
  };
  capabilities: {
    list(): Promise<Array<{ id: string }>>;
    get(id: string): Promise<unknown>;
  };
  nameSession?(name: string): Promise<void>;
}

interface SdkBrowserInfo {
  id: string;
  name: string;
  family?: string;
  type: string;
  metadata?: Record<string, string>;
}

export interface SdkBrowsers {
  list(): Promise<SdkBrowserInfo[]>;
  get(id: string): Promise<SdkBrowser>;
  getForUrl(url: string): Promise<SdkBrowser>;
  getDefault(): Promise<SdkBrowser>;
}

// ---- What the model sees ----

export interface BrowserInfo {
  id: string;
  name: string;
  family?: string;
  type: string;
  metadata?: Record<string, string>;
}

export interface TabInfo extends TabSummary {
  browserId: string;
}

export interface BrowserOptions {
  browser?: string;
}

export interface TabStateOptions extends ObservationOptions {
  disableDiffing?: boolean;
}

/** `example.com` and `localhost:3000` as a person would type them. */
export function normalizeUrl(input: string): string {
  const url = input.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(url) || /^(?:about|data|file|blob|chrome):/iu.test(url)) return url;
  const local = /^(?:localhost|[\w-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/iu.test(url);
  return `${local ? "http" : "https"}://${url}`;
}

/** How long a page that is navigating gets to show something. */
const LOAD_LIMIT_MS = 5_000;
/** How long a page that keeps changing is waited for. */
const SETTLE_LIMIT_MS = 1_000;
const SETTLE_POLL_MS = 150;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A read that fell between two documents; the next one succeeds. */
function isNavigating(error: unknown): boolean {
  return error instanceof Error
    && /injected helper is missing|context was destroyed|cannot find context|inspected target navigated/iu.test(error.message);
}

/**
 * The DOM snapshot of a tab without `ax`, once it has stopped changing: two in a
 * row that agree. Actions on such a tab go through its locators, so there is
 * nothing here that says whether one was just made; a snapshot takes milliseconds.
 */
async function settledSnapshot(tab: SdkTab): Promise<string> {
  const started = Date.now();
  const snapshot = async (): Promise<string> => {
    for (;;) {
      // A page that never finishes loading still has something to show.
      await tab.playwright.waitForLoadState?.({ state: "domcontentloaded", timeout: LOAD_LIMIT_MS }).catch(() => {});
      try {
        return await tab.playwright.domSnapshot();
      } catch (error) {
        if (!isNavigating(error) || Date.now() - started > LOAD_LIMIT_MS) throw error;
        await delay(SETTLE_POLL_MS);
      }
    }
  };
  let current = await snapshot();
  for (const first = Date.now(); Date.now() - first < SETTLE_LIMIT_MS;) {
    await delay(SETTLE_POLL_MS);
    const next = await snapshot();
    if (next === current) break;
    current = next;
  }
  return current;
}

/** Every way to act on a page by element index or point; `tab.ax` does the work. */
const INPUTS = [
  "move", "click", "drag", "scroll", "setValue", "selectText", "performSecondaryAction", "paste", "pressKey", "typeText",
] as const;

type TabInputs = Pick<SdkTabAx, (typeof INPUTS)[number]>;

function inputsOf(ax: SdkTabAx | undefined): TabInputs {
  const inputs = INPUTS.map((name) => [
    name,
    ax == null
      ? unavailable(
          `tab.${name}`,
          "This tab has no element indexes. Use its Playwright locators, such as tab.playwright.getByRole(\"button\", { name }).click().",
        )
      : (...args: never[]) => (ax[name] as (...values: never[]) => Promise<void>)(...args),
  ]);
  return Object.fromEntries(inputs) as TabInputs;
}

/**
 * A browser tab with this API's methods added.
 *
 * The tab stays what it was, on the prototype: every documented member is
 * reached through it. `id` is repeated as an own property because an API that is
 * handed a tab copies its own properties.
 */
export function bindTab<T extends SdkTab>(tab: T, output: CuaOutput) {
  const { ax } = tab;
  let shown = output.repeats;
  /** Changes only make sense to a reader who still has the tree they are changes to. */
  const diffing = (options?: TabStateOptions): { disableDiffing?: boolean } => {
    const forgotten = shown !== output.repeats;
    shown = output.repeats;
    return { disableDiffing: forgotten || options?.disableDiffing };
  };
  const read = async (options?: TabStateOptions): Promise<string> =>
    ax != null ? await ax.get("state", diffing(options)) : await settledSnapshot(tab);

  const methods = {
    id: tab.id,

    async getAXState(options?: TabStateOptions): Promise<string> {
      const state = await read(options);
      output.show(state, options);
      return state;
    },

    async getScreenshot(options?: ObservationOptions): Promise<Uint8Array> {
      const image = ax != null ? await ax.get("screenshot") : await tab.screenshot();
      await output.showImage(image, options);
      return image;
    },

    async getAXStateAndScreenshot(
      options?: TabStateOptions,
    ): Promise<{ state: string; screenshot: Uint8Array }> {
      const { state, screenshot } = ax != null
        ? await ax.get("both", diffing(options))
        : { state: await settledSnapshot(tab), screenshot: await tab.screenshot() };
      output.show(state, options);
      await output.showImage(screenshot, options);
      return { state, screenshot };
    },

    ...inputsOf(ax),
  };
  return Object.assign(Object.create(tab) as object, methods) as typeof methods & T;
}

/** The kinds of browser a session may use, as `BrowserInfo.type` spells them. */
export type BrowserType = "iab" | "extension" | "cdp" | "mcpapps";

const TYPE_NAMES: Record<string, string> = {
  iab: "The in-app browser",
  extension: "Chrome control",
  mcpapps: "MCP App control",
};

/**
 * `allowed` is which browsers this session was given. Discovery finds every
 * browser that is running, so without it a session with only the in-app browser
 * would be shown the tabs of the user's own Chrome.
 */
export function createBrowserApi(browsers: SdkBrowsers, output: CuaOutput, allowed: readonly BrowserType[]) {
  /** One binding per browser: a new one is a new connection to it. */
  const bound = new Map<string, Promise<SdkBrowser>>();

  const isAllowed = (info: SdkBrowserInfo) => (allowed as readonly string[]).includes(info.type);

  async function listInfos(): Promise<BrowserInfo[]> {
    return (await browsers.list()).filter(isAllowed).map(({ id, name, family, type, metadata }) => ({
      id,
      name,
      ...(family != null ? { family } : {}),
      type,
      ...(metadata != null ? { metadata } : {}),
    }));
  }

  /** Throws for a browser that is there but not this session's to use. */
  async function check(id: string): Promise<void> {
    const type = id === "chrome" ? "extension" : id;
    const infos = await browsers.list();
    const info = infos.find((candidate) => candidate.id === id)
      ?? infos.find((candidate) => candidate.family === id)
      ?? infos.find((candidate) => candidate.type === type);
    const denied = info != null ? !isAllowed(info) : type in TYPE_NAMES && !(allowed as readonly string[]).includes(type);
    if (denied) {
      throw new Error(`${TYPE_NAMES[info?.type ?? type] ?? "This browser"} is disabled in this session. Browsers here: ${allowed.join(", ")}.`);
    }
  }

  /** The browser for a URL, or the default one, among those allowed. */
  async function suggest(url: string | undefined): Promise<SdkBrowser> {
    const browser = url == null ? await browsers.getDefault() : await browsers.getForUrl(url);
    const infos = await listInfos();
    if (infos.some((info) => info.id === browser.browserId)) return browser;
    // MCP Apps open no pages, so theirs is never the browser for one.
    const other = infos.find((info) => info.type !== "mcpapps");
    if (other == null) throw new Error(`No browser is available. Browsers this session may use: ${allowed.join(", ")}.`);
    return await browsers.get(other.id);
  }

  async function select(id: string | undefined, url?: string): Promise<SdkBrowser> {
    let browser: SdkBrowser;
    if (id != null) {
      if (!bound.has(id)) {
        await check(id);
        bound.set(id, browsers.get(id));
      }
      try {
        browser = await (bound.get(id) as Promise<SdkBrowser>);
      } catch (error) {
        bound.delete(id);
        throw error;
      }
    } else {
      browser = await suggest(url);
    }
    // Two names for one browser ("extension", its id) share the first binding.
    const known = await (bound.get(browser.browserId) ?? browser);
    bound.set(known.browserId, Promise.resolve(known));
    return known;
  }

  /** A binding whose browser went away is dropped, so the next call reconnects. */
  async function use<T>(id: string | undefined, run: (browser: SdkBrowser) => Promise<T>): Promise<T> {
    const browser = await select(id);
    try {
      return await run(browser);
    } catch (error) {
      if (error instanceof Error && /connection (?:is )?closed|disconnected|socket/iu.test(error.message)) bound.clear();
      throw error;
    }
  }

  async function tabsOf(browser: SdkBrowser): Promise<TabInfo[]> {
    const own = await browser.tabs.list();
    const open = (await browser.user.openTabs?.().catch(() => undefined)) ?? [];
    const all = new Map<string, TabSummary>();
    for (const tab of [...open, ...own]) all.set(tab.id, tab);
    return [...all.values()].map(({ id, title, url }) => ({
      id,
      browserId: browser.browserId,
      ...(title != null ? { title } : {}),
      ...(url != null ? { url } : {}),
    }));
  }

  async function open(tab: SdkTab, browser: SdkBrowser) {
    const bindTo = bindTab(tab, output);
    await output.introduce(browser);
    // Whole, whatever this conversation read of the page before: the caller may
    // be starting over.
    output.show(await bindTo.getAXState({ emit: false, disableDiffing: true }));
    return bindTo;
  }

  return {
    listInfos,
    tabsOf,
    select,

    api: {
      /** Select a browser without opening a tab. */
      async getBrowser(options?: { id?: string; extensionInstanceId?: string; url?: string }): Promise<SdkBrowser> {
        const url = options?.url == null ? undefined : normalizeUrl(options.url);
        const browser = await select(options?.id ?? options?.extensionInstanceId, url);
        await output.introduce(browser);
        output.show({ browserId: browser.browserId });
        return browser;
      },

      async createBrowserTab(
        browserId: string,
        url?: string,
        options?: { visible?: boolean; sessionName?: string },
      ) {
        if (typeof browserId !== "string" || browserId.trim() === "") {
          throw new Error("createBrowserTab needs a browser id, such as \"iab\" or \"extension\".");
        }
        return await use(browserId, async (browser) => {
          // Settings first, so a tab is not left open by one that does not apply.
          if (options?.sessionName != null) {
            if (typeof browser.nameSession !== "function") {
              throw new Error(`Browser ${browser.browserId} does not take a sessionName.`);
            }
            await browser.nameSession(options.sessionName);
          }
          if (options?.visible != null) {
            const supported = (await browser.capabilities.list()).some(({ id }) => id === "visibility");
            if (!supported) throw new Error(`Browser ${browser.browserId} does not take the visible option.`);
            const visibility = (await browser.capabilities.get("visibility")) as {
              set(visible: boolean): Promise<void>;
            };
            await visibility.set(options.visible);
          }
          const tab = await browser.tabs.new();
          if (url != null) await tab.goto(normalizeUrl(url));
          return await open(tab, browser);
        });
      },

      /** Bind a tab that is already open, by id or exact URL. */
      async getTab(reference: string | { url: string }, options?: BrowserOptions) {
        const byId = typeof reference === "string";
        if (byId ? reference === "" : typeof reference?.url !== "string") {
          throw new Error("getTab takes a tab id or { url }.");
        }
        if (!byId && options?.browser == null) {
          throw new Error("getTab({ url }) needs the browser to look in: getTab({ url }, { browser }).");
        }
        return await use(options?.browser, async (browser) => {
          const managed = await browser.tabs.list();
          const url = byId ? undefined : normalizeUrl(reference.url);
          const matches = (tab: TabSummary) => (byId ? tab.id === reference : sameUrl(tab.url, url));
          let found = managed.filter(matches);
          if (found.length === 0) {
            found = ((await browser.user.openTabs?.()) ?? []).filter(matches);
          }
          if (found.length === 0) {
            await output.introduce(browser);
            throw new Error(`No such tab in browser ${browser.browserId}. List them with cua.listTabs({ browser: "${browser.browserId}" }).`);
          }
          if (found.length > 1) {
            throw new Error(`Several tabs match; use one of their ids: ${JSON.stringify(found)}`);
          }
          const [match] = found as [TabSummary];
          if (managed.some((tab) => tab.id === match.id)) {
            return await open(await browser.tabs.get(match.id), browser);
          }
          if (browser.user.claimTab == null) {
            throw new Error(`Tab ${match.id} cannot be taken over in browser ${browser.browserId}.`);
          }
          return await open(await browser.user.claimTab(match), browser);
        });
      },

      async listBrowsers(options?: ObservationOptions): Promise<BrowserInfo[]> {
        const list = await listInfos();
        await output.introduce();
        output.show(list, options);
        return list;
      },

      async listTabs(options?: BrowserOptions & ObservationOptions): Promise<TabInfo[]> {
        const ids = options?.browser != null ? [options.browser] : (await listInfos()).map(({ id }) => id);
        const lists = await Promise.all(ids.map((id) => use(id, tabsOf)));
        await output.introduce();
        const tabs = lists.flat();
        output.show(tabs, options);
        return tabs;
      },
    },
  };
}

function sameUrl(a: string | undefined, b: string | undefined): boolean {
  if (a == null || b == null) return false;
  if (a === b) return true;
  return URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href;
}

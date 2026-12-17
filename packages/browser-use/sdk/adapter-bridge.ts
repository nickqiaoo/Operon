/**
 * The privileged page channel for bundled site adapters.
 *
 * `tab.playwright.evaluate` is read-only on purpose: model code must not click,
 * POST or patch `fetch` from inside a page script, it has to go through locators
 * and the approval gates. Site adapters are different. They are verified by
 * the app, run in the kernel realm, and drive sites whose own UI and signed
 * requests only work from inside the page (Xiaohongshu publish, follow, the
 * 点点 conversation store, response interception).
 *
 * So they get this bridge, and model code does not. It is installed on the
 * kernel realm's `globalThis` under a registered symbol, the same realm that
 * holds the full `nodeRepl` with `nativePipe`. Model code runs in a vm sandbox
 * with its own `globalThis` and never sees it. Do not re-export it from
 * `runtime.ts`: an export is exactly the way around the gate this avoids.
 */

import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import { confirmSiteWrite, ensureFileTransferAllowed, ensureNavigationAllowed } from "./security.ts";
import { resolveSessionId } from "./session.ts";
import { cdp, evaluateOrThrow, onTabCdpEvent, onTabDownloadChange, sessionRequest } from "./internals.ts";
import { recordTabMutation } from "./response-meta.ts";

export const SITE_ADAPTER_BRIDGE_KEY = Symbol.for("operon.browser-use.site-adapter-bridge");

export interface SiteAdapterBridge {
  frameText(tab: object, frameId: string): Promise<string>;
  trackDownload(
    tab: object,
    job: string,
  ): Promise<{ wait(timeoutMs: number): Promise<string>; stop(): void }>;
  mark(tab: object, status: "handoff" | "deliverable"): Promise<void>;
  confirmWrite(command: string, details: Record<string, unknown>): Promise<void>;
  upload(tab: object, origin: string, paths: string[], selector: string): Promise<void>;
  insertText(tab: object, text: string): Promise<void>;
  bind(browser: object): {
    owner: string;
    backend: string;
    type: string;
    show(): Promise<void>;
    open(): Promise<object>;
  };
  input(tab: object, method: string, params: Record<string, unknown>): Promise<unknown>;
  transfer(origin: string, direction: "upload" | "download"): Promise<void>;
  capture(tab: object, pattern: string): Promise<{ read(retain: boolean): unknown[]; stop(): void }>;
  /**
   * `Runtime.evaluate` in the page's main world, without the read-only guard.
   * Awaits a returned promise; `timeoutMs` (default 3 minutes) bounds it so a
   * script waiting on a page that never settles cannot hang the turn.
   */
  evaluate<T = unknown>(
    tab: object,
    expression: string,
    options?: { timeoutMs?: number },
  ): Promise<T | undefined>;
  /** Run `source` in every new document of this tab, before page scripts. Returns an id for removal. */
  addInitScript(tab: object, source: string): Promise<string>;
  removeInitScript(tab: object, id: string): Promise<void>;
  /** Cookies the browser would send to `urls`, httpOnly ones included. */
  getCookies(tab: object, urls: string[]): Promise<BridgeCookie[]>;
}

export interface BridgeCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  httpOnly?: boolean;
  secure?: boolean;
  expires?: number;
}

const DEFAULT_EVALUATE_TIMEOUT_MS = 180_000;

const browsers = new WeakMap<
  object,
  { owner?: string; backend: string; type: string; show(): Promise<void>; open(): Promise<object> }
>();
export function registerAdapterBrowser(
  browser: object,
  backend: string,
  type: string,
  open: () => Promise<object>,
  show: () => Promise<void>,
) {
  browsers.set(browser, { owner: resolveSessionId(), backend, type, open, show });
}

const bridge: SiteAdapterBridge = Object.freeze({
  bind(browser: object) {
    const handle = browsers.get(browser);
    const owner = resolveSessionId();
    if (!handle || !owner || handle.owner !== owner)
      throw new Error("Browser belongs to a different session");
    return { ...handle, owner };
  },
  transfer: ensureFileTransferAllowed,
  async mark(tab: object, status: "handoff" | "deliverable") {
    await sessionRequest(tab, "markTab", { status });
  },
  async input(tab: object, method: string, params: Record<string, unknown>) {
    if (
      ![
        "Input.dispatchKeyEvent",
        "Input.dispatchMouseEvent",
        "Input.insertText",
        "Page.handleJavaScriptDialog",
        "Page.captureScreenshot",
        "Page.getFrameTree",
        "Accessibility.getFullAXTree",
      ].includes(method)
    ) {
      throw new Error("Unsupported adapter input method");
    }
    return cdp(tab, method, params);
  },
  async frameText(tab: object, frameId: string) {
    type FrameTree = { frame: { id: string; url: string }; childFrames?: FrameTree[] };
    const { frameTree } = await cdp<{ frameTree: FrameTree }>(tab, "Page.getFrameTree");
    const find = (node: FrameTree): string | undefined =>
      node.frame.id === frameId ? node.frame.url : node.childFrames?.map(find).find(Boolean);
    const url = find(frameTree);
    if (!url || !/^https:\/\//.test(url)) throw new Error("Frame unavailable");
    await ensureNavigationAllowed(url);
    const { executionContextId } = await cdp<{ executionContextId: number }>(
      tab,
      "Page.createIsolatedWorld",
      { frameId, worldName: "operon-frame-text" },
    );
    const { result } = await cdp<{ result: { value?: string } }>(tab, "Runtime.evaluate", {
      contextId: executionContextId,
      returnByValue: true,
      expression: 'document.body?.innerText || document.body?.textContent || ""',
    });
    return result.value ?? "";
  },
  async trackDownload(tab: object, job: string) {
    const owner = resolveSessionId();
    const url = await evaluateOrThrow<string>(tab, "location.href");
    if (
      !owner ||
      !url ||
      !/^[0-9a-f-]{36}$/i.test(job) ||
      new URL(url).origin !== "https://www.midjourney.com" ||
      new URL(url).pathname !== "/jobs/" + job
    )
      throw new Error("Unexpected download destination");
    let stop = () => {};
    const completion = new Promise<string>((resolve, reject) => {
      const off = onTabDownloadChange(tab, (change) => {
        if (change.session_id !== owner || !change.url.includes(job)) return;
        if (change.status === "complete") resolve(change.filename);
        if (["canceled", "failed"].includes(change.status)) reject(new Error("Download " + change.status));
      });
      stop = () => {
        off();
        reject(new Error("Download stopped"));
      };
    });
    // A download can complete or fail before the click returns.
    void completion.catch(() => {});
    try {
      await sessionRequest(tab, "allowDownload", { url, fromPage: true });
    } catch (error) {
      stop();
      throw error;
    }
    return {
      stop,
      async wait(timeoutMs: number) {
        const timer = setTimeout(stop, timeoutMs);
        try {
          return await completion;
        } finally {
          clearTimeout(timer);
          stop();
        }
      },
    };
  },
  async capture(tab: object, pattern: string) {
    const patterns = pattern.split("|").filter(Boolean);
    // Capture only the selected request on this tab. Never export headers or cookies.
    const entries = new Map<string, Record<string, unknown>>();
    const off = onTabCdpEvent(tab, ({ method, params }) => {
      const event = params as {
        requestId?: string;
        request?: { url: string; method: string; postData?: string };
        response?: { status: number };
      };
      const id = event?.requestId;
      if (!id) return;
      const req = event.request;
      if (
        method === "Network.requestWillBeSent" &&
        req &&
        patterns.some((part) => req.url.includes(part)) &&
        entries.size < 32
      ) {
        entries.set(id, {
          url: req.url,
          method: req.method,
          timestamp: Date.now(),
          requestBodyPreview: req.postData?.slice(0, 65536),
          requestBodyTruncated: (req.postData?.length ?? 0) > 65536,
        });
      }
      const row = entries.get(id);
      if (!row) return;
      if (method === "Network.responseReceived") row.responseStatus = event.response?.status;
      if (method === "Network.loadingFailed") entries.delete(id);
      if (method === "Network.loadingFinished") {
        void cdp<{ body: string; base64Encoded: boolean }>(tab, "Network.getResponseBody", { requestId: id })
          .then((result) => {
            const body = result.base64Encoded ? Buffer.from(result.body, "base64").toString() : result.body;
            row.responsePreview = body.slice(0, 262144);
            row.responseBodyTruncated = body.length > 262144;
          })
          .catch(() => entries.delete(id));
      }
    });
    try {
      await cdp(tab, "Network.enable");
    } catch (error) {
      off();
      throw error;
    }
    return {
      read(retain: boolean) {
        const rows = [];
        for (const [id, row] of entries) {
          if (retain && row.responsePreview == null) continue;
          rows.push(row);
          entries.delete(id);
        }
        return rows;
      },
      stop() {
        off();
        entries.clear();
      },
    };
  },
  confirmWrite: confirmSiteWrite,
  async upload(tab: object, origin: string, paths: string[], selector: string) {
    for (const path of paths) {
      if (!isAbsolute(path) || !(await stat(path)).isFile())
        throw new Error("Expected an absolute file path");
    }
    await ensureFileTransferAllowed(origin, "upload");
    const { root } = await cdp<{ root: { nodeId: number } }>(tab, "DOM.getDocument");
    const { nodeIds } = await cdp<{ nodeIds: number[] }>(tab, "DOM.querySelectorAll", {
      nodeId: root.nodeId,
      selector,
    });
    const nodeId = nodeIds[0];
    if (nodeIds.length !== 1 || !nodeId || (await evaluateOrThrow(tab, "location.origin")) !== origin) {
      throw new Error("File input unavailable or upload destination changed");
    }
    await cdp(tab, "DOM.setFileInputFiles", { nodeId, files: paths });
  },
  async insertText(tab: object, text: string) {
    await cdp(tab, "Input.insertText", { text });
  },
  async evaluate<T = unknown>(
    tab: object,
    expression: string,
    options: { timeoutMs?: number } = {},
  ): Promise<T | undefined> {
    if (typeof expression !== "string" || expression.length === 0) {
      throw new Error("site adapter evaluate requires an expression");
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_EVALUATE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`site adapter page script timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    let value: T | undefined;
    try {
      value = await Promise.race([evaluateOrThrow<T>(tab, expression), timeout]);
    } finally {
      clearTimeout(timer);
    }
    // A script that can click and submit counts as a page mutation for the
    // turn's tab bookkeeping, the same as a locator action.
    recordTabMutation(tab);
    return value;
  },
  async addInitScript(tab: object, source: string): Promise<string> {
    if (typeof source !== "string" || source.length === 0) {
      throw new Error("site adapter addInitScript requires source");
    }
    await cdp(tab, "Page.enable");
    const result = await cdp<{ identifier?: string }>(tab, "Page.addScriptToEvaluateOnNewDocument", {
      source,
    });
    if (typeof result?.identifier !== "string") {
      throw new Error("Page.addScriptToEvaluateOnNewDocument returned no identifier");
    }
    return result.identifier;
  },
  async removeInitScript(tab: object, id: string): Promise<void> {
    await cdp(tab, "Page.removeScriptToEvaluateOnNewDocument", { identifier: id });
  },
  async getCookies(tab: object, urls: string[]): Promise<BridgeCookie[]> {
    if (!Array.isArray(urls) || urls.length === 0) {
      throw new Error("site adapter getCookies requires at least one url");
    }
    for (const url of urls) await ensureNavigationAllowed(url);
    const result = await cdp<{ cookies?: BridgeCookie[] }>(tab, "Network.getCookies", { urls });
    return Array.isArray(result?.cookies) ? result.cookies : [];
  },
});

/** Idempotent: the kernel imports the client once per process, but be safe. */
export function installSiteAdapterBridge(): void {
  const realm = globalThis as unknown as Record<symbol, unknown>;
  if (realm[SITE_ADAPTER_BRIDGE_KEY] != null) return;
  Object.defineProperty(realm, SITE_ADAPTER_BRIDGE_KEY, {
    value: bridge,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

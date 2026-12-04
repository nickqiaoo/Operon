import { createCua, type Cua } from "./cua/index.ts";
import type { BrowserType, SdkBrowsers } from "./cua/browsers.ts";

/** The global the model calls (`cua.getApp(...)`). The documentation must match. */
export const CUA_GLOBAL = "cua";

export interface SetupCuaRuntimeOptions {
  /** The conversation's `globalThis`. */
  globals: Record<string, unknown>;
  /** Whether Mac apps can be controlled in this session. */
  computer: boolean;
  /** Which kinds of browser this session may use. */
  browserTypes: readonly BrowserType[];
}

/**
 * Install `cua` into one conversation's JavaScript realm. Run by the banner,
 * after the browser runtime, whose `agent` it builds on when there is one.
 *
 * A new object per conversation: it remembers which documentation that
 * conversation has been shown.
 */
export function setupCuaRuntime({ globals, computer, browserTypes }: SetupCuaRuntimeOptions): Cua {
  const browsers = (globals.agent as { browsers?: SdkBrowsers } | undefined)?.browsers;
  const cua = createCua({ computer, browserTypes, ...(browsers != null ? { browsers } : {}) });
  globals[CUA_GLOBAL] = cua;
  return cua;
}

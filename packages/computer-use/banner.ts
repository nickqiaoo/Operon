import type { NodeReplSurface } from "./adapters/tool.ts";

/**
 * The banner: runtime setup that runs once per context, before the model's first
 * line of code.
 *
 * ## Why this exists
 *
 * Every skill used to open with a bootstrap guard the model had to copy by hand.
 * That cost a turn per session at best. At worst the model never read the skill
 * (skills are loaded lazily), called the API straight away, got a ReferenceError
 * and started guessing. Codex solves this with a string its launcher splices in
 * front of the first cell. We do the same, minus the environment-variable round
 * trip: our MCP server is built per session in process, so the banner is just an
 * option (see NodeReplSession).
 *
 * ## Failure handling
 *
 * Each half is guarded separately and records its failure rather than throwing.
 * A missing browser client must not take app control down with it, and a silent
 * failure would put us back in ReferenceError-and-guess territory, so anything
 * that went wrong is written into the first tool result where the model will
 * read it.
 *
 * Browsers first: `cua` is built on the `agent` they install.
 *
 * The env var names below are injected by `buildEntry` in
 * server/src/routes/node-repl-mcp.ts. They are spelled out rather than imported
 * because this package does not depend on @operon/browser-use.
 */

const BROWSER_CHUNK = `
try {
  if (globalThis.agent?.browsers == null) {
    const clientPath = nodeRepl.env?.OPERON_BROWSER_CLIENT_PATH;
    if (typeof clientPath !== "string" || clientPath.length === 0) {
      throw new Error("OPERON_BROWSER_CLIENT_PATH is not set");
    }
    const { setupBrowserRuntime } = await import(clientPath);
    await setupBrowserRuntime({ globals: globalThis });
  }
} catch (e) {
  setupErrors.push("Browsers (cua.getTab, agent.browsers): " + (e?.message ?? String(e)));
}`;

const cuaChunk = (computer: boolean, browserTypes: readonly string[]) => `
try {
  const clientPath = nodeRepl.env?.OPERON_COMPUTER_USE_CLIENT_PATH;
  if (typeof clientPath !== "string" || clientPath.length === 0) {
    throw new Error("OPERON_COMPUTER_USE_CLIENT_PATH is not set");
  }
  const { setupCuaRuntime } = await import(clientPath);
  setupCuaRuntime({ globals: globalThis, computer: ${computer}, browserTypes: ${JSON.stringify(browserTypes)} });
} catch (e) {
  setupErrors.push("cua: " + (e?.message ?? String(e)));
}`;

/**
 * Build the banner for the enabled surfaces, or `undefined` when there is
 * nothing to install.
 *
 * `browser` and `chrome` share one runtime — they are the same `agent.browsers`
 * with different backends — so the browser chunk is emitted once for either.
 */
export function buildNodeReplBanner(surfaces: readonly NodeReplSurface[]): string | undefined {
  const enabled = new Set(surfaces);
  if (enabled.size === 0) return undefined;
  const chunks: string[] = [];
  if (enabled.has("browser") || enabled.has("chrome")) chunks.push(BROWSER_CHUNK);
  // The wire's names: Chrome is reached through its extension.
  const browserTypes = [
    ...(enabled.has("browser") ? ["iab", "mcpapps"] : []),
    ...(enabled.has("chrome") ? ["extension"] : []),
  ];
  chunks.push(cuaChunk(enabled.has("computer"), browserTypes));
  // In a function of its own, so that none of its names become the model's.
  return [
    "await (async () => {",
    "const setupErrors = [];",
    ...chunks,
    `
if (setupErrors.length > 0) {
  nodeRepl.write(
    "operon_cua_repl runtime setup incomplete:\\n- " + setupErrors.join("\\n- ") + "\\n",
  );
}
})();`,
  ].join("\n");
}

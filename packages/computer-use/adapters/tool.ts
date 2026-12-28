import { z } from "zod";
import type { NodeReplSession, NodeReplRunResult } from "../NodeReplSession.ts";

// Optional zod tool adapter: wraps a persistent session as the
// `mcp__operon_cua_repl__js` tool.
// The core (NodeReplSession, Host, kernel) does not depend on zod; only this
// adapter does. Another framework can be supported by writing its own adapter
// the same way, without touching the core.

export const nodeReplInputSchema = z.object({
  code: z
    .string()
    .describe("JavaScript to run in the persistent operon_cua_repl session (top-level await ok)"),
});

/**
 * A capability the kernel was configured with. One operon_cua_repl backs all three,
 * but which globals exist depends on the Settings toggles that were on when
 * the session was built (see `buildEntry` in server/src/routes/node-repl-mcp.ts).
 */
export type NodeReplSurface = "computer" | "browser" | "chrome";

export const ALL_NODE_REPL_SURFACES: readonly NodeReplSurface[] = [
  "computer",
  "browser",
  "chrome",
];

const baseDescription = (mac: boolean) =>
  `Control native apps and browsers on the user's ${mac ? "Mac" : "computer"} by reading and operating their UI, in Operon's ` +
  "persistent `operon_cua_repl` JavaScript session (`mcp__operon_cua_repl__js`). Prefer a purpose-built skill, " +
  "connector, API or CLI when one can do the task. Top-level `await` works, and variables declared at " +
  "the top level keep their values between calls. Use `mcp__operon_cua_repl__js_reset` to start over.";

const PLAIN_DESCRIPTION =
  "Run JavaScript in Operon's persistent `operon_cua_repl` session (`mcp__operon_cua_repl__js`). Top-level " +
  "`await` works, and variables declared at the top level keep their values between calls. Use " +
  "`mcp__operon_cua_repl__js_reset` to start over.";

/**
 * Shown ahead of the entry points. The documentation comes with the first result
 * rather than in this description, so that a conversation that never touches an
 * app or a page does not carry it.
 */
const FIRST_CALL_DESCRIPTION =
  "The `cua` API is already initialized; do not import or set up a client yourself. The first `cua` " +
  "call of a session shows the documentation in its result, along with the state of the app or tab it " +
  "returned. Make that first call exactly one of those below, with no other calls, waits or snapshots, " +
  "and read the result before continuing. Use only APIs described here or in that documentation.\n\n" +
  "For an inventory of running apps, browsers and tabs: `await cua.getState();`. Skip it when you already " +
  "know what to use.";

const OUTPUT_DESCRIPTION =
  "`cua` calls that return state show it in the result by themselves; do not write their results again. " +
  "To show anything else, use `nodeRepl.write(value)` for text (wrap objects in `JSON.stringify(...)`) " +
  "and `await nodeRepl.emitImage(image)` for images.\n\n" +
  "If your context begins with a summary of earlier work that used `cua`, call " +
  "`await cua.rewriteDocumentation()` before continuing it.";

/**
 * Per-surface paragraph, or the line that says the surface is off.
 *
 * Saying "disabled" out loud matters more than saying nothing. operon_cua_repl is
 * mounted when *any* of the three toggles is on, so a Browser-only session used
 * to advertise app control that did not exist in it, and the model would burn a
 * turn discovering that.
 */
const surfaceDescriptions = (mac: boolean): Record<NodeReplSurface, string> => ({
  computer:
    `To use a ${mac ? "Mac app, get it by name, bundle id or path" : "desktop app, get it by name, id or path"}:\n\n` +
    "```js\nlet app = await cua.getApp(\"Example App\");\n```",
  browser:
    "To open a URL in Operon's in-app browser (id `\"iab\"`; for localhost and pages that need no login). " +
    "For pages the user asks to see, use `visible: true` and link the page in your reply as `[Open in Operon](#operon-browser:https://example.com/)` with the actual URL. Otherwise keep it in the background:\n\n" +
    "```js\nlet tab = await cua.createBrowserTab(\"iab\", url, { visible: false });\n```",
  chrome:
    "To open a URL in the user's own Chrome (id `\"extension\"`; their real logins, tabs and history). " +
    "Pass a short `sessionName` that starts with an emoji when starting a task:\n\n" +
    "```js\nlet tab = await cua.createBrowserTab(\"extension\", url, { sessionName: \"🔎 Task\" });\n```",
});

const BROWSER_COMMON =
  "For a tab that is already open, by id or exact URL: `await cua.getTab(tabId, { browser })` or " +
  "`await cua.getTab({ url }, { browser })`. To pick a browser for a URL when the user named none: " +
  "`await cua.getBrowser({ url })`. `agent.browsers` gives the same browsers directly.";

const SURFACE_DISABLED: Record<NodeReplSurface, string> = {
  computer: "Control of desktop apps is disabled in this session; `cua.getApp` does not exist.",
  browser: "The in-app browser is disabled in this session.",
  chrome: "Chrome control is disabled in this session.",
};

/**
 * Assemble the `js` tool description for the surfaces this session actually has.
 *
 * The runtime for every enabled surface is installed before the model's first
 * line of code runs (see `banner` in NodeReplSession), so the description
 * promises globals that are genuinely there — no bootstrap snippet to copy.
 */
export function buildNodeReplToolDescription(
  surfaces: readonly NodeReplSurface[] = ALL_NODE_REPL_SURFACES,
  platform: NodeJS.Platform = process.platform,
): string {
  const mac = platform === "darwin";
  const enabled = new Set(surfaces);
  if (enabled.size === 0) {
    // Nothing to drive. Say so once rather than listing three absences: this
    // session is a plain JavaScript sandbox.
    return [
      PLAIN_DESCRIPTION,
      "No app or browser surface is enabled in this session, so `cua` and `agent` do not exist.",
      "Use `nodeRepl.write(value)` for text output and `await nodeRepl.emitImage(image)` for images.",
    ].join("\n\n");
  }
  const descriptions = surfaceDescriptions(mac);
  const lines = ALL_NODE_REPL_SURFACES.map((surface) =>
    enabled.has(surface) ? descriptions[surface] : SURFACE_DISABLED[surface],
  );
  if (enabled.has("browser") || enabled.has("chrome")) {
    const backend = enabled.has("browser") ? "iab" : "extension";
    lines.push(BROWSER_COMMON,
      "Site Adapters: if nodeRepl.env.OPERON_SITE_ADAPTERS_PATH is set, use " +
      "`const sa = await import(nodeRepl.env.OPERON_SITE_ADAPTERS_PATH)` and check `sa.search(query)` and `sa.help(id)`. " +
      `For browser commands pass \`browser: await agent.browsers.get("${backend}")\` by default. ` +
      "Reuse the user's selected browser and account. Writes preview by default. " +
      "Only execute: true requests one-time user confirmation. Stop on denial or uncertain results.");
  }
  return [baseDescription(mac), FIRST_CALL_DESCRIPTION, ...lines, OUTPUT_DESCRIPTION].join("\n\n");
}

export const JS_RESET_TOOL_DESCRIPTION =
  "Reset the persistent operon_cua_repl session. Every global and variable is discarded and the next " +
  "`js` call starts a fresh runtime for the enabled surfaces. This does NOT close browser tabs " +
  "or native apps, or erase their state. Use it when the session is wedged, not to tidy up.";

/** Description for a session with every surface on; the MCP adapter builds a
 *  per-session one from the toggles instead. */
export const NODE_REPL_TOOL_DESCRIPTION = buildNodeReplToolDescription();

/**
 * Default ceiling on the text of one tool result, in tokens. A full
 * accessibility tree runs to tens of thousands on its own, and nothing else
 * between the kernel and the model's context caps it.
 *
 * Matches the `output_token_limit` Codex sets on its own `js` tool.
 */
export const DEFAULT_OUTPUT_TOKEN_LIMIT = 25_000;

/** Rough tokens-to-characters factor. Deliberately generous: the point is to
 *  stop a runaway result, not to bill for it. */
const CHARS_PER_TOKEN = 4;

/**
 * Trim an oversized result, keeping both ends.
 *
 * The head carries the structure the model is reading (a tree, a listing) and
 * the tail carries the last `write` and the completion value, which is usually
 * the answer. Dropping either end alone loses one of them.
 */
export function clampNodeReplOutput(text: string, tokenLimit: number): string {
  const limit = Math.max(1, tokenLimit) * CHARS_PER_TOKEN;
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  const tail = limit - head;
  const dropped = text.length - limit;
  return (
    text.slice(0, head) +
    `\n\n[operon_cua_repl truncated ${dropped} characters of output. Narrow what you emit — ` +
    `select the subtree or fields you need instead of writing everything.]\n\n` +
    text.slice(text.length - tail)
  );
}

export interface NodeReplTool {
  name: string;
  description: string;
  inputSchema: typeof nodeReplInputSchema;
  execute(args: { code: string }): Promise<NodeReplRunResult>;
}

export function createNodeReplTool(session: NodeReplSession): NodeReplTool {
  return {
    name: "operon_cua_repl_js", // surfaces to the model as mcp__operon_cua_repl__js
    description: NODE_REPL_TOOL_DESCRIPTION,
    inputSchema: nodeReplInputSchema,
    execute: (args) => session.run(args.code),
  };
}

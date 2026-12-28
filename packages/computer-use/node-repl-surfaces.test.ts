import { describe, expect, it } from "vitest";
import { NodeReplSession } from "./NodeReplSession.ts";
import { buildNodeReplBanner } from "./banner.ts";
import { buildNodeReplToolDescription, clampNodeReplOutput } from "./adapters/tool.ts";

/**
 * operon_cua_repl is mounted when *any* of Computer Use, Browser Use or Chrome is on,
 * but a session only has what its toggles gave it. Two things have to follow from
 * the same surface list or the model is lied to:
 *
 *   - the `js` description;
 *   - the banner, which installs the runtimes the description promises.
 */

const SOCK = "/tmp/opcu-surfaces-unused.sock";

describe("the js description follows the enabled surfaces", () => {
  it("uses the enabled browser for site adapters and explains write confirmation", () => {
    for (const description of [
      buildNodeReplToolDescription(["browser"]),
      buildNodeReplToolDescription(["browser", "chrome"]),
    ]) {
      expect(description).toContain('agent.browsers.get("iab")');
      expect(description).toContain("OPERON_SITE_ADAPTERS_PATH");
      expect(description).toContain("one-time user confirmation");
    }
    expect(buildNodeReplToolDescription(["chrome"])).toContain('agent.browsers.get("extension")');
    expect(buildNodeReplToolDescription(["computer"])).not.toContain("OPERON_SITE_ADAPTERS_PATH");
  });

  it("a browser-only session is not told how to get an app", () => {
    const description = buildNodeReplToolDescription(["browser"]);
    expect(description).toContain('createBrowserTab("iab"');
    expect(description).toContain("Control of desktop apps is disabled");
    expect(description).not.toContain("let app = await cua.getApp");
  });

  it("a computer-only session is not told about the browser", () => {
    const description = buildNodeReplToolDescription(["computer"]);
    expect(description).toContain("let app = await cua.getApp");
    expect(description).toContain("in-app browser is disabled");
    expect(description).toContain("Chrome control is disabled");
    expect(description).not.toContain("cua.getTab");
  });

  it("every session is told the API is already there, so it writes no bootstrap", () => {
    expect(buildNodeReplToolDescription(["computer", "browser"])).toContain(
      "do not import or set up a client yourself",
    );
  });

  it("does not call a PC a Mac", () => {
    expect(buildNodeReplToolDescription(["computer"], "darwin")).toMatch(/user's Mac .*use a Mac app/su);
    for (const platform of ["win32", "linux"] as const) {
      const description = buildNodeReplToolDescription(["computer"], platform);
      expect(description).toMatch(/user's computer .*use a desktop app/su);
      expect(description).not.toMatch(/\bMac\b|bundle id/u);
    }
  });

  it("a session with nothing to drive is described as plain JavaScript", () => {
    const description = buildNodeReplToolDescription([]);
    expect(description).toContain("`cua` and `agent` do not exist");
    expect(description).not.toContain("cua.getApp");
  });
});

describe("the banner follows the enabled surfaces", () => {
  it("installs cua alone for a computer-only session", () => {
    const banner = buildNodeReplBanner(["computer"]);
    expect(banner).toContain("computer: true");
    expect(banner).not.toContain("setupBrowserRuntime");
  });

  it("installs the browser runtime for chrome too: same agent.browsers, different backend", () => {
    const banner = buildNodeReplBanner(["chrome"]);
    expect(banner).toContain("setupBrowserRuntime");
    expect(banner).toContain("computer: false");
  });

  it("installs the browsers once, and before the cua built on them", () => {
    const banner = buildNodeReplBanner(["browser", "chrome", "computer"]) ?? "";
    expect(banner.match(/setupBrowserRuntime\(/g)?.length).toBe(1);
    expect(banner.indexOf("setupBrowserRuntime(")).toBeLessThan(banner.indexOf("setupCuaRuntime("));
  });

  it("gives cua only the browsers that are switched on", () => {
    expect(buildNodeReplBanner(["computer"])).toContain("browserTypes: []");
    expect(buildNodeReplBanner(["browser"])).toContain('browserTypes: ["iab","mcpapps"]');
    expect(buildNodeReplBanner(["chrome", "browser"])).toContain('browserTypes: ["iab","mcpapps","extension"]');
  });

  it("is undefined with no surfaces, so no setup call is made at all", () => {
    expect(buildNodeReplBanner([])).toBeUndefined();
  });

  it("leaves none of its own variables behind for the model", async () => {
    const session = new NodeReplSession({ socketPath: SOCK, banner: buildNodeReplBanner(["computer"]) });
    try {
      const { result, output } = await session.run(`return typeof setupErrors;`);
      expect(result).toBe("undefined");
      // No client path in this session: the failure is reported, not thrown.
      expect(output).toContain("cua: OPERON_COMPUTER_USE_CLIENT_PATH is not set");
    } finally {
      await session.dispose();
    }
  });
});

describe("output clamping", () => {
  it("leaves a normal result untouched", () => {
    expect(clampNodeReplOutput("hello", 25_000)).toBe("hello");
  });

  it("keeps both ends of an oversized result", () => {
    // The head carries the structure being read; the tail carries the last
    // write and the completion value, which is usually the answer.
    const text = "HEAD" + "x".repeat(5_000) + "TAIL";
    const clamped = clampNodeReplOutput(text, 100); // 400 chars
    expect(clamped.startsWith("HEAD")).toBe(true);
    expect(clamped.endsWith("TAIL")).toBe(true);
    expect(clamped).toContain("operon_cua_repl truncated");
    expect(clamped.length).toBeLessThan(text.length);
  });
});

describe("the banner runs once per kernel, before the model's first line", () => {
  it("is already in place for the first call, and is not replayed on the second", async () => {
    const session = new NodeReplSession({
      socketPath: SOCK,
      banner: `globalThis.__setupRuns = (globalThis.__setupRuns ?? 0) + 1;`,
    });
    try {
      const first = await session.run(`return globalThis.__setupRuns;`);
      expect(first.result).toBe(1);
      const second = await session.run(`return globalThis.__setupRuns;`);
      expect(second.result).toBe(1);
    } finally {
      await session.dispose();
    }
  });

  it("surfaces what the banner wrote in the first result only", async () => {
    const session = new NodeReplSession({
      socketPath: SOCK,
      banner: `nodeRepl.write("setup diagnostic\\n");`,
    });
    try {
      const first = await session.run(`nodeRepl.write("model output");`);
      expect(first.output).toBe("setup diagnostic\nmodel output");
      const second = await session.run(`nodeRepl.write("model output");`);
      expect(second.output).toBe("model output");
    } finally {
      await session.dispose();
    }
  });

  it("replays after reset, because reset drops the kernel the globals lived in", async () => {
    const session = new NodeReplSession({
      socketPath: SOCK,
      banner: `globalThis.__setupRuns = (globalThis.__setupRuns ?? 0) + 1;`,
    });
    try {
      await session.run(`globalThis.__modelState = "dirty";`);
      await session.reset();
      const after = await session.run(
        `return [globalThis.__setupRuns, globalThis.__modelState ?? "gone"].join(",");`,
      );
      // The banner ran again against a fresh kernel; the model's own state did not survive.
      expect(after.result).toBe("1,gone");
    } finally {
      await session.dispose();
    }
  });

  it("reports a failing banner without refusing to run the model's code", async () => {
    // A broken host path must not turn into a dead session: the call may not
    // need the surface that failed to install.
    const session = new NodeReplSession({
      socketPath: SOCK,
      banner: `throw new Error("client path missing");`,
    });
    try {
      const { result, output } = await session.run(`return 1 + 1;`);
      expect(result).toBe(2);
      expect(output).toContain("runtime setup failed");
      expect(output).toContain("client path missing");
    } finally {
      await session.dispose();
    }
  });
});

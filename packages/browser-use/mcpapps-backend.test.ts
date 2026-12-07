import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IabBackend, type BrowserUseTab, type CdpDriver } from "./IabBackend.ts";
import { BUILD_FLAVOR_ENV } from "./wire.ts";
import { Browsers, closeBrowser } from "./sdk/index.ts";

function fakeDriver(
  tabs: BrowserUseTab[],
  evaluate?: (tabId: number, expression: string) => unknown,
) {
  const attached = new Set<number>();
  const commands: Array<{ tabId: number; method: string; params: unknown }> = [];
  const driver: CdpDriver = {
    async attach(tabId) {
      attached.add(tabId);
    },
    async detach(tabId) {
      attached.delete(tabId);
    },
    async sendCommand(tabId, method, params) {
      commands.push({ tabId, method, params });
      if (method === "Runtime.evaluate") {
        const expr = (params as { expression?: string } | undefined)?.expression ?? "";
        if (evaluate) return evaluate(tabId, expr);
        return { result: { type: "string", value: "from-mcp-app" } };
      }
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "root-frame", url: "operon-mcp-app-content://canvas/1" } } };
      }
      return {};
    },
    async listTabs() {
      return tabs;
    },
    async createTab() {
      throw new Error("should not create tab");
    },
    async closeTab() {
      throw new Error("should not close tab");
    },
  };
  return { driver, attached, commands };
}

describe("mcpapps CDP backend", () => {
  const tempDirs: string[] = [];
  const backends: IabBackend[] = [];
  const prevNodeRepl = (globalThis as { nodeRepl?: unknown }).nodeRepl;

  afterEach(async () => {
    (globalThis as { nodeRepl?: unknown }).nodeRepl = prevNodeRepl;
    for (const b of backends.splice(0)) await b.close();
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("exposes conversation-scoped MCP App tabs via browsers.get('mcpapps') without claiming default browser", async () => {
    const socketDir = await fs.mkdtemp(path.join(os.tmpdir(), "operon-mcpapps-test-"));
    tempDirs.push(socketDir);

    const tabs: BrowserUseTab[] = [
      { id: 101, title: "Canvas Workflow", url: "operon-mcp-app-content://canvas/1", active: true, owner: "chat-1" },
      { id: 202, title: "Other Chat App", url: "operon-mcp-app-content://drawio/2", active: true, owner: "chat-2" },
    ];
    const { driver, commands } = fakeDriver(tabs);

    const backend = new IabBackend({
      type: "mcpapps",
      driver,
      buildFlavor: "test-flavor",
      socketDir,
    });
    backends.push(backend);
    await backend.listen();

    (globalThis as { nodeRepl?: unknown }).nodeRepl = {
      env: { [BUILD_FLAVOR_ENV]: "test-flavor" },
      requestMeta: {
        // Codex sends its own thread UUID as session_id while node-repl-mcp augments operon_session_id with chatId.
        "x-codex-turn-metadata": {
          session_id: "01a24e2b-codex-thread-uuid",
          operon_session_id: "chat-1",
          turn_id: "turn-1",
        },
      },
      nativePipe: {
        createConnection: (socketPath: string) =>
          new Promise<net.Socket>((resolve, reject) => {
            const socket = net.createConnection(socketPath);
            socket.once("connect", () => resolve(socket));
            socket.once("error", reject);
          }),
      },
    };

    const browsers = new Browsers(socketDir);
    const listed = await browsers.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.type).toBe("mcpapps");

    // Default web browser lookup must not select mcpapps.
    await expect(browsers.getDefault()).rejects.toThrow("No browser is available");

    const mcpapps = await browsers.get("mcpapps");
    try {
      const appTabs = await mcpapps.tabs.list();
      expect(appTabs).toEqual([
        { id: "101", title: "Canvas Workflow", url: "operon-mcp-app-content://canvas/1" },
      ]);

      // Other conversation's app tab is isolated.
      await expect(mcpapps.tabs.get("202")).rejects.toThrow(/No tab with id 202/);

      const tab = await mcpapps.tabs.get("101");
      const doc = await mcpapps.documentation();
      expect(doc).toContain("MCP Apps");
      expect(doc).not.toContain("tabs.new(");

      // Mutating lifecycle / navigation APIs are hidden on mcpapps surface.
      expect("new" in mcpapps.tabs).toBe(false);
      expect("goto" in tab).toBe(false);
      expect("back" in tab).toBe(false);
      expect("forward" in tab).toBe(false);
      expect("reload" in tab).toBe(false);
      expect("close" in tab).toBe(false);

      // Playwright evaluate routes CDP Runtime.evaluate directly to the app's tabId.
      const res = await tab.playwright.evaluate<string>("1+1");
      expect(res).toBe("from-mcp-app");
      expect(commands.some((c) => c.tabId === 101 && c.method === "Runtime.evaluate")).toBe(true);
    } finally {
      closeBrowser(mcpapps);
    }
  });

  it("exposes the webmcp tab capability on mcpapps tabs and not on iab tabs", async () => {
    const socketDir = await fs.mkdtemp(path.join(os.tmpdir(), "operon-mcpapps-webmcp-"));
    tempDirs.push(socketDir);

    let listValue: unknown = {
      documentId: "doc-1",
      tools: [
        {
          name: "focus_node",
          title: "Focus node",
          description: "Select a node in the canvas.",
          input_schema: { type: "object", properties: { nodeId: { type: "string" } }, required: ["nodeId"] },
          read_only: true,
          registration_id: "doc-1:1",
        },
        {
          name: "mutate_item",
          description: "Update an item.",
          input_schema: { type: "object", properties: {} },
          read_only: false,
          registration_id: "doc-1:2",
        },
      ],
    };
    let invokeMode: "ok" | "stale" | "fail" = "ok";

    const mcpDriver = fakeDriver(
      [{ id: 101, title: "Canvas Workflow", url: "operon-mcp-app-content://canvas/1", active: true, owner: "chat-1" }],
      (_tabId, expr) => {
        if (expr.includes(".list()")) {
          return { result: { value: listValue } };
        }
        if (expr.includes(".invoke(")) {
          if (invokeMode === "stale") {
            return {
              exceptionDetails: {
                text: "Uncaught (in promise) Error: OPERON_WEBMCP_STALE",
                exception: { description: "Error: OPERON_WEBMCP_STALE\n    at invoke (<anonymous>:1:1)" },
              },
            };
          }
          if (invokeMode === "fail") {
            return {
              exceptionDetails: {
                text: "Uncaught (in promise)",
                exception: { description: "Error: Node \"x\" is not in workflow 1.\n    at execute (<anonymous>:2:3)" },
              },
            };
          }
          return { result: { type: "string", value: JSON.stringify({ workflowId: 1, nodeId: "n1" }) } };
        }
        return { result: { value: null } };
      },
    );

    const iabDriver = fakeDriver(
      [{ id: 301, title: "Example", url: "https://example.com", active: true, owner: "chat-1" }],
    );

    const mcpBackend = new IabBackend({
      type: "mcpapps",
      driver: mcpDriver.driver,
      buildFlavor: "test-flavor",
      socketDir,
    });
    const iabBackend = new IabBackend({
      type: "iab",
      driver: iabDriver.driver,
      buildFlavor: "test-flavor",
      socketDir,
    });
    backends.push(mcpBackend, iabBackend);
    await mcpBackend.listen();
    await iabBackend.listen();

    (globalThis as { nodeRepl?: unknown }).nodeRepl = {
      env: { [BUILD_FLAVOR_ENV]: "test-flavor" },
      requestMeta: {
        // Codex sends its own thread UUID as session_id while node-repl-mcp augments operon_session_id with chatId.
        "x-codex-turn-metadata": {
          session_id: "01a24e2b-codex-thread-uuid",
          operon_session_id: "chat-1",
          turn_id: "turn-1",
        },
      },
      nativePipe: {
        createConnection: (socketPath: string) =>
          new Promise<net.Socket>((resolve, reject) => {
            const socket = net.createConnection(socketPath);
            socket.once("connect", () => resolve(socket));
            socket.once("error", reject);
          }),
      },
    };

    const browsers = new Browsers(socketDir);
    const mcpapps = await browsers.get("mcpapps");
    const iab = await browsers.get("iab");
    try {
      const mcpDoc = await mcpapps.documentation();
      expect(mcpDoc).toContain("# WebMCP");
      expect(mcpDoc).toContain("# Tab Capability: webmcp");

      const tab = await mcpapps.tabs.get("101");
      const caps = await tab.capabilities.list();
      expect(caps.map((c) => c.id)).toContain("webmcp");

      const webmcp = (await tab.capabilities.get("webmcp")) as {
        documentation(): Promise<string>;
        fetchTools(): Promise<{
          description(): string;
          call(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
        }>;
      };
      expect(await webmcp.documentation()).toContain("# Tab Capability: webmcp");

      const tools = await webmcp.fetchTools();
      expect(tools.description()).toBe(
        [
          'focus_node (Focus node) [read-only]: Select a node in the canvas.\n  input: {"type":"object","properties":{"nodeId":{"type":"string"}},"required":["nodeId"]}',
          'mutate_item: Update an item.\n  input: {"type":"object","properties":{}}',
        ].join("\n\n"),
      );

      // Normal call returns parsed JSON value.
      expect(await tools.call("focus_node", { nodeId: "n1" })).toEqual({ workflowId: 1, nodeId: "n1" });

      // Unknown tool name error.
      await expect(tools.call("missing_tool")).rejects.toThrow(
        'WebMCP tool "missing_tool" is not available in this snapshot. Call fetchTools() again.',
      );

      // Stale registration error.
      invokeMode = "stale";
      await expect(tools.call("focus_node", { nodeId: "n1" })).rejects.toThrow(
        'WebMCP tool "focus_node" registration is stale. Call fetchTools() again.',
      );

      // Other exception maps to failed with first line of error.
      invokeMode = "fail";
      await expect(tools.call("focus_node", { nodeId: "x" })).rejects.toThrow(
        'WebMCP tool "focus_node" failed: Error: Node "x" is not in workflow 1.',
      );

      // Page without shim (returns null) produces empty toolset.
      listValue = null;
      const emptyTools = await webmcp.fetchTools();
      expect(emptyTools.description()).toBe("No WebMCP tools are registered in this tab.");
      await expect(emptyTools.call("focus_node")).rejects.toThrow(
        'WebMCP tool "focus_node" is not available in this snapshot. Call fetchTools() again.',
      );

      // IAB tab must NOT have webmcp capability.
      const iabTab = await iab.user.claimTab("301");
      const iabCaps = await iabTab.capabilities.list();
      expect(iabCaps.map((c) => c.id)).not.toContain("webmcp");
      await expect(iabTab.capabilities.get("webmcp")).rejects.toThrow(/Unknown browser capability/);
    } finally {
      closeBrowser(mcpapps);
      closeBrowser(iab);
    }
  });
});

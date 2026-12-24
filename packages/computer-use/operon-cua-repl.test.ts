import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { buildNodeReplMcpServer } from "./adapters/mcp.ts";
import { createNodeReplTool } from "./adapters/tool.ts";
import { NodeReplSession } from "./NodeReplSession.ts";

describe("operon_cua_repl public tool contract", () => {
  it("advertises operon_cua_repl and executes both js and js_reset through MCP", async () => {
    const { server, dispose } = await buildNodeReplMcpServer({
      driver: { socketPath: "/tmp/operon_cua_repl-contract-unused.sock", autoStart: false },
      surfaces: [],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "operon_cua_repl-contract", version: "1" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      expect(client.getServerVersion()?.name).toBe("operon_cua_repl");
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["js", "js_reset"]);
      expect(Object.keys(tools[0]!.inputSchema.properties!)).toEqual(["code", "title", "timeout_ms"]);
      for (const tool of tools) {
        expect(tool.description).toContain("operon_cua_repl");
        expect(tool.description).not.toContain("node_repl");
      }
      await client.callTool({ name: "js", arguments: { code: 'let saved = "retained";', title: "Saving" } });
      const before = await client.callTool({ name: "js", arguments: { code: "nodeRepl.write(saved);" } });
      expect(before.isError).not.toBe(true);
      expect(before.content).toEqual([{ type: "text", text: "retained" }]);
      const reset = await client.callTool({ name: "js_reset", arguments: {} });
      expect(reset.isError).not.toBe(true);
      expect(reset.content).toEqual([{ type: "text", text: "operon_cua_repl session reset. Browser tabs and apps are unaffected." }]);
      const after = await client.callTool({ name: "js", arguments: { source: "return typeof saved;" } });
      expect(after.isError).not.toBe(true);
      // `source` is the argument's old name, still accepted.
      expect(after.content).toEqual([{ type: "text", text: "undefined" }]);
    } finally {
      await client.close();
      await server.close();
      await dispose();
    }
  }, 20_000);

  it("exposes the framework adapter under the same namespace", async () => {
    const session = new NodeReplSession({ socketPath: "/tmp/operon_cua_repl-contract-unused.sock" });
    try {
      const tool = createNodeReplTool(session);
      expect(tool.name).toBe("operon_cua_repl_js");
      expect((await tool.execute({ code: "return 1 + 1;" })).result).toBe(2);
    } finally {
      await session.dispose();
    }
  });
});

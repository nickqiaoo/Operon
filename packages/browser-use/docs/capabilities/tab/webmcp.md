# Tab Capability: webmcp
Fetch and invoke WebMCP tools registered by an MCP App tab via `navigator.modelContext`. Call `fetchTools()` to retrieve the current snapshot of tools registered in the tab, inspect `description()`, and invoke tools with `call(name, input, options)`.

```ts
const capability = await tab.capabilities.get("webmcp");

interface WebMcpTools {
  call(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  description(): string;
}

interface TabWebMcpCapability {
  fetchTools(): Promise<WebMcpTools>;
}
```

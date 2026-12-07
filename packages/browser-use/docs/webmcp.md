# WebMCP
MCP Apps can register their own tools. When an app tab offers the `webmcp` capability, prefer its tools over clicking through the UI when one covers the requested action:

```js
const webmcp = await tab.capabilities.get("webmcp");
let tools = await webmcp.fetchTools();
console.log(tools.description());
await tools.call("tool_name", input);
```

Fetch tools before the first WebMCP call on each tab in every turn, and call only listed tools. Reuse the tools object during the turn; fetch again after a "not available in this snapshot" or "registration is stale" error. If a tool fails, read the error, fix the input or fall back to the app's UI. If a call may have changed something, check the result before repeating it.

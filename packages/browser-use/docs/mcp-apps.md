# MCP Apps (`mcpapps` backend)

The `mcpapps` backend controls existing MCP Apps opened in a side-panel tab in the current conversation. Apps shown only inline in the conversation do not appear in its tab list; if needed, ask the user to open or expand the app in the side panel.

- Call `browser.tabs.list()` to find open app tabs, then `browser.tabs.get(id)` to select one.
- You cannot create, navigate, reload, or close MCP App tabs from the browser API.
- If the user closes the app tab, the tab handle becomes invalid.
- Use Playwright locators (`tab.playwright.locator(...)`) and `tab.screenshot()` to inspect and interact with the app UI directly. App tabs have no `tab.ax` and no element numbers.
- If the app registers WebMCP tools (`tab.capabilities.get("webmcp")`), prefer them over driving the UI.

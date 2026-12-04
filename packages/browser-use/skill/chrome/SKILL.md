---
name: operon-chrome
description: Drive the user's own Google Chrome through the Operon extension — open and navigate tabs, inspect pages, claim tabs the user already has open, and search their history. Use this instead of a Codex or ChatGPT Chrome skill when the agent is running inside Operon. Prefer operon-browser-use for throwaway work that does not need the user's real browser.
---

<!-- OPERON_MANAGED_CHROME_SKILL -->

# Operon Chrome

Drives the user's real Chrome, with their real logins, cookies and history.

Use this skill when the task needs *that* browser: a site the user is already signed in to, a
page they have open, or their browsing history. For anything else — checking a localhost app,
scraping a public page, throwaway navigation — prefer the `operon-browser-use` skill, which
drives Operon's own in-app browser and cannot touch the user's session.

## Connect

Run all browser API calls through the `operonrepl` MCP `js` tool. Its visible name may be
namespaced, such as `mcp__operonrepl__js`. Do not replace this path with standalone Playwright,
shell-launched browsers, or Computer Use.

`cua` and `agent` are already installed in every `operonrepl` session before your first line of
code runs. Do not import the browser client or write a setup guard; if they are somehow missing,
the first tool result of the session says why.

Open a tab, as the only thing in the first call. Name the task with a short `sessionName` that
starts with an emoji:

```js
let tab = await cua.createBrowserTab("extension", "https://example.com", { sessionName: "🔎 Task" });
```

To act on a page the user already has open, take that tab instead of opening a copy:

```js
await cua.listTabs({ browser: "extension" });
```

and then `let tab = await cua.getTab(id, { browser: "extension" })`, or
`cua.getTab({ url }, { browser: "extension" })` with its exact URL.

The first of these calls shows Chrome's complete documentation, which you must read before the
first interaction. If the tool output itself explicitly reports that it was truncated, print
`await (await agent.browsers.get("extension")).documentation()` in smaller chunks until you have
read it in its entirety. Once you have read it, do not read it again unless you select a
different browser. A new user turn does not invalidate the browser or the tab.

Use `"extension"` when selecting Chrome. `"chrome"` remains a compatibility alias.

`tab` is a normal tab of that documentation: use its Playwright locators, `goto`, `screenshot`
and the rest. Three methods are added: `tab.getAXState()` shows the DOM snapshot,
`tab.getScreenshot()` shows a screenshot, and `tab.getAXStateAndScreenshot()` shows both. They
show their result themselves, so do not write it again. For the browser object itself, such as
for `browser.tabs.finalize(...)` or `browser.user.history(...)`, use
`let browser = await cua.getBrowser({ id: "extension" })`.

If a tab is missing, stale, closed, or no longer part of the current browser session, open or get
another one. An empty tab list is normal after cleanup. Only an explicit browser-disconnected
error means Chrome has to be selected again.

If selecting Chrome fails, it is not reachable: the extension may not be installed or enabled, or
Chrome may not be running. Read `await agent.documentation.get("chrome-troubleshooting")`
before retrying. Do not fall back to AppleScript, shell commands, or any other way of driving
the browser, and do not try to install or repair anything — Operon manages the extension and
the native host from Settings › Chrome.

## Operate

Follow the browser's own documentation exactly, and use its tab, Playwright and screenshot
APIs rather than guessing method names.

This is the user's browser, so the rules about their tabs are not housekeeping:

- **Their tabs are theirs.** Work in tabs you created. To act on a tab the user already has
  open, claim it first, and only when the task actually calls for that page.
- **Clean up what you opened.** Tabs you create are ephemeral and close when the turn ends
  unless you mark them. Mark a tab as a deliverable when the page itself is the output the
  user wanted left open — a document you created, a dashboard, a filled-in form. Mark it as a
  handoff only when the work is unfinished and it must continue from that live page, such as
  a login, a payment, or a CAPTCHA. Marks last one turn: mark again next turn if it must
  survive again.
- **Do not mark research, search, source, intermediate, duplicate, blank or error tabs.** Once
  you have taken what you need, let them close.
- **History is sensitive.** Read it only when the task asked for it, and do not repeat its
  contents beyond what answers the question.

## Confirm

Ask for confirmation immediately before any consequential action, and wait for an answer —
this browser is signed in as the user, so an action here is an action taken *as them*:

- sending messages, posting, or submitting forms;
- purchases, payments, or anything that moves money;
- deleting data, changing permissions, or changing account settings;
- uploading files, or transmitting anything sensitive.

The exception is when the user's request already authorizes that specific action. "Reply to
this email saying I'll be there" authorizes that reply, not a different one.

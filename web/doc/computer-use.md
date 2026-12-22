# Computer Use

## What is it

Computer Use runs the local `cua-driver` to read desktop windows, click, type, scroll and press keys. It works on the computer running Operon. If you choose a CLI in WSL, Computer Use still operates the Windows desktop.

Enable it in the desktop app. On Linux, use an X11 session where possible. Wayland may restrict screen capture, input and window access.

## Turning it on

1. Go to **Settings > Computer**.
2. Flip the switch on.

Turning it on installs the Computer Use skill for your agents and starts the native engine. Turning it off removes the skill and stops the engine — agents can then no longer see or operate your apps.

## macOS permissions

macOS grants these to the native engine, not to Operon's main window. The settings tab lists both with a live status and a button that opens the right pane of System Settings.

| Permission | Needed for |
| --- | --- |
| **Accessibility** | Reading app interfaces, and sending clicks and keystrokes |
| **Screen & System Audio Recording** | App screenshots and the live preview window |

Without Screen Recording there is no preview and no screenshots — accessibility text still works, so an agent may appear to be running blind rather than failing outright.

> Rebuilding, moving, or replacing the app can silently revoke a grant. If Computer Use suddenly stops seeing an app, re-check this tab before debugging anything else.

## How an agent sees an app

The agent does not work from pixels by default. It reads the app's **accessibility tree** — a text description of every window, control, and label, where each element carries an index.

- Actions target an element by that index, not by coordinates, which is far more reliable than clicking a position.
- After each action the agent re-reads the state, because indexes are re-derived every time.
- Repeat reads return a **diff** of the tree — only what was added, removed, or changed — so long sessions stay cheap.
- Screenshots are a fallback for when the accessibility tree is incomplete, which happens with canvas-heavy or custom-drawn UI.

On macOS, an app can be named by display name (`Google Chrome`), full path, or bundle identifier (`com.google.Chrome`). If the app is not running, reading its state launches it in the background.

## What an agent can do

| Action | What it does |
| --- | --- |
| `click` | Click an element, or a coordinate; supports right/middle button and double clicks |
| `type_text` / `set_value` | Type into the focused element, or set a field's value directly |
| `press_key` | Press a key or combination, including modifiers and navigation keys |
| `scroll` | Scroll an element up, down, left, or right by pages |
| `drag` | Drag between two coordinates |
| `select_text` | Select text inside an editable element, or place the cursor around it |
| `perform_secondary_action` | Invoke an accessibility action the element exposes — expand a row, show a menu, cancel |

Input and background window control depend on the application and operating system.

## Live preview on macOS

While an agent is operating an app, Operon shows a native **live preview** window next to the conversation, so you can watch what is happening in real time without switching to the app yourself. The preview is independent of screenshots — the agent does not need to capture anything to keep it running.

## Approvals

Computer Use is deliberately more cautious than file edits.

- Unless saved rules already allow or block it, an agent asks before operating an app for the first time in a conversation.
- Actions with real consequences require confirmation at the moment they happen, even if you approved the overall task up front.
- A short list of actions is **hand-off only**: the agent stops and asks you to do it yourself. This covers entering or changing passwords, bypassing browser security warnings, and financial transactions.
- Some actions are never confirmed because they change nothing — reading, searching, listing, summarizing.

When the driver cannot identify an app across launches, access lasts only for the current conversation.

**Settings > Computer > App access** lists saved app decisions. Choose **Always allow** to remember access, **Block** to refuse it without asking, or remove a rule to ask again. Conversation-only access can be cleared separately. Password managers, terminals, other agents, macOS security prompts, and Operon itself remain off-limits.

**Across all apps** separately controls whole-screen capture and reading or replacing the clipboard. Approving an app does not approve these broader capabilities.

## When to use something else

Computer Use is the most general tool available to an agent, and also the slowest and most fragile. Prefer a purpose-built path when one exists:

- A web app you are signed in to → the [Chrome extension](chrome), which drives real browser tabs.
- A local web app or a throwaway page → the [in-app browser](browser).
- Anything with a CLI, an API, or an [MCP server](mcp-servers) → use that instead.

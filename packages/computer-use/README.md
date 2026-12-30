# @operon/computer-use — the operon_cua_repl runtime

> **On the oracle and differential suites.** Notes in this package point at recordings made
> against a reference client. Those suites are not in this repository: they run our
> implementation side by side with a third-party client that is not ours to redistribute, so
> without it there is no yardstick and nothing to run. Put the reference in place locally and
> they work. What they guard still holds — the frame shapes came from recording real traffic
> rather than from reading a minified bundle, and that distinction is the whole point.


A self-contained module that gives a model a persistent `operon_cua_repl` JavaScript
session, a privileged `globalThis.nodeRepl` surface, and the `cua` API, which drives
the `cua-driver` daemon to control desktop applications and `packages/browser-use` to
control browsers.

> **On the engine.** This package used to ship its own Swift engine
> (`native/computer-use`, spoken to over `CodexComputerUseIPC-2`) and select
> between the two at fork time. Only cua-driver is wired up now; the Swift
> package is still in the tree but has no TypeScript client, service or build
> step. Sections below that describe the Swift side are history, kept because
> they record why the contract has the shape it does.

## The `cua` API

What the model uses is one global, `cua` (`cua/`): `cua.getApp("Safari")` returns
an app to call methods on, `cua.createBrowserTab(...)` and `cua.getTab(...)` a
browser tab, `cua.getState()` an inventory of both. The names and shapes follow the
API of ChatGPT's computer use, so what a model knows of one carries over. The code
and the documentation text are ours.

- **Results show themselves.** Getting an app or a tab, and reading its state, writes
  the result into the tool output. `{ emit: false }` turns that off.
- **The documentation comes with the first result** (`cua/output.ts`), and each
  browser's with the first use of that browser, so a conversation that uses neither
  carries none of it. `cua.rewriteDocumentation()` shows it again, for a conversation
  whose history was summarised.
- **A state is a diff** against the last one the conversation read, when that is
  shorter (`computer/cua/tree-diff.ts`). It is made here rather than by cua-driver,
  whose own diff does not see which rows are selected.
- **Actions do not wait; reads do.** An action returns once its input is delivered,
  and the next read waits until the UI has stopped reacting. An element index stays
  good for the snapshot it was read from until the next read, and is refused after.
- **What the engine cannot do says so.** For an app, `selectText`, a click held for a
  time and pasting HTML exist only as errors that name the alternative, and are not in
  the documentation. A page can do all three. A click with a modifier key held takes a
  point and not an element, because cua-driver presses elements without a keyboard.
- **Pasting into an app uses the clipboard**, because an app reads no other. Plain text
  the user had copied is put back afterwards; anything else is replaced only after asking.
- **Extras**, beyond the common API: `app.invokeMenu`, `setWindowFrame`,
  `bringToFront`, `kill`, the `query` option of `getAXState`, the `fullResolution`
  option of `getScreenshot`, and `cua.computer` for what is not about one app.
- **Tabs** are the SDK's own (`packages/browser-use`) with `getAXState`,
  `getScreenshot`, `getAXStateAndScreenshot` and the same input methods an app has,
  forwarded to `tab.ax`. An MCP App's tab has no `tab.ax` and is operated through
  Playwright locators. `cua` only shows the browsers the session was given.

`computer` and `sky`, the global's earlier names, raise an error that points here.

```
cua/                   The model's API and its documentation
computer/index.ts      Policy layer: validate, apply policy, ask for approval,
                       substitute appPath. Every call of every app goes through it
computer/backend.ts    The engine seam: vocabulary + backend selection
computer/cua/          The cua-driver backend, its daemon transport, key names, diffs
computer/wire.ts       Errors and the shape of a native pipe connection
```

### Variables outlive a call

Each call runs in an async function, so that it can `await`. `kernel/persist-bindings.ts`
turns the declarations at its top level into assignments to the context's global
object, so `let app = …` is there in the next call, can be declared again, and
survives an error further down. Blocks, loops and functions keep their own scope.

`js` takes `code`, `title` and `timeout_ms`. A call that runs out of time cannot be
interrupted, so its context is dropped and replaced: its connections close, and
whatever it still asks for is refused. Time spent on an approval prompt does not count.
Over MCP the limit is five minutes unless the call names one.

### One conversation cannot take the others down

They share a process and its one thread (see "One kernel, many contexts").
`kernel-stuck.test.ts` pins what each kind of mistake costs:

| what a conversation does | it | the others |
|---|---|---|
| leaves a rejection or a throwing timer unhandled | nothing | nothing |
| does not yield for 10 s (or its own limit) | that call fails, variables stay | wait until then |
| stops yielding after an `await` or in a timer | variables are lost | variables are lost |

The second is V8's own timeout on the script. It ends at the first `await`, so the
third is caught from outside: the host pings a kernel that has work to do, and one
that does not answer for 20 s is killed. The next call of every conversation gets
the replacement, with its runtime installed again.

## The Swift engine's contract (history)

### Read this before changing the wire

The shapes here were established by recording real traffic, and guessing them
went badly wrong once while every test stayed green. `WireTests.swift` compared
hand-written expected JSON against its own encoder and decoder, and all three
agreed on two wrong fields:

| field | actual | previously assumed |
|---|---|---|
| `elementID` (setValue, selectText and others) | `"5"`, a String | `5`, an Int |
| `mouseButton` | `0`/`1`/`2`, an Int | `"left"`, a String |

The result was that every click and every element-index action failed to decode
at the wire layer. The only e2e test exercised `list_apps()`, so none of it ever
surfaced.

Do not hand-write expectations. Run the sky-wire-oracle suite and let it record the traffic
afresh.

## Windows and Linux

The driver has the same tools everywhere, but these things differ. How an action
reaches a window is in `computer/cua/platforms/`, one file for each system;
`CuaDriverBackend` has the rest, and asks no questions about the platform:

- **Input behind other windows.** Many apps take none: a Chromium window drops
  typing, keys, scrolling and clicks at a point unless it is in front, and most
  desktop apps are one. The driver refuses such an action before sending anything
  and recommends `delivery_mode: "foreground"`. `fromBehind` then sends
  it once more that way: the window comes to the front for the action and the
  user's window comes back. Not when part of the input may have arrived
  (`effect: "unverifiable"`), nor when the app runs with more rights than the
  driver (`background_uipi_blocked`), and never on macOS. A click on an element
  goes through accessibility and works in the background. So does `setValue`,
  except on Linux in a field that has no way to write to it, as in Chromium: there
  the driver answers `set_value_unavailable` without the recommendation, and
  `linux.ts` sends it in front all the same. The other way round, it recommends the
  front for a shortcut of the desktop (`reason: "wm_chord_unavailable"`), which
  `linux.ts` does not press.
- **Covered windows on Windows.** A Chromium window drops scrolling at a point where
  another window is on top, without a word from the driver. When other windows hide
  all of it, the driver refuses to scroll or to set a value (`target_occluded`).
  `windows.ts` brings the window to the front, acts, and gives the user's window
  back. It does so by way of the user's window: a window that was clicked while all
  covered still takes itself for hidden the first time it is in front. And it waits
  a moment before giving the window back, because the driver only posts the input:
  a page that is covered again before it got to it drops scrolling.
  `delivery_mode: "foreground"` alone will not do: with it the driver scrolls
  whatever window is at that place.
- **Double clicks, right clicks and drags on Windows** always go with
  `delivery_mode: "foreground"`. From behind, the driver does them with a simulated
  pen or finger. After the pen a Chromium window loses every click sent to it from
  behind, and the drags do not always arrive (seen with 0.87.0).
- **A click can bring its app to the front on Windows.** The system prevents that only
  while the user has used the keyboard or mouse in the last minutes. Nothing is done
  about it: taking the front away again would close a menu the click opened.
- **Arguments.** Some exist only in the macOS driver (`post_action_wait`,
  `screenshot_format`), and the others refuse a call that has one they do not
  know. Check a new argument against all three.
- **Three faults of the Linux driver** that `linux.ts` works around. It
  takes the end of a slow drag for the user's own mouse and keeps the window in
  front, so a drag is sent in 2 ms steps. And `setValue` in Chromium can, rarely,
  lose the first letters, so a value that reads back without them is written once
  more. Since 0.88 it also gives up in about a third of the cases when a Chromium
  field already holds something: it types one letter, reads the old text back for
  too long, and answers `keys_not_received`. Then `linux.ts` selects all and types
  the value itself.
- **Key names.** Each driver has its own, and the Windows one presses the first
  letter of a name it does not know. `keys.ts` spells every key per platform and
  refuses the rest.
- **What the model is told.** `documentation.ts` and `adapters/tool.ts` name the
  shortcuts and habits of the platform the session runs on.

`npm run test:computer-use:e2e` checks all of this in real windows, on Linux and
Windows only, and CI runs it on both. On Linux it needs an X display, a window
manager and a session bus: see `build-desktop.yml`.

`UserInputMonitor` is macOS only, so elsewhere an action does not wait for the
user to stop using an app.

## Background control on macOS

The goal is that Computer Use can drive an application while the user keeps
working in another one.

- Applications are launched with `NSWorkspace.OpenConfiguration.activates =
  false`, and neither workspace `activate` nor `AXRaise` is called. For the
  sparse background accessibility trees Electron produces, the service maintains
  accessibility enablement, internal focus and synthetic focus notifications
  within the target PID only, and never changes the system's frontmost app.
- One long-lived `AccessibilitySession` is reused per PID, keeping the
  application and window AX objects and their observers. It prefers a visible
  main CGWindow at bootstrap and binds the AXWindow by frame afterwards. For
  Electron it re-fetches the currently mounted renderer subtree even when an
  `AXWebArea` has already been published. It never picks a conversation on the
  user's behalf.
- **Click**: `prepareToInteract`, then `ClickActivationGate` (Catalyst,
  selection, focused-window, web, coordinates), then either a synthesised
  `sendClick(MouseEventTarget, flipped)` for web and `alwaysSimulateClick`, or
  `AXPress` for native controls. `OPEN_COMPUTER_USE_ALWAYS_SIMULATE_CLICK=1`
  forces the synthetic path.
- **Focus preventer**: `SystemFocusStealPreventer` paired with its enforcer,
  using per-pid mouse taps, a ViewBridge keyboard tap, and menu-dismissal
  suppression.
- **Activation**: `appActivated` plus a mouseMoved to the window centre, with no
  down or up.
- **set_value**: search fields autosubmit with Return.
- **scroll**: a direction and page count map to internal deltaX/deltaY.
- **PiP**: an SCStream IOSurface is submitted directly to a remote `CAContext`,
  and Electron's native `CALayerHost` receives only a `contextID` and mounts the
  remote layer. A single fallback frame goes to the same context, so nothing
  passes through per-frame image encoding, stdout, base64 or temporary files.
- Every action refreshes the snapshot first and re-resolves the element by AX
  object, identifier, and role/title/frame. When the UI has changed and the
  element cannot be uniquely re-resolved, a fresh-state error is returned rather
  than acting on a stale `element_index`.
- `FocusStealGuard` is a compatibility backstop: if an application brings itself
  to the front during launch or an action, the previously active application is
  restored before the tool returns. If the user deliberately clicks into the
  target, it does not fight them for focus.
- Typing in another application does not abort Computer Use. Only a keyboard
  event delivered while the controlled app is frontmost, or a pointer event
  landing inside its window, counts as the user taking over.
- Takeover returns `-10016`: callers wait out a backoff and must then call
  `get_app_state` again. `Stop Computer Use for <App>` in the menu bar ends the
  current turn explicitly and returns `-10012`. A locked screen returns `-10020`.
- The Swift accessory service creates its menu bar item only for the duration of
  an active session, showing the target app and Stop, and removes it as soon as
  the session ends.
- PiP is mounted as a native child view of the main window with click-through.
  The renderer reports the current conversation area continuously, and the native
  host lays the preview out in that area's top-right corner, re-laying out as the
  sidebar or window changes. The `file://` screenshots the model receives are a
  separate path from this preview.

An on-device background smoke test launches System Settings, reads real
accessibility data and screenshots, and asserts the frontmost application never
changed:

```bash
OPERON_RUN_COMPUTER_USE_DESKTOP_SMOKE=1 \
  npx vitest run packages/computer-use/desktop-background.e2e.test.ts
```

The Electron smoke test targets a chat application, selects a conversation
explicitly, and verifies the renderer subtree, the refetch before each action,
and that the frontmost app is unchanged. It is opt-in, needs the Mac unlocked,
and the target must not already be frontmost:

```bash
OPERON_RUN_COMPUTER_USE_ELECTRON_SMOKE=1 \
  npx vitest run packages/computer-use/desktop-electron.e2e.test.ts
```

### Input into real windows, on Windows and Linux

`desktop-input.e2e.test.ts` starts two windows of a small Electron app
(`fixtures/electron`): one to operate, and one that stands for the window the user
is in. It clicks, types, presses keys and pastes into the first through the public
`computer.*` API and the real driver, and reads what arrived, and where, from the
files both windows write. The user's window has to have the focus again after every
action and must not have received any of it.

It takes over the desktop, so it only runs when asked to. CI runs it on both
platforms after packaging:

```bash
OPERON_RUN_COMPUTER_USE_FIXTURE_E2E=1 npm run test:computer-use:e2e
```

### Screenshots

Screenshots are encoded as JPEG at `screenshotJPEGCompressionQuality = 0.8`.
Measured on the same window, PNG came to 189KB and JPEG to 104KB, 45% smaller.

Note what that saves: transport bytes. A vision model's image token count is
decided by pixel dimensions, so reducing tokens means adjusting
`screenshotResultMaxDimension` (currently 1280), not the encoding.

`get_app_state` used to return `screenshot: null` for any web or Electron
application whose accessibility tree was already hydrated. The first call
deliberately skipped the screenshot to wait for settle, and settle returned early
for a hydrated tree, so nothing ever captured. The Electron suite now asserts
against that regression.

**A Screen Recording TCC record is keyed by binary path.** A bad record on one
path makes ScreenCaptureKit never call back and never report an error, which
looks exactly like a product bug: no screenshots, and every call sitting out its
full five-second timeout. The fixture suite therefore starts its service from a
copy in a temporary directory. If screenshots come back null and slow during
development, move the binary to a different path and try again before suspecting
the code.

## Zero coupling to any framework

This module imports no operon or agent-runtime code. Its dependencies are
`node:*` builtins, `zod` (in the tool adapter only), its own `computer/`, and the
external Swift binary from `native/computer-use`. Everything host-specific —
confirmation, output, images, launching applications — is injected through
`ComputerUseIntegration`.

## Option 1: as an MCP server (recommended)

operon_cua_repl is itself an MCP server exposing `js` and `js_reset`, which the model
sees as `mcp__operon_cua_repl__js` and `mcp__operon_cua_repl__js_reset`. A host adds one stdio server to `mcp.json` and needs
no changes to its own tool system:

```json
{
  "mcpServers": {
    "operon_cua_repl": {
      "command": "node",
      "args": ["--import", "tsx", "<pkg>/adapters/mcp-server.ts"],
      "env": { "OPERON_CU_BINARY": "<path to operon-computer-use>" }
    }
  }
}
```

The model can then call `tools/call js { code, title?, timeout_ms? }`, where
`title` is a few words used as a live UI title.

Operon's built-in HTTP mount uses `/api/operon-cua-repl-mcp`, with the same server
name on every provider, including Codex and assistant workers. There are no old
server-name or HTTP-route aliases. After upgrading, restart the host and reconnect
existing agent sessions so they discover the new namespace and refreshed managed
skills; kernel variables do not survive a host restart. The JavaScript helper
remains `nodeRepl` (`nodeRepl.write`, `nodeRepl.emitImage`, etc.). External tools,
including Codex's own Node REPL, keep their original names and configuration in
both ordinary chats and assistant workers. Operon does not disable them when its
own browser or computer tools are enabled.

**The synchronous display stream**: during a single `tools/call`, text from
`nodeRepl.write`, screenshots from `nodeRepl.emitImage`, and the `title`
are all pushed to the client through `notifications/message`
(`params.data.type` is `text`, `image` — a data URL or base64 — or `title`),
without waiting for the tool to return. A host that renders those notifications
gets a live stream.

Elicitation is bridged to MCP's `elicitation/create`: a host that supports it
shows an approval prompt, and one that does not simply proceeds. For production,
pre-bundle `mcp-server.ts` to `.mjs` and run it with plain `node`.

## Option 2: embed it directly

```ts
import { createComputerUse } from "@operon/computer-use";

// 1) Provide the integration hooks. All are optional.
const cu = await createComputerUse({
  integration: {
    requestElicitation: async ({ message }) => myAuthorize(message), // your approval UI
    onOutput: (text) => stream.write(text),                          // nodeRepl.write
    onImage: (img) => stream.image(img),                             // nodeRepl.emitImage
    // launchApplication: async (target) => …                        // optional
  },
  // service: { binaryPath, socketPath, autoStart }                  // optional; starts automatically
});

// 2) Register the tool with your agent, or wrap cu.createSession() yourself.
myFramework.registerTool(cu.tool); // { name: "operon_cua_repl_js", inputSchema: { code }, execute }

// 3) Tear down.
await cu.dispose();
```

One persistent session per conversation, via `cu.createSession()`. `cu.tool` uses
a default session.

## Public API

| export | purpose |
|---|---|
| `createComputerUse(opts)` | Top-level factory: starts the daemon, creates a session, returns a tool. The recommended entry point. |
| `ComputerUseIntegration` | The host integration contract (requestElicitation, onOutput, onImage, launchApplication). |
| `CuaDriverService` | cua-driver daemon lifecycle: spawn, socket, stop. |
| `NodeReplSession` | A persistent session; `run(code)` returns `{result, output, images}`. |
| `NodeReplHost` | The low level: kernel child process plus the privileged nodeRepl surface. One host can serve many conversations — see "One kernel, many contexts". |
| `createNodeReplTool` | The zod tool adapter. Optional; the core does not depend on zod. |

## Layout

```
integration.ts         Host integration contract, framework-agnostic
createComputerUse.ts   Top-level factory
CuaDriverService.ts    cua-driver daemon lifecycle
cua/                   The model's API and its documentation
computer/              Policy layer, engine seam and the cua-driver backend
NodeReplSession.ts     Persistent session
NodeReplHost.ts        Host side: the parent process holding socket, launch and elicitation
ipc.ts                 host <-> kernel message protocol
kernel/entry.ts        Kernel child process: a vm context per conversation, process denied
kernel/persist-bindings.ts  Top-level declarations that outlive their call
kernel/facade.ts       The globalThis.nodeRepl surface
banner.ts              Runtime setup run once per kernel, before the model's first line
adapters/tool.ts       zod tool adapter, plus the per-surface `js` description and output clamp
adapters/mcp.ts        MCP server adapter: operon_cua_repl as an MCP server with `js` and `js_reset`
adapters/mcp-server.ts Executable stdio entry point, referenced from mcp.json
skill/                 The Computer Use skill (SKILL.md, computer-use-node-repl.md)
runtime.ts             setupCuaRuntime, run by the banner in each conversation
package.json           @operon/computer-use (workspace package; deps: acorn, zod)
```

## External artefacts

**The cua-driver daemon**: an upstream release binary from
[trycua/cua](https://github.com/trycua/cua) (MIT), not built here.
`npm run fetch:cua-driver` pins a version into `dist-operon-runtime/`, which is
where `CuaDriverService` looks by default; production passes `binaryPath`.

**The Swift engine**, `native/computer-use`: a standalone SwiftPM package built
on an MIT-licensed engine with our own wire layer. No longer wired up or built
by any npm script — `swift build` there still produces `operon-computer-use`,
but nothing in this package connects to it.

## Development and production

The kernel child process runs TypeScript through `--import tsx` by default. For
production, pre-bundle `kernel/entry.ts` to `.mjs` and point at it with
`createComputerUse({ kernelEntry, execArgv: [] })`. Under Electron you also have
to handle `ELECTRON_RUN_AS_NODE`.

## The sandbox

Model code runs in `vm.createContext` with `process` denied. Privileged
operations — sockets, launching, elicitation — go to the host over IPC, and the
kernel holds no raw system handles. Genuinely dangerous actions are gated by
`requestElicitation` reaching the host's authorization flow.

This is a soft sandbox, not `isolated-vm` and not an OS seatbelt. Model code can
reach the filesystem through `node:fs`, with the privileges of the host process.

## One kernel, many contexts

A `NodeReplSession` is one conversation. Give it a `host` and it takes a vm
context in that kernel; leave `host` out and it forks a kernel of its own.

The split follows the cost. Measured on an M-series Mac: a kernel process is
~63 MB and ~115 ms of fork plus tsx startup, while `vm.createContext` is ~0.2 MB
and ~190 µs. What a conversation actually needs is its own `globalThis`, which
is the cheap half — so operon shares the process and not the contexts. Six
sessions went from six processes, ~380 MB and ~756 ms to one process, ~90 MB and
~147 ms, with only the first paying the fork.

Isolation is unchanged: contexts do not share globals, so one conversation
cannot see another's variables.

What the sharing does require is that **everything leaving the kernel names the
context that caused it**. Trusted modules are cached per process — the browser
SDK is a single module instance shared by every context, and it finds its
session through `globalThis.nodeRepl.requestMeta` — so a plain field would hand
whichever conversation wrote last to all of them, and `session_id` is the
backend's tab-lease and ownership key. `kernel/entry.ts` therefore keeps the
executing context in an `AsyncLocalStorage`: `send` tags each outbound request
with it, `requestMeta` is a getter that resolves through it, and the façade
captures and re-enters it for socket handlers, which fire outside any execution.
`node-repl-multiplex.test.ts` pins this, including under interleaved execution.

Codex reaches the same conclusion about the ALS and stops one step earlier: its
kernel is spawned inside an OS sandbox (`sandbox-exec` / Landlock) bound to one
conversation's `sandboxCwd` and permission profile, so a second context would
still need a second process — hence its `sandbox_changed` → "kernel reset, rerun
your request" path. We put no OS sandbox on the kernel, so the process boundary
carries no isolation we lose by sharing it. Adding one later would make this
design invalid, not merely slower.

## Making way for the user

Two things end or hold up what an agent is doing.

**The turn is stopped, or over.** Aborting a turn ends the agent's request, not the
script it started. The route calls `NodeReplHost.stop(ctx)`, which rejects the calls
in flight and has the kernel refuse every request made by an execution up to that
point, timers left behind by finished ones included. The code itself cannot be
interrupted, but it can no longer do anything. Variables stay, unlike after a timeout.

**The user is in the same app.** `native/user-input` is a listen-only event tap. An
event names the process that made it, so the driver's are told from everybody else's,
and the process it goes to. The addon keeps one time per app, plus one for Escape,
never keys or text. It listens from a turn's first use of an app to the turn's end.
`CuaDriverBackend` asks before every action: the user's input after the last read, or
within the last three seconds, refuses the action (`userIntervened`); Escape in an app
the turn used within the last minute refuses everything until the next turn
(`userStoppedSession`). Reads are always allowed until then.

Needs the Accessibility grant Computer Use has anyway. macOS only; elsewhere, or
without the addon, only the first part applies.

## Open: a virtual cursor

Both Browser Use paths, the in-app browser and the Chrome extension, draw a
virtual cursor. Computer Use does not, and it should.

The argument that it is unnecessary because Computer Use drives a real desktop
where the system pointer is already visible does not hold. The default input path
is `InputSimulation.clickTargeted` (`ComputerUseService.swift`, around line 1770),
which posts through `CGEvent.postToPid(pid)` **directly to the target process
without moving the physical pointer at all**. `clickGlobally`, which does move the
real pointer, is only a fallback behind an environment switch
(`globalPointerFallbacksEnabled`).

So by default the user cannot tell which control the agent is operating. It is
the same problem as synthetic CDP events not moving the mouse in a browser, and
it needs the same answer. If anything a virtual cursor matters more here than it
does in a browser.

What is worth building: a simple arrow drawn above the target application, a
smooth movement animation, and hiding it as soon as the user takes over. The
cursor should be drawn on the Swift side and its position mirrored into the
remote `CAContext` cursor layer, so the target window and the PiP preview beside
the conversation show the same pointer state. Electron then needs neither a
transparent preview window nor per-frame screenshots; it only anchors the
`CALayerHost` to the current conversation area.

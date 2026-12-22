<p align="center">
  <img src="./.github/assets/readme-banner.png" alt="Operon — One Interface. Every Agent." width="1200" />
</p>

<p align="center">
  <a href="https://github.com/Nickqiaoo/Operon/releases/latest"><img src="https://img.shields.io/github/v/release/Nickqiaoo/Operon?include_prereleases&amp;label=download&amp;color=blue" alt="Latest Release" /></a>
  <a href="https://github.com/Nickqiaoo/Operon/releases"><img src="https://img.shields.io/github/downloads/Nickqiaoo/Operon/total?color=green" alt="Downloads" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20iOS%20%7C%20Android%20%7C%20Web-lightgrey" alt="Platforms: macOS, Windows, Linux, iOS, Android and Web" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/price-free-brightgreen" alt="Free" />
</p>

Run Claude Code, Codex, Cursor, OpenCode and more side by side. Hand work between
agents, review their changes, and let an assistant keep things moving across
your projects — on your desktop, in the browser and on your phone.

Operon connects to the agents on your machine through their SDKs, app servers
and CLI protocols. Bring the subscriptions you already use, or configure an API
key for the built-in Operon Agent. Operon does not resell model access.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/hero-dark.webp" />
    <img src="./web/src/assets/shots/hero-light.webp" alt="A Codex conversation in Operon with the files it changed and the diff open in the review panel" width="1100" />
  </picture>
</p>

<p align="center">
  <a href="https://operon.chatcode.top">Website</a> ·
  <a href="https://operon.chatcode.top/docs">Documentation</a> ·
  <a href="https://github.com/Nickqiaoo/Operon/releases/latest">Download</a> ·
  <a href="https://app.operon.chatcode.top/">Open web app</a>
</p>

## Download

| Platform | Get Operon |
|---|---|
| macOS | [Latest release](https://github.com/Nickqiaoo/Operon/releases/latest) — Apple Silicon and Intel |
| Windows x64 | [Desktop workflow](https://github.com/Nickqiaoo/Operon/actions/workflows/build-desktop.yml) — NSIS installer (`.exe`) |
| Linux x64 | [Desktop workflow](https://github.com/Nickqiaoo/Operon/actions/workflows/build-desktop.yml) — AppImage and `.deb` |
| iOS | [App Store](https://apps.apple.com/us/app/operon-ai/id6797370866) |
| Android | Signed APK from [the website](https://operon.chatcode.top) |
| Web | [app.operon.chatcode.top](https://app.operon.chatcode.top/) |

Windows and Linux builds are available as workflow artifacts after a successful
build. Published installers appear on [GitHub Releases](https://github.com/Nickqiaoo/Operon/releases).
Your repositories and CLI logins stay on the computer running Operon.

### Local agents on Windows

Operon checks the Windows PATH and common install locations. To use Claude Code
or Codex in WSL, open the agent's CLI path setting, choose **Scan WSL** for one
distribution, select the result and save. Scanning can start that distribution.
Operon uses the CLI and login already there. It installs no agent or background
service in WSL and requires no device pairing.

New chats use the saved selection. Chats started with a selected CLI keep it
when resumed. Use a local drive with WSL's default mount layout (`C:\` maps
to `/mnt/c`) or a folder in the selected distribution. Operon's built-in MCP
tools use Windows interop. Leave it enabled in that distribution.

## An assistant across your projects

Ask the assistant to check a project, start a coding task or get a second
opinion. It can create workspaces, delegate to coding agents, follow their
progress and bring results back to one conversation.

- **Approvals in context** — answer an agent's permission request or question
  directly on its activity card.
- **Memory** — keep project facts, preferences and daily notes across sessions.
- **Heartbeat and schedules** — maintain a recurring checklist and schedule work
  for later.
- **Your choice of agent** — configure the assistant to run on an agent you
  already use or on Operon's built-in agent.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/assistant-dark.webp" />
    <img src="./web/src/assets/shots/assistant-light.webp" alt="The assistant reporting a code review with delegated agent activities beside the conversation" width="1100" />
  </picture>
</p>

## Let agents work together

Have one agent plan, another implement and another review. Handoffs happen in
the conversation; helpers work in their own background tabs and return their
results to the agent that asked. Questions and approvals stay attached to the
step that needs them.

For repeatable work, use the visual workflow canvas or JavaScript workflows to
express dependencies and run independent steps in parallel.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/trio-dark.webp" />
    <img src="./web/src/assets/shots/trio-light.webp" alt="Claude Code planning, Codex implementing and Antigravity reviewing in one conversation" width="1100" />
  </picture>
</p>

## Track work from request to review

The **Taskboard** is shared by you and your agents across projects. Create and
assign tasks, track status and priority, and dispatch work into separate Git
worktrees. Linear integration brings delegated issues into the board and keeps
status, priority and comments in sync.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/board-dark.webp" />
    <img src="./web/src/assets/shots/board-light.webp" alt="The task board across projects with work assigned to Claude Code, Codex and Cursor" width="1100" />
  </picture>
</p>

For larger changes, **OperonSpec** turns an agreed request into competing
designs, a reviewed plan and implementation tickets. You approve the design
and sign off the finished change; agents handle ticket implementation and
review in between, with reviews from a different model family.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/spec-dark.webp" />
    <img src="./web/src/assets/shots/spec-light.webp" alt="An OperonSpec design awaiting approval with design agents, review results and implementation tickets" width="850" />
  </picture>
</p>

## Connect your tools once

Plugins bundle **MCP servers, skills and sign-in** into one install, making the
same tools available across agents. Browse the plugin marketplace, install
skills globally or per project, or connect an MCP server directly over stdio,
HTTP or SSE.

Agents can also use the built-in browser, your own Chrome through the Operon
extension, and desktop apps through Computer Use. An integrated editor,
file tree, Git review panel and terminal keep the rest of the work in the app.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/plugins-dark.webp" />
    <img src="./web/src/assets/shots/plugins-light.webp" alt="The Operon plugin marketplace with integrations including Linear, Slack, GitHub and Notion" width="850" />
  </picture>
</p>

## Continue on your phone

Read the same conversations, answer approvals, check the task board and review
diffs from iOS, Android or a browser. Remote request and response content is
end-to-end encrypted between an approved device and your desktop. Telegram and
Slack integrations are also available for messaging your agents.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/phone-board-dark.webp" />
    <img src="./web/src/assets/shots/phone-board-light.webp" alt="Task board on iPhone" width="240" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/phone-chat-dark.webp" />
    <img src="./web/src/assets/shots/phone-chat-light.webp" alt="Coding conversation and changed files on iPhone" width="240" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./web/src/assets/shots/phone-diff-dark.webp" />
    <img src="./web/src/assets/shots/phone-diff-light.webp" alt="Code diff review on iPhone" width="240" />
  </picture>
</p>

## Supported agents

Claude Code · Codex · Cursor Agent · OpenCode · GitHub Copilot · Antigravity ·
Kimi Code · Grok · Qoder · custom ACP agents

The built-in **Operon Agent** can use API providers configured in Settings.
Model, reasoning, mode and session features depend on the selected provider.
Live context and account usage are shown where supported; Claude Code also
supports prompt suggestions and a session task panel.

## Documentation

Start with [Getting Started](https://operon.chatcode.top/docs/getting-started),
or browse the [full documentation](https://operon.chatcode.top/docs).

- [Assistant](https://operon.chatcode.top/docs/assistant) — delegation, memory and recurring work
- [Chat](https://operon.chatcode.top/docs/chat) — conversations, tools, attachments and session controls
- [Tasks](https://operon.chatcode.top/docs/tasks) and [OperonSpec](https://operon.chatcode.top/docs/sdd) — tracked work and design approval
- [Workflows](https://operon.chatcode.top/docs/workflow) and [External Agents](https://operon.chatcode.top/docs/external-agents) — orchestration
- [Plugins](https://operon.chatcode.top/docs/plugins), [Skills](https://operon.chatcode.top/docs/skills) and [MCP Servers](https://operon.chatcode.top/docs/mcp-servers) — tools and integrations
- [Mobile](https://operon.chatcode.top/docs/mobile) and [Remote Access](https://operon.chatcode.top/docs/remote-access) — pairing and remote sessions
- [Changelog](CHANGELOG.md) — release history

## Build from source

Use Node 24 on the target OS. Windows x64 and Linux x64 use the official
Electron distribution and the platform build of `cua-driver`. On Linux, start
with an X11 session. Wayland restrictions can affect desktop automation.

```bash
npm ci
npm run dev
npm run test:desktop
npm run build:win     # on Windows x64
npm run build:linux   # on Linux x64
```

The **Build Windows and Linux** action runs on pull requests to main and can
also be started manually. It checks the native modules, installer hashes,
Computer Use driver and packaged app before uploading artifacts. The release
workflow collects these alongside the macOS packages. Windows code signing
uses the optional release secrets `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`.

On macOS, install Xcode and its command line tools. Desktop development requires [Operon Electron](native/electron/README.md). With authenticated Wrangler
access to the private R2 bucket, use `npm run electron:restore` in place of the
source build below. The verified runtime is cached across app restarts.

```bash
npm install
npm run electron:runtime    # one-time source build with Xcode and Metal
npm run dev            # desktop app in development
npm test               # unit tests
npm run build:mac:unsigned  # Apple Silicon build without a signing identity
npm run build:mac           # signed Apple Silicon build (requires Apple credentials)
npm run build:mac:intel     # Intel build
npm run build:mac:all       # build and verify both macOS architectures in parallel
```

Desktop development runs as **Operon Dev**, with its own database, browser profile,
and app state under `~/.operon-dev/`. It can run alongside the installed Operon;
its first launch starts with empty data and a separate cloud login. Set
`OPERON_HOME` to use another app-state directory without changing CLI logins.
The Dev window keeps its CDP endpoint at `http://127.0.0.1:9223`, so a
`chrome-devtools-mcp` configured in the installed app can debug it.

The Computer Use engine is fetched automatically by `npm run dev` when missing.
You can also fetch it explicitly; native addons are built separately:

```bash
npm run fetch:cua-driver     # the Computer Use engine (upstream release binary)
npm run build:native-addons  # native addons, including peer-auth
```

Native modules are built against Electron's ABI for the app and Node's for the
test runner. If a test fails to load one, run `npm run rebuild:native:node`;
before running the app again, `npm run rebuild:native`.

The web and mobile clients share one bundle:

```bash
npm run dev:web        # web client in development
npm run ios:sync       # build and sync into the iOS project
npm run android:sync   # build and sync into the Android project
```

Android builds require your own Firebase Android app configuration at
`android/app/google-services.json`, registered with the application ID in
`android/app/build.gradle` (`top.chatcode.operon.app` by default). The Google
Services task validates this file when packaging the app. Firebase configuration
and signing credentials stay local and are ignored by Git.

## Repository layout

```
src/                 Desktop and web UI (React). The web build is the same code.
server/              Local backend: agents, memory, tasks, channels, git, MCP.
                     Runs inside the Electron main process.
agent-runtime/       Provider implementations. One directory per agent.
packages/
  browser-use/       Browser control: the wire protocol, the in-app browser
                     backend, and the SDK the model drives it with.
  computer-use/      The operonrepl runtime: a persistent JS session with a
                     privileged surface, plus the Computer Use client.
  external-agent/    Delegate work to coding agents in background tabs.
  workflow/          JavaScript workflow orchestration.
  spec/              OperonSpec skill instructions.
  chrome-extension/  The extension that lets an agent drive your own Chrome.
electron/            Electron main process, and the only place that touches it.
native/
  computer-use/      Swift accessibility and input engine.
  peer-auth/         Code-signature verification for local socket peers.
broker/              Go relay between remote clients and paired machines.
tunnel-agent/        The on-machine peer of the broker.
web/                 Landing page and documentation site.
ios/ android/        Capacitor shells around the web bundle.
```

### How the remote path works

```
phone or browser  ->  broker (relay)  ->  tunnel-agent  ->  your desktop
```

The broker relays encrypted application content without the device content keys.
Agent execution stays on the desktop. See [Remote Access](https://operon.chatcode.top/docs/remote-access) for pairing
and connection details.

## Contributing

Issues and pull requests are welcome. A few things worth knowing before a larger
change:

- `tsc --noEmit` only covers `src`, `electron` and `shared`. For `server`,
  `agent-runtime` and `packages`, the tests are the type check that matters.
- Some suites drive a real headless Chrome and exclude each other through a
  cross-process lock. Run them with `npx vitest run packages/browser-use`.
- Browser and Computer Use protocol code includes comments explaining its
  constraints; read them before changing the surrounding implementation.
- `npm run test:e2e:ci` runs the Playwright suite with the fake runtime and an
  isolated test server. Tests that use real agents require separate setup.

Found a bug or have a feature request?
[Open an issue](https://github.com/Nickqiaoo/Operon/issues).

## Related repositories

| Component | What it does | License |
|---|---|---|
| [operon-agents](https://www.npmjs.com/package/operon-agents) | The agent framework Operon builds on | MIT |
| [operon-site-adapters](https://github.com/nickqiaoo/operon-site-adapters) | Site commands and agent instructions bundled from a pinned npm version | AGPL-3.0 |
| [operon-diff-worker](https://github.com/Nickqiaoo/operon-diff-worker) | Cloudflare Worker that renders diffs | Apache-2.0 |

## License

[AGPL-3.0](LICENSE).

If you run a modified Operon as a network service, the same licence requires you
to offer your users its source. Running it on your own machine, modified or not,
carries no such obligation.

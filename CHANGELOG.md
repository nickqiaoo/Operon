# Changelog

## [1.7.20] - 2027-01-01

### Added

- Added number-verified device pairing requests (`CPace`): signing in on a new phone, browser, or computer can ask for access directly with a 6-digit code and be approved from the desktop app or any already-paired device (with push notifications on phones).
- Added a native hold menu on iOS bot chat bubbles and steer messages to copy text or select a passage into the composer.

### Changed

- Reorganized Memory around facts and project-scoped preferences with tags, entity links, and Porter-stemmed full-text search, and added tag and project filters to **Settings › Memory**.
- Updated `cua-driver` to 0.91.1 and refined window selection on Windows to skip untitled shadow and overlay layers.
- Updated the iOS TestFlight build to 1.0.8 (184).

### Fixed

- Fixed message-list height measurements waiting for lazy-loaded markdown blocks and hid the redundant top loading pill on mobile.
- Lowered the web install prompt z-index so it does not cover dialog buttons during pairing and approvals.

## [1.7.19] - 2026-12-31

### Changed

- Redesigned Memory around single-sentence facts grouped on pages (including **About you** and nested folders), tracking fact change history across `memory_search`, `memory_history`, and `memory_write`.
- Upgraded local memory search with on-device embeddings and ONNX cross-encoder reranking, and updated **Settings › Memory** and **Settings › Embedding**.
- Reduced reconnect and bandwidth overhead for long replies and remote access by sending only unsettled steps when joining a running reply, streaming compact sub-agent outlines in workflow runs, and gzip-compressing remote E2EE responses.
- Faded overflowing panel and file preview tab titles instead of truncating with an ellipsis, and refined mobile sheet slide-and-hold gestures.
- Updated the iOS TestFlight build to 1.0.8 (183).

### Fixed

- Sliced chat history search scans across small batches so searching large histories does not block the server thread.
- Updated workspace diff stats incrementally when turns finish or stale rows return to focus, and throttled QR pairing camera scans to avoid per-frame canvas allocations.
- Fixed browser clicks that missed their target inside embedded frames from another site right after scrolling.

## [1.7.18] - 2026-12-30

### Changed

- Moved the chat environment picker and remote/SSH host indicator into the composer toolbar instead of a separate row above it (keeping the extra row only for draft chats, phones, and read-only views), and tightened spacing between steps and prose in replies.
- Unified iOS edge-swipe back navigation across pages (projects, bots, code review, diffs, sessions, and settings) so the current page slides away with your finger over the previous page without floating arrow indicators.
- Added a dedicated step-text color (`--step`) and improved text contrast across built-in themes, and aligned mobile PR reminder rows with the conversation row style.
- Updated the iOS TestFlight build to 1.0.8 (182).

### Fixed

- Prevented delayed state updates from overwriting resets when switching conversations, review scopes, or bot-editing forms (`useResettableState`), and fixed back-stack handling when navigating nested pull requests or boards on mobile.
- Softened the fade at the top and bottom of chats, so text no longer looks cut off under the tabs or above the composer.

## [1.7.17] - 2026-12-30

### Added

- Focus on phones now also surfaces your own open pull requests waiting on you (conflicts, requested changes, failed checks, or ready to merge).
- Added a "Create project from chat" action to a chat's sidebar menu, replacing the title bar's Project button and the dialog for adding an existing chat to a project.

### Changed

- Removed the Chat history button from the title bar; recent conversations and per-workspace history stay in the sidebar.
- Narrowed panel tabs so more tabs fit side by side.
- Updated the Computer Use engine (`cua-driver`) to 0.88.2, reading its structured refusal codes and finishing values in Linux Chromium fields when the driver stops early.
- Updated the iOS TestFlight build to 1.0.8 (181).

### Fixed

- Overdue scheduled messages in the queue now update as time passes while waiting for the current turn.
- Local pages and settings (bots, projects, tasks, channels, schedules, settings, and the canvas app) keep loading and saving even when the browser reports no network, and failed setting saves now report their error.

## [1.7.16] - 2026-12-29

### Changed

- Replaced the sidebar filter button with an All / Focus switch that carries the attention dot, and promoted Needs you, Working and Unread to top-level sections in Focus view.
- Running chats, agents and folded workspaces now show activity with a title shimmer instead of full-row sweeps or pulsing dots (keeping a static dot when reduced motion is enabled).
- Centered the Apps page in a two-column grid showing each plugin's description, with a Browse plugins link below.
- The Session panel now lists pull requests linked in the assistant's replies (excluding code blocks and tool output) instead of only detecting `gh pr create` calls.
- Updated the iOS TestFlight build to 1.0.8 (180).

## [1.7.15] - 2026-12-29

### Added

- Code Review on phones: read a pull request, go through its files one at a time, comment, submit a review and merge. It uses whichever of your computers is signed in to the GitHub CLI.
- Code Review now also lists recent and recently merged pull requests. You can hide sections and switch to a compact list.
- Right-click a conversation, repository, workspace, project or bot in the sidebar for its menu.

### Changed

- Pages on iPhone now fill the screen to its bottom edge, with the title bar, search and buttons floating over them as Liquid Glass.
- Comments on a task on iPhone use the same system text box as chats.
- The desktop app now uses your system font everywhere, and its lightest text is easier to read.
- Titles, tabs, dialogs, empty pages and status badges now look the same across the app.
- The desktop app starts faster and uses less memory, and long replies take less work to show while they stream.
- Conversations named after your first message are now cut between words.
- With no conversation open, the workspace now offers New chat and your recent conversations.
- When an agent you sent off comes back while the conversation is still working, its answer now shows as one line you can open.
- Reverting a single file in Review now asks first.
- The Session panel now lists only the pull requests its own conversation opened, not the branch's.

### Fixed

- Times such as "5m ago" now keep counting while they are on screen.
- A Board card drops its Blocked mark as soon as the task in its way is done.
- Loading older messages no longer moves you away from the end of a conversation.
- Refreshing Changes on phones now reloads the open file's diff too.
- Opening the Session panel in a chat no longer opens it in Code Review's AI window too.
- A bot's file on phones now opens in a sheet instead of under the title bar.
- After you flip a plugin's switch, its other buttons work again right away instead of staying gray for seconds.
- The result of an agent is no longer mistaken for your answer to a question in the chat.
- Unread dots in the sidebar now line up with the buttons above them.
- Hundreds of labels that stayed in English in the Chinese interface are now translated.

## [1.7.14] - 2026-12-28

### Added

- Code Review in the sidebar: read GitHub pull requests with their checks and discussion, comment on lines, submit a review and merge, and ask an agent to review one privately. It uses the GitHub CLI on your computer.
- Pull request links now open in Code Review. Hold ⌘ or Ctrl to open them in the browser.
- On a server without a window, `operon remote`, `operon node unpair` and `operon device list` / `remove` now cover what Settings › Remote does on a desktop.
- Settings › Appearance now lets you change the background, text and accent colors and the contrast of any theme, and copy or import a theme as text.
- The desktop app can use any installed font for the interface, and any installed monospaced font for code.
- Opening an image in a chat now lets you step through every image of that conversation with the arrows, not only the ones on the same row.
- The composer shows what is selected in an open artifact, such as a slide title or a paragraph, and clicking it shows exactly what will be sent.
- Apps such as Canvas Workflows and draw.io now open in the browser version and on iPad, beside a chat or from the Apps page. Open Artifacts still needs the desktop app.

### Changed

- Undo and Rewind now list the files first, so you can choose which ones to take back. Files that may be from another chat start unchecked.
- Whatever you ask or comment in an artifact now goes to the conversation beside it. From the Apps page it starts a new conversation with the artifact next to it.
- Files a plugin can open, such as draw.io diagrams, show that plugin's icon, and now open in it from outside your repositories too.
- draw.io files now save as you edit, without a title row or Save button above the canvas.
- The GitHub Dark, Monokai Classic and Ayu Mirage sidebars are now slightly lighter than the page, like every other dark theme.
- Markdown files opened from a chat reference with a line number now show the rendered document at that line instead of its source.
- The file list and file previews on iPhone now scroll under the top bar and to the bottom edge of the screen instead of being cut off.
- The Bots and Codex accounts lists on phones no longer have drag handles. Pin a bot from its "…" menu.
- Account and settings on phones now lists every setting directly, and AI Providers opens one provider at a time.
- Project, thread, schedule, webhook and dispatch forms on phones now slide up from the bottom.
- A task on phones shows its status, priority and assignee under the title.
- Pairing two machines with a code now lets your other machines open both right away. A machine where you turned access off stays closed, and adding a server does not open your computer to it.
- "Let other machines use this one" is now "Access from your other machines" and says what it allows and when you don't need it.
- Remote settings now sit under Machine, and say so when the selected machine has to be changed on that machine itself.
- The Tailscale section lists only computers with a direct address or a route you set, and tells computers of the same name apart.
- Every page on phones has the same title row and Back button, and buttons are easier to tap.
- Updated the Computer Use engine (cua-driver) to 0.87.0. Agents can take a screenshot at a window's full resolution when something is too small to read.
- Updated the iOS TestFlight build to 1.0.8 (176).

### Fixed

- When two chats work in the same folder, a reply's file list no longer counts files the other chat most likely changed.
- A file open in an app, such as a draw.io diagram, no longer covers the other tabs when you switch to them.
- Dragging the edge of the side panel no longer gets stuck when the pointer passes over an app.
- Messages sent from an artifact no longer disappear after Open Artifacts restarts or starts later than Operon.
- Sending all comments from an artifact now shows every one of them in the conversation, each with the place it is about, instead of only the first.
- Stopping a reply while Antigravity, Grok, Kimi, Cursor or Copilot is still starting now really stops it, so your next message no longer fails with "turn is already in progress".
- Diagrams and other plugin apps now appear in Antigravity conversations, including large ones.
- A question from Antigravity no longer shows up twice in the conversation.
- Computer Use on Windows and Linux now clicks, drags, scrolls and types reliably in apps behind your window, and gives your window back afterwards.
- Settings stay usable on this computer while its Broker connection is down.
- A plugin editor no longer shows an error or misses outside changes when its folder contains a socket.
- Opening a deleted file that belongs to a plugin now says the file is missing instead of showing the plugin's home page.
- Opening and closing the sidebar on iPad no longer stutters beside a long document, diff or conversation.
- Run, edit, delete, stop and remove buttons that only appeared on hover can now be reached on touch screens.
- Tapping a past run of a schedule on phones now opens its conversation.
- Tapping a notification on phones now opens its conversation right away, and a conversation outside any repository no longer closes when the repository list refreshes.
- A plugin with a single connection now has one switch instead of two that could disagree, and shows when it still needs you to sign in.
- Opening and closing the sidebar no longer stutters when it lists Antigravity conversations.

## [1.7.13] - 2026-12-24

### Added

- Navigate between parent conversations, child agents, workflow agents and teammates on mobile with an in-screen back stack that works across workspaces and machines.
- Added tree branch lines under project leads in the Project sidebar for agent rows.

### Changed

- Updated `operon-agents`, `operon-agents-peers` and `operon-code-mode` to `0.1.0-alpha.51`.
- Track team wake and spend budgets per team instead of across one shared fleet ledger, show interrupted teammate states, and preserve queued legacy team messages during startup reconciliation.
- App Creator model context now attaches only explicit item selections (`selectedId` / `selectedIds`) and clears when deselected or unmounted, keeping background list state out of the composer.
- Updated the iOS TestFlight build to 1.0.8 (170).

### Fixed

- Keep `AgentSend` gated alongside `Agent` and `Workflow` in delegation-restricted sessions.
- Reveal team member Open actions on phones and preserve active tab state when opening agent conversations from history or notifications.
- Ignored local `/operon-apps/` drafts in `.gitignore` and removed the sample `habit-tracker-197` draft from version control.

## [1.7.12] - 2026-12-24

### Added

- Use App Creator to build an app in chat, try it in a preview and install it across your workspaces.
- Agents can save the transcript of a YouTube video as a text file.
- A message sent while the agent is working can be withdrawn before it is read (Claude Code, OpenCode, Operon), or sent right away by interrupting the agent (Claude Code, Codex, OpenCode, Operon).
- Agents can tell Chrome, Edge, Brave and Opera apart when you ask for one of them.
- Agents wait when you click or type in the Mac app they are using, and stop when you press Esc in it.
- Agents get usage notes for Slack, Notion, Spotify, Music, Clock, Numbers and iPhone Mirroring before operating them.
- Board tasks can be dispatched to a conversation with any agent and model. The task follows it: in progress, needs input, needs review, with the reply posted on it.
- Pick an agent as a task's assignee, and choose the project it works for when you dispatch it.
- A project chat can split a task into sub-tasks and dispatch them after you confirm who runs each one.
- Threads of a project can ask each other questions, and see on the board who is doing what.
- Agents can set which tasks a new board task has to wait for.
- Projects have rules that every thread follows.
- See how much of your Claude, Codex, Antigravity and Grok quota is left at the top of Focus on mobile.

### Changed

- OperonSpec is now a skill (`/operon-spec`): several models design the change, you approve one design, and it becomes board tasks. Earlier specs stay readable.
- Text fields, dropdowns, search boxes and dialog forms share one look across the app, and the board's forms are easier to read.
- Board cards show their state next to the assignee, so every card keeps the same height.
- Agent and model provider icons show their brand colors on desktop and mobile.
- The send and stop buttons keep the same shape and icon when the voice button is on.
- Dispatching a task always asks which agent and model runs it.
- Choose the permission mode when dispatching a task or starting a thread. It starts on the agent's automatic mode, which only asks about risky steps.
- Projects run their threads with agents. Bots no longer take project work; threads they already have can continue.
- Project instructions only reach the project chat. Move anything every thread must follow to Rules.
- The project overview shows a task and its thread in one row.
- Bots now decide when to message you, and can send more than one message in a turn.
- Agents now read and operate web pages by numbered elements, the same way they operate Mac apps.
- Browser tabs an agent opened close when its turn ends, unless it marks them to keep.
- The Operon agent asks before running any shell command it does not fully recognize as safe.
- The Operon agent compacts a long conversation at about 400K tokens on models with a larger context window.
- Agents can paste into Mac apps and hold Shift or Command while clicking.
- Updated the Chrome extension to 0.1.2.
- Allowing an app for a conversation now survives restarting Operon.
- Prompts to open a site or read browsing history offer "Always allow".
- Agents follow one set of rules for when to ask first, in web pages and Mac apps alike. Routine messages you asked for no longer need a second confirmation.
- Claude Code, Codex, OpenCode and Qoder have the browser and app tools available from the first message.
- Computer Use releases a conversation's hold on Mac apps when the agent's turn ends.
- Browser and Computer Use steps show the site or app icon and a plain title, with the script behind "Show raw tool call". Approval prompts name the app or site.

### Fixed

- The Operon agent now reconnects to HTTP MCP servers after a connection drops or a session expires.
- New chats appear in Recent even when the first reply finishes immediately.
- Pressing Stop now also stops the clicks and typing an agent already had under way in apps and web pages.
- Project chats running on OpenCode can use the project's Board and thread tools.
- Links that open in a new tab now work in the in-app browser.
- Agents can download files in the in-app browser without a save dialog getting in the way.

## [1.7.11] - 2026-12-22

### Added

- Install Operon on Windows x64 with the NSIS installer or on Linux x64 with an AppImage or Debian package.
- Pair a phone with a computer by scanning its QR code, then discover and connect to it directly on the same local network without a relay.
- Discover Claude Code and Codex in a selected WSL distribution and use the existing CLI login from Windows.
- Adjust sliders, checkboxes and other controls inside interactive replies to explore results without sending another message.

### Changed

- Mobile message sharing opens the system share sheet. Desktop message actions now keep just the relevant conversation controls.
- Bot conversations and notifications show the sender's identity. Mobile mentions include icons for skills, plugins and files.
- On iOS, channels, tasks, files and diffs use native navigation. Conversation details open from the bottom, and channel replies and timestamps take up less space.
- The mobile Focus and Chats lists now share a layout. In Chats, a preview of the latest message appears below the title.
- Updated the iOS TestFlight build to 1.0.8 (166).

### Fixed

- Hid the conversation's scroll-to-bottom button while viewing Bot activity on iOS.
- Corrected the Android notification icon and improved iOS file search alignment and content visibility near the bottom of the screen.
- Fixed missing Intel dependencies in Mac builds and verified native modules against the target architecture before signing.

## [1.7.10] - 2026-12-21

### Added

- Added drag-and-drop account ordering and per-account or workspace automatic-switching toggles in Codex Accounts settings (`PUT /codex-accounts/order` and `PUT /codex-accounts/:id/rotation`), allowing selected accounts or workspaces to be kept in reserve for manual use.
- Persisted workspace subscription plans and added background plan probing for personal Codex workspaces so paid personal spaces become eligible for rotation while free personal spaces stay hidden.

### Changed

- Updated automatic Codex account rotation to try accounts strictly from top to bottom in the configured order instead of starting after the active account, moving off a newly excluded active account when another eligible slot is available.
- Replaced the Codex workspace `<select>` dropdown with an inline radio list showing each workspace's plan and aligned automatic-switching switches in Settings.

## [1.7.9] - 2026-12-21

### Added

- Support rendering inline Codex workspace HTML visualizations inside the sandboxed reply frame via `/fs/read-file`.
- Added an "Ask" action to the iOS text-selection menu on assistant replies to attach quoted passages as inline composer chips.

### Changed

- Allowed switching a Bot's adapter (`provider`) after creation, automatically handing over existing chats to the new adapter on their next turn and passing updated `developerInstructions` on Codex session resume.
- Bumped pinned `cua-driver-rs` dependency to `0.81.1` and improved mobile Markdown table first-column wrapping.
- Updated the iOS TestFlight build to `1.0.8 (163)`.

## [1.7.8] - 2026-12-19

### Added

- Support ACP form elicitations (`elicitation/create`) mapped to interactive `AskUserQuestion` questionnaires, including companion free-text "Other" responses.
- Automatically continue interrupted Codex conversations after account rotation on usage limit exhaustion, and group shared Claude/Codex subscriptions across machines via `quotaKey`.

### Changed

- Replaced the mobile `Board` tab with `Channels` (with native hash tab icons on iOS and Android) and moved task Board navigation into Focus and native title headers.
- Updated the account usage rail tooltip and popover to group identical subscriptions across machines and show associated machine names.
- Updated the iOS TestFlight build to `1.0.8 (162)`.

### Fixed

- Retired the opening request timeout once a remote E2EE delegation stream opens so long-running streams are not aborted prematurely.
- Skipped browser-origin auto-review on scheduled Bot worker elicitations, and aligned `ConversationLoading` padding with the desktop Session panel inset.

## [1.7.7] - 2026-12-18

### Added

- Open and pin channels directly in the desktop sidebar. Resize the space above Repositories and scroll each section independently. A New activity button takes you to unread messages or pending requests below the fold without marking them as read.
- Bot background tasks, channel threads, and project threads can share their parent’s working directory or start in a separate empty folder. Threads linked to a Git repository can also use a new worktree.

### Changed

- Manage bots in Bots and invite them to channels. Each bot has its own working directory for each channel, separate from its private conversations. Channels can also be created without a repository.
- Existing channel and project conversations that used a repository checkout keep their transcripts. Their next model session starts in the new working directory. Existing files, branches, and uncommitted changes stay in the original checkout.
- On phones, Chats remembers your choice of Dev chats or Channels. Search, pin, archive, and restore channels there. Board now focuses on tasks.
- Updated the iOS TestFlight build to `1.0.8 (160)`.

### Fixed

- On phones, channel links in bot details open the right conversation. Tap Reply to open a thread, then swipe back to the channel and again to the list.
- Local file links in Markdown replies now open when the model uses a `sandbox:` or `file://` URL.

## [1.7.6] - 2026-12-18

### Added

- Bypass permission mode for Antigravity, which automatically allows edits, commands, and MCP calls once. Existing chats keep their current permission mode.

### Changed

- Updated iOS build number to `158`.

### Fixed

- Bot replies that are only the silence marker stay hidden even when the model adds formatting or an extra character.
- Android back closes the frontmost sheet, dialog, or screen first instead of leaving the whole conversation.
- iPhone edge swipe returns correctly from worker threads and file previews, with live edge feedback.

## [1.7.5] - 2026-12-17

### Added

- Channel archiving and restore in the sidebar, client store, and server storage (`0041_channel_archive.sql`), keeping archived channels recoverable and `DELETE` backward-compatible.
- Drag-and-drop reordering and "Move to top" controls in the Bot directory, persisted independently from sidebar pins.
- Expanded `SiteAdapterBridge` capabilities (frame text reading, page-initiated download tracking, input/upload helpers, and network request capture) with one-time user confirmation for site writes (`confirm_site_write`).

### Changed

- Replaced the in-repo `packages/site-adapters` workspace package with the published `operon-site-adapters` (`0.3.0`) package, enabling site adapters and skills whenever either Browser Use or Chrome is enabled.
- Sent Bot pending-input desktop notifications only while the app window is in the background, relying on sidebar badges and the Bot input bar when focused.
- Rendered only the final completed reply text block in Bot home chat bubbles instead of intermediate commentary blocks between tool calls.
- Renamed Bot activity task labels from "Private chat" to "Background task" (`后台任务` in Simplified Chinese).
- Updated iOS project metadata to `1.0.8` (build `157`).

### Fixed

- Handled `Page.reload` natively on guest `WebContents` in the Electron Browser Use driver so in-app browser reloads do not reload the host window, and enforced HTTPS URL checks on page-initiated download grants.
- Validated `POST /api/ai/permission-response` payloads and prevented stale or rejected host-only approvals (`dispatch:` and `site-write:`) from falling through to provider queues.
- Aborted active `operonrepl` kernel execution signals when a context is disposed or an execution finishes.

## [1.7.4] - 2026-12-17

### Added

- Bot pending-input bar, live toast alerts, and background desktop notifications that jump directly to the approval, question, or dispatch prompt across Bot home chats, Focus, Inbox, and mobile, while respecting quiet hours and keeping prompt details off lock-screen notifications.
- Sidebar "Needs you" badges and counts on Bot rows (including pinned Bots and collapsed group headers) that lift Bots waiting on input or running tasks into view across local and remote machines.
- Bot avatars on Focus, Inbox, Mobile Focus, and macOS menu-bar tray notifications.
- `npm run electron:restore` command to fetch and verify the pinned Operon Electron runtime from R2 for macOS desktop development.

### Changed

- Deferred off-screen layout and painting for settled blocks in long Markdown replies and file previews after initial layout, keeping scroll position, heading jumps, in-page find, and text selection intact.
- Unified Bot notification routing and cleared expired worker input notifications when pending requests are cleared.
- Required the verified Operon Electron runtime on macOS desktop dev startup before Vite listens instead of silently falling back to upstream Electron.
- Expanded private Bot workers and Project root threads inline inside their owning Bot or Project view, sharing the owner's panels and terminals while scoping Browser Use tabs, MCP App panels, and composer actions to the visible thread.
- Defaulted new Project threads and local dispatches to the host Project's workspace or folder instead of selecting the first linked repository workspace.
- Replaced hardcoded Claude and Qoder MCP allowlists with session-scoped host approval rules (`mcpAutoApprove`) bound strictly to built-in Operon servers, and added host MCP approval support for ACP providers.

### Fixed

- Routed Focus, notification, and mobile navigation jumps for private Bot workers and Project root threads back to their owner while preserving saved workspaces for repository threads, and excluded side-chat streaming from repository sidebar indicators.

## [1.7.3] - 2026-12-17

### Fixed

- Kept typing in the chat composer separate from Browser Use clicks, keystrokes, and text input on macOS, including while composing text with an input method.
- Restored provider model lists after slow connections and saved agent session IDs earlier so interrupted conversations can resume.
- Improved Chrome native host reconnection and browser handoff.

### Changed

- Switched both Apple Silicon and Intel builds to Operon’s patched Electron 45.6.1.
- Released idle local embedding and reranking models sooner to reduce memory use.
- Updated bot avatars, activity indicators, and project navigation.
- Moved Gemini Live voice sessions to WebRTC and kept existing voice selections.

## [1.7.2] - 2026-12-16

### Added

- Per-turn Plan mode for Codex sessions, running planning turns in a read-only sandbox before switching back to the selected permissions and reasoning effort.
- Trusted machine device introductions for E2EE remote access, allowing an already-paired mobile device to pair automatically with allowed peer machines while respecting revocation and approval policies.
- Interactive context window popover on the desktop and native iOS chat composers showing used and available tokens.
- Mobile startup skeleton screen and native iOS composer model/effort picker sheet.

### Changed

- Reorganized chat composer controls around a compact plus menu, inline action badges, and updated thinking effort and mention overlays.
- Shared mobile tab configuration and Focus/Chats navigation state across the startup shell and main app.

### Fixed

- Preserved Codex reasoning effort in collaboration mode settings and tightened mobile composer, tab bar, and focus list updates.

## [1.7.1] - 2026-12-15

### Added

- Inline agent handoff and switch dialog in chat conversations, enabling seamless agent handoffs with status tracking.
- Improved multi-machine switcher and coordinator navigation on mobile screens.
- Strengthened push notification relay reliability across APNs and FCM broker endpoints.

### Changed

- Streamlined bot memory prompts and retired legacy assistant audit tables.
- Enhanced Claude streaming text builder with improved coordination tool handling.
- Optimized viewed chats reporter to synchronize inbox read status across devices.

### Fixed

- Fixed toolbar fitting and layout overflow in chat panel controls.
- Fixed bot presence and empty state handling in bot activity feeds.

## [1.7.0] - 2026-12-15

### Added

- Projects: turn any chat into a Project or add it to one, give it instructions and linked repositories, and run work in independent threads on any of your machines. The main conversation tracks progress, collects each thread's summary, file changes and PRs, and can hand follow-up work to a Task on the Board.
- Bots: create reusable roles with their own model, private chat, files, memory, scheduled tasks and activity, and use them in projects, channels or direct chats. Any Bot can act as a personal assistant with heartbeat checks and quiet hours.
- Connect a Bot to Slack or Telegram with a pairing code; private chats are isolated by default, and shared main conversation, workspaces, diffs and group chats are opt-in.
- Webhook triggers on Bots and Projects: a signed public URL can notify the main conversation or start an independent thread, with pause, resume and clear-queue controls.
- Dispatch confirmation form that lets you pick the Bot or Agent, model and reasoning effort per task, or skip parts, before work starts on a machine.
- Focus now gathers pending approvals, running work and unread replies across all your machines on desktop and mobile, with new Focus, Projects and Bots tabs on iOS and Android.

### Changed

- The standalone Assistant page and its dedicated runtime are replaced by Bots. On upgrade, a configured Assistant becomes a Bot with its name, model, memory and daily notes; old chats, activity, approvals and plans are not carried over.
- Channels, Board and Focus show work per machine, and chats are addressed directly instead of through agent bindings.

## [1.6.23] - 2026-12-14

### Added

- Live voice chat in desktop conversations: enable Voice chat in Settings, choose Gemini 4 Live, GPT-Live 1.1, or Qwen Live with your preferred voice, and talk in real time from any existing or draft chat while handing off, steering, or cancelling agent tasks mid-call.

### Changed

- Every agent provider — including Operon's built-in custom agent — keeps its own session history, so turns pass only the latest user message instead of rebuilding local compaction views.
- Hid the Apps entry from the sidebar outside the desktop app where native MCP App webviews are not available.
- Refreshed Antigravity account usage after a quota reset window passes even while idle, and kept the Gemini weekly pool on the usage ring instead of substituting Claude's.
- Swept the single-pool Grok usage ring counter-clockwise from the top to match the split provider rings, and treated an omitted usage percentage on an active Grok plan as 100% remaining.

### Fixed

- Folded away superseded mid-stream retry drafts in ACP and Antigravity turns so cut-off text and thoughts from retried steps do not remain in the reply or history.
- Preserved rendered Markdown previews on mobile when jumping to a file link with a line number, and removed the redundant Apps entry from the mobile More screen.

## [1.6.22] - 2026-12-12

### Changed

- On phones in concise mode, older chat history loads in batches sized to the height each page actually reveals, keeping a three-screen buffer with a top loading pill when scrolling reaches the edge; older rows measure their real height before deferring off-screen painting so iOS flings stay smooth.
- Softened the dark-mode composer shadow and aligned the sidebar footer's update icon with the usage rings.

### Fixed

- Timed out stream resume requests after 15 seconds without headers, replaced hung in-flight resumes on wake or manual Retry, and capped the foreground "Reconnecting…" banner at 30 seconds before offering Retry.
- Kept the next visible message anchored in place when loading earlier history folds away the top visible notice or round.
- Backed off failed older-history fetches instead of retrying on every scroll event.
- Kept the iOS system sign-in sheet's PKCE verifier bound to that attempt in memory and left nothing behind when the sheet is dismissed.
- Prevented the account usage arc from drawing a stray cap at 0% remaining, and kept compact tool approval titles on a single line.

## [1.6.21] - 2026-12-11

### Added

- Tool approvals offer the choices the agent itself offers: allow once, allow for the rest of the chat, or a lasting rule. Each lasting one says what it covers — `Bash(npm test *)`, `all file writes`, `curl -sI *` — and where the agent keeps it, such as `.claude/settings.local.json` or `~/.codex/rules/default.rules`. Claude Code, Codex, OpenCode, Copilot, Qoder, and ACP agents all report theirs.
- The bubble panels for Computer Use and browser prompts offer the same lasting allows, and say where they can be revoked.
- With the sidebar collapsed, a New chat button sits beside Back / Forward in the titlebar.
- The file tree marks changed files with `+28 -10` while the preview shows a diff, and reopens the folders that were open when the pane was last on screen.
- The preview header folds the folders into an ellipsis (`… / name.tsx`) and shows the full path on hover.

### Changed

- An approval card names the tool in its title ("Allow Bash?"), shows the whole command, and puts lasting allows before the primary Allow; while it waits on you, the card takes the warn tint in the trace.
- Every surface that answers an approval — the chat, the Inbox, Assistant activity, workflow runs, a child chat's card — offers the agent's own buttons.
- IM channels show the same options as buttons, with the rule a lasting allow adds; an agent that offers no "always" no longer gets one.
- Closing the sidebar hands its room to the right panel, so the chat column keeps the width the user gave it.
- Review diffs render straight from the patch and read a file's contents only when an unchanged region is expanded.
- The file preview and review diff render only the rows on screen, keeping long files smooth while the sidebar slides; Find searches the whole file, removed rows included, and jumps to them.
- Updated Claude Agent SDK to 0.3.341, the OpenCode client to 2.5.1, and Pierre's trees, diffs, and highlights — diffs now compute with Pierre's WebAssembly differ.
- Team spend fills against the cost ceiling, with its tokens shown beside it; only teammates' turns count, so your own conversations no longer use up the team's budget.
- Markdown keeps inline `<br>`, `<kbd>`, `<mark>` and similar tags as written and drops other raw HTML.

### Fixed

- Approving a tool once no longer leaves behind the agent's "don't ask again" rule; only a lasting allow saves one.
- A message you send while a background task or a monitor is running the turn lands in the reply where the agent read it, instead of appearing a second time as its own row.
- Expanding a folder in the workspace tree shows its loading state, and a folder that fails to load says so instead of staying empty.

## [1.6.20] - 2026-12-11

### Added

- Back and Forward across the whole app — titlebar buttons beside the sidebar, ⌘[ / ⌘], and a mouse's side buttons — sharing one history across pages, workspaces, and chats.
- A new-tab page in the right panel: type an address or a search, with suggestions from pages you have opened, or pick a tile to open that kind of tab. Whatever it opens takes the page's place.
- The sidebar toggle carries a dot while the sidebar is collapsed, amber when something waits on you and tinted when there is something unread.
- The Schedule page lists every scheduled task in one searchable table, and a task's page leads back to it.
- The Plugins page has its own Plugins, Skills, and Installed sections; Installed lists every plugin with an on/off switch, including those installed from your own sources.
- The Channels page keeps its channel list in a column beside the conversation.

### Changed

- The sidebar is one column — the app's destinations on top, the project tree below, Settings and account usage at the foot — and collapses away entirely instead of leaving an icon rail. Rows are named, so the tooltips are gone.
- The in-app browser toolbar is rebuilt: navigation shares one pill, each other control is a round chip, and the address sits centred without its scheme. A bare host opens over https (http for local addresses), and anything that is not an address becomes a web search.
- The machine switcher moved to the sidebar's foot and opens upward.
- The session panel's background tasks card sits directly under the context and usage cards, next to what the session is spending.

### Fixed

- File edits and writes made by the framework's built-in tools show their file and diff in chat, whether the tool names the path as `path`, `file_path`, or `filePath`.

## [1.6.19] - 2026-12-10

### Added

- Grok account quota in the usage rail and the session panel: the plan's remaining budget, when it resets, and on-demand spending.
- Grok's context breakdown, showing what the window is spent on — skills, AGENTS.md, tool definitions, messages — and when automatic compaction kicks in.

### Changed

- A Grok turn that is retrying a failed model request says which attempt it is on and why, instead of looking stuck.
- Updated Operon Agents to 0.1.0-alpha.46, whose Firecrawl provider calls Firecrawl's v2 API.

### Fixed

- Show what the agent actually reported when a Grok request fails, such as an exhausted usage balance, instead of a generic "Internal error".

## [1.6.18] - 2026-12-08

### Changed

- Open Artifacts is now built into Operon and available without installing a marketplace extension.
- Open Artifacts links in chat appear as compact links that open the artifact directly.
- Large source files render progressively in the workspace preview, and Find searches the entire file.

### Fixed

- Keep Open Artifacts views and requests in sync with the conversation they belong to.
- Include untracked files and their line counts in workspace changes and review.

## [1.6.17] - 2026-12-08

### Added

- Copy images from the desktop chat and image viewer using the context menu.
- Show compact previews for GitHub pull requests and issues and Linear issues in chat.

### Changed

- Refined the session panel, workspace change counts, and usage limit labels.
- Serve MCP Apps and framework extensions from the same marketplace domain.

### Fixed

- Keep installed apps visible while the marketplace loads or is unavailable.

## [1.6.16] - 2026-12-08

### Changed

- Updated Operon Agents to 0.1.0-alpha.45 and adopted its shared MCP Apps host for connections, app discovery, and input forms.

### Fixed

- Keep Open Artifacts bindings, comments, and "Ask Agent" requests in the conversation they belong to when multiple chats share the extension.
- Pass conversation context consistently through MCP App calls and the plugin gateway, including Canvas Workflows.

## [1.6.15] - 2026-12-07

### Added

- Open Artifacts app extension: slides, UI designs, whiteboards, spreadsheets, dashboards, docs, and animations, with artifact context chips, deep links into the editor, and "Ask Agent" hand-off from inside the app.
- App extensions can ship a `skills/` directory; the composer lists and injects those skills like any other plugin skill.
- Dispatched agent conversations show a link back to the parent conversation in the session panel, the header, and chat history, and a dispatched worktree can be deleted from the header.

### Changed

- The app extension market serves archives larger than 24 MiB from R2, and the desktop download accepts archives up to 128 MiB with a longer timeout.
- MCP Apps render with native app typography instead of the chat scale, and local stdio apps that declare `openai/ui.permissions.loopbackNetwork` may reach loopback services.
- Updated the bundled draw.io extension to 1.0.5.

## [1.6.14] - 2026-12-07

### Added

- Host MCP Apps (OpenAI MCP Extensions) inline in chat, in side-panel tabs, in file previews, and in the new Apps sidebar view, with Electron webview sandboxing and live tool-call streaming.
- Mention plugins, skills, and plugin resources directly from `@` in the chat composer, with chip context trays and Tab drill-down.
- Built-in Canvas Workflows MCP App with live editing and WebMCP tools, plus extension install/update support for apps like draw.io.

### Changed

- Unified Extensions into Plugins settings and replaced the standalone Workflow sidebar entry with Apps.
- Updated the workspace canvas chrome and unified skill icons across the composer, panels, and settings.

## [1.6.13] - 2026-12-04

### Changed

- Computer Use is about three times faster at clicking through an app, and sends the agent only what changed on screen.
- Agents control apps and browser tabs through one interface, and no longer have to read a skill before the first action.
- In Operon agent chats, a Bash command that reaches its time limit can continue in the background.

### Fixed

- Computer Use could act on an app's rearmost window when several were open.
- A browser tab stayed unreadable to the agent after a clicked link or submitted form opened another page.
- Opening or closing a side panel could shift the passage you were reading in a long chat.
- An automatic approval check could leave a tool waiting indefinitely. It now asks for confirmation when the check times out.

## [1.6.12] - 2026-12-03

### Added

- Move a running command, sub-agent, or program to the background in Operon agent chats.

### Fixed

- Machines that were offline when a new machine was paired now recognize it as soon as they reconnect.

## [1.6.11] - 2026-12-03

### Added

- Send a message to Grok or Antigravity while the agent is still responding.
- Show device-specific icons for connected machines as they report their device type.

### Changed

- Browse schedules and run history in a redesigned Schedules view on desktop and mobile.
- Show model and workspace icons in session details, and share Git change counts with the workspace sidebar.
- Refresh the product screenshots on the website.
- Edit the Assistant profile from its Profile tab.

### Fixed

- The Assistant's background checks and helpers report their results again when they run on OpenCode.
- The Assistant now decides and remembers itself what it has told you from background checks, so a check can no longer mark something as told before you have heard it.
- Keep schedule running indicators in sync when a run starts or finishes, including after switching to its chat.
- Keep ACP replies in sync when a message arrives near the end of a turn.

## [1.6.10] - 2026-12-03

### Changed

- Upgrade remote connections to stream uploads and responses independently. Update desktop, headless nodes, and remote clients together to keep remote access working.
- Refresh the workspace sidebar, Assistant, workflow canvas, schedules, and plugin settings, including their mobile layouts.

### Fixed

- Resume encrypted chat streams with a fresh request binding and reject expired signed requests.
- Preserve chat image attachments in history and load them securely on remote devices.
- Keep canvas changes and run results in sync while switching workflows.

## [1.6.9] - 2026-12-02

### Changed

- Run Antigravity through the installed `agy` CLI, with its Auto and Plan modes and full model list; no separate server download.

### Fixed

- Reconnect a conversation when its ACP agent process exits unexpectedly.
- Offer each model only the reasoning efforts it supports, including Antigravity and the Operon Agent.
- Run Codex at Max and Ultra when they are picked, instead of High.

## [1.6.8] - 2026-12-02

### Added

- Show Antigravity account usage and let you sign in or out of Google from provider settings.
- Offer optional Codex follow-up suggestions after replies.
- Configure Vertex AI with an API key and set up more cloud providers in Settings.

### Changed

- Improve ACP session events and permission prompts.
- Show Mac device icons in the workspace sidebar and improve navigation between local and remote projects.
- Update the Operon Agent runtime and bundled model catalog.

## [1.6.7] - 2026-12-01

### Changed

- Session panel rows show their state as an icon — running, done, failed, paused, needs you, stopped — instead of a coloured dot, and section headers say what needs attention with the total beside the section name.
- Use a gauge icon for the session panel toggle in the toolbar and on mobile.
- Open model, permission mode, and change-source lists in one native sheet on iOS and Android; pick the commit to review from the same sheet.
- Rework the mobile sheet's drag so it follows the finger, rubber-bands at its edges, expands when pulled up, and closes at the speed of the flick.

## [1.6.6] - 2026-11-30

### Changed

- Improve charts, diagrams, and other visual answers in chat, including links to related content.
- Show agent icons in chat search results.

### Fixed

- Keep retrying when a chat stream temporarily loses its connection.

## [1.6.5] - 2026-11-30

### Added

- Search across chat titles and messages from the sidebar or with Command+K.

### Changed

- Scroll continuously through PDFs, jump to outline entries, and find text in the preview.
- Improve the display of charts, diagrams, and other visual answers in chat.
- Edit provider configuration in Settings. Operon sessions now use built-in permission rules, and plugin discovery uses built-in marketplaces.

### Fixed

- Open chat history on the machine that owns the conversation and improve environment selection in existing chats.
- Keep user messages visible when they mention background-task markers.

## [1.6.4] - 2026-11-27

### Added

- Preview PDF documents, Word documents, and videos in the workspace browser.
- Stream file previews with byte-range support for large documents and videos.

## [1.6.3] - 2026-11-27

### Added

- Configure web search and page fetching for Operon agents in Settings.
- Pair a browser or mobile device and register a Git checkout from the headless node CLI.

### Changed

- Chat sessions retain their additional execution environments and reconnect them when resumed.
- Pick execution environments in existing chats on desktop and mobile.
- Update the Operon Agent framework to 0.1.0-alpha.39.

## [1.6.2] - 2026-11-26

### Added

- Use local and SSH execution environments in the same Operon chat.

### Fixed

- Workflows stop with an error when an agent's requested worktree cannot be created.
- Local coding agents can pick up CLI paths configured in the login shell.
- When no Codex account has quota, Operon shows the next reset time if known and explains how to continue.

## [1.6.1] - 2026-11-25

### Added

- Schedule a chat message for a specific time or for when your Codex quota resets.
- Manage multiple Codex accounts and switch accounts when a quota limit is reached.
- Connect paired machines and mobile devices directly over Tailscale.

### Changed

- Chat, remote agent, and workflow updates use a shared turn stream for progress and pending input.
- Settings use a more consistent layout across desktop and mobile.

### Fixed

- The iOS composer stays aligned after panels slide and lets you preview attached images before sending.

## [1.6.0] - 2026-11-25

### Added

- Start external agents on another connected machine and follow their conversations, status, and approval requests from Operon.
- Browse remote projects and workspaces, start and review chats on the machine that owns the workspace, and move a draft to another machine without losing what you typed.
- Pair machines and browsers with a code. Linux servers can join as headless nodes using the package attached to this release.
- Rename workspaces, manage agents from the Agents settings tab, and open chat images in an expanded viewer.

### Changed

- The mobile workspace picker groups workspaces by machine and keeps the current machine visible when you switch projects.

### Fixed

- Unreachable machines back off before retrying and reappear when they reconnect.
- Chats retain their machine and workspace when opened, and the composer stays hidden while an existing conversation loads.

## [1.5.39] - 2026-11-24

### Added

- Channel agents can create Taskboard tasks on request, and `#Task N` references show links to tasks in the channel's project.

### Changed

- Task descriptions can be selected and copied. Use Edit to make changes, then save or cancel them explicitly.
- The project sidebar updates when the server creates or removes a workspace.

### Fixed

- Opening a workspace restores task tabs only for tasks in progress.
- Channel agents no longer reuse a workspace from a task assignment or get pending reminders for messages they have already read in a tool response.

## [1.5.38] - 2026-11-23

### Added

- Channels and threads show unread replies and requests waiting for your input.
- Channel messages appear as soon as you send them. If sending fails, you can retry or discard the message.

### Changed

- Agent mentions use the same color as the agent's name in channel messages.
- Codex can apply model, reasoning, service tier, and approval reviewer changes during a running turn when the provider supports live updates.
- Channel agents receive shorter instructions on when to reply, open a thread, or update a task.

## [1.5.37] - 2026-11-23

### Added

- Channels show which agents are working on a reply.
- Screenshots returned by tools appear beside tool calls and in the gallery below the finished reply, even when the steps are collapsed.

### Changed

- When a channel thread already has an owner, other agents can see recent replies before deciding whether to pass along additional context.

### Fixed

- Channel chats stay at the latest message as images and threads finish loading if you were already at the bottom.

## [1.5.36] - 2026-11-23

### Added

- Channels support image attachments, named threads, and inline approvals and questions for agent sessions.
- New Taskboard tasks can generate a title from their description. Agent bindings can save a thinking level.
- Settings include controls for automatic updates of bundled provider CLIs.
- The iOS composer supports pasting images in conversations that accept attachments.

### Changed

- Channel agents receive more context about their peers and can manage threads through workspace chat tools.
- Previously protected Computer Use apps, including terminals and password managers, now follow the standard app approval rules.
- Claude Code, Qoder, and Codex sessions can use more built-in Operon MCP tools without individual approval prompts.

### Fixed

- Task notifications open the associated task on mobile.
- Touch scrolling works more reliably in file diffs.

## [1.5.35] - 2026-11-22

### Added

- GitHub pull request and issue links render as compact chips in Markdown.
- The Taskboard MCP tool returns long task details in numbered pages.

### Changed

- Task details link directly to their conversation and workspace, including tasks dispatched to a shared workspace.
- Channel messages and threads have a more consistent layout, and empty channels show an explicit Add agents button.

### Fixed

- Task conversations show their associated task even when it runs in a shared workspace.

## [1.5.34] - 2026-11-22

### Added

- Taskboard tasks can ask for input. Approvals and questions move the task to Needs Input, with an inbox notification and automatic return to In Progress when the agent resumes.
- Agents can propose subtasks for you to confirm or dismiss. Task comments support attachments, and task details show linked pull requests.
- When dispatching a task, choose whether to reuse the project workspace or create a dedicated one.

### Changed

- The sidebar account usage rings show more detail for each provider's limits.
- The web machine switcher is available from the project sidebar.

### Fixed

- Task chats are positioned under their parent tasks in the conversation tree.
- Chat history loading and message rendering handle more edge cases when a conversation updates.

## [1.5.33] - 2026-11-21

### Fixed

- Loading older chat history no longer replaces the newest page or leaves holes in the transcript: each page merges into the list as it is now, two scroll callbacks in one frame no longer fire two loads, and a page that lands after you switched chats is dropped.
- A follow-up sent mid-turn shows its images right where the agent read it, even before the steer's history row has synced to this window.

## [1.5.32] - 2026-11-21

### Changed

- Account quota left the top bar for the sidebar rail: one split ring per signed-in provider, its logo in the middle — the top arc is the 5-hour window, the bottom arc the week, each filled with what is left. Resting on an arc lifts it and reads its percentage; the rings stay quiet while there is headroom and take the composer badges' amber/red as the budget runs low.
- Help moved from the sidebar into Settings: a "Help & feedback" link pinned under the settings list.
- The bottom panel's tab strip drops its bottom line, so the strip and the terminal read as one surface.

### Fixed

- A failed usage read no longer drops the provider from the rail: the last good reading stays in place while the poll retries.
- Folding a workspace trims its chat list back to the preview, so unfolding starts short again instead of returning at full "Show more" length.
- Folding one workspace no longer re-renders every project in the tree.

## [1.5.31] - 2026-11-21

### Added

- The sidebar is now an always-visible icon rail plus a collapsible panel. The panel opens on workspace views and steps aside on Assistant, Board and Channels, where a toggle can still peek it open.
- Focus view in the sidebar panel: priorities first (waiting on you, unread replies, running, unread notices), then every conversation grouped by Today / Yesterday / Earlier, with Show more and Mark all read. The tray's inbox command opens it.
- The project tree lists recent chats under each workspace — agent icon, status dot, a shimmer while running, timestamp on hover — with a short preview that expands on demand. Chats dispatched to external agents nest under the chat that sent them, with completion counts, failure marks and diff stats.
- Phone: a New chat button inside a conversation opens the agent picker; you only leave the current chat once you pick one.

### Changed

- The standalone Inbox page is gone. Unread notices live in the sidebar's Focus view, and the phone inbox (web and the iOS/Android native sheets) shows the same priority rows: opening a row marks it read and it leaves the list, running chats can't be swiped away, and external-agent notices fold into their parent chat. Read notices are now kept for 7 days instead of 30.
- Workspaces an agent created for itself no longer sit at the top level of the project tree; they hang under the chat that dispatched them.
- Reopening a chat shows a loading state inside the panel instead of the thin progress bar at the top of the window.
- iPad: the active editor tab keeps its close button visible on touch devices.

### Fixed

- Switching the composer's mode persists right away, and reopening a chat restores the last-used mode and thinking effort — a still-loading model catalog no longer resets them to the provider defaults.
- iOS: after the system kills and reloads the web view, a stale native composer or scroll button no longer lingers over the new page; two active composers no longer fight over the native editor and make the input box disappear.
- The sidebar panel's open/close animation no longer jumps on heavy pages, and the page's left edge stays aligned when the rail collapses.
- Paging through workspace chat history no longer drops or repeats chats that share a timestamp.
- Marking a notice read removes it immediately instead of waiting for the server's reply.

## [1.5.30] - 2026-11-20

### Added

- Steer a running turn with attachments: images reach the agent as images, text files fold in as quoted context, and the queue shows attachment-only steers. An engine that can only steer text takes them as a follow-up instead, and the reply marks it.
- Concise mode (Settings → Appearance → Chat): a finished reply folds its thinking and tool calls behind one "Worked for 4m 47s" line, leaving only the final answer; a pending approval and published pages stay in view. Turn durations are stamped on the reply, so they read the same after a reload or on another device.
- Code font picker (Settings → Appearance): a short list of common programming fonts, showing only the ones this device actually has (Nerd Font installs included), applied to code blocks, inline code and diffs.
- Concise mode folds a run of background rounds — a release waiting on CI, a build, an upload, each waking the agent — behind one "N background events" line. While the run ends the conversation its last round stays in view; once you reply after it, the whole run folds.

### Changed

- iPad: the workbench runs to the screen's bottom edge so the sidebar's grey reaches it — no light band under the home indicator. Only controls pinned to the bottom edge clear the indicator, and they stop reserving room once the keyboard covers it.
- Short windows (iPad landscape, a squat desktop window): the sidebar's bottom tools fold into one row of icons and the project tree keeps a minimum height, taken from the Active list first.
- As the composer narrows, toolbar labels drop in steps — Fast/Goal, then mode, then thinking, then the model name — instead of ellipsizing the model name.
- The web machine badge stays inside the sidebar column it belongs to, truncating rather than overflowing it.
- Phone chat lists show the plain agent logo, without the wash and ring.

### Fixed

- File trees no longer shake at the end of the list on iOS/iPadOS: the review's changed-files tree gets the same no-bounce fix as the workspace file tree.
- Provider and model logos keep their size inside a squeezed toolbar button instead of scaling down.
- A background task that finishes while the agent is mid-turn now shows inside the reply, where the agent read it, instead of above the reply as if it had started the turn (and is no longer dropped from turns you started).
- The chat's turn navigator lists only your own messages, not background notices.
- A short conversation (for example one folded down to a few lines) loads its older history right away instead of waiting for a scroll that can't happen.

## [1.5.29] - 2026-11-20

### Changed

- Replies to automated events — a background task settling, a monitor notice, a workflow or spec result, a runtime steer — now hang off the notice on a thin rail instead of reading like an answer to you, and drop the copy/share row. Back-to-back automated rounds read as one timeline.
- Phone-style typography and layouts follow the phone shell rather than the window width: a narrow desktop window keeps desktop text and code sizes, heading scale and composer placement.

### Fixed

- iPad: resizing the app window no longer slides the page down and leaves a dark band above it — the web view stays flush with its container.

## [1.5.28] - 2026-11-20

### Added

- Operon runs natively on iPad: the full desktop workbench in wide windows and the phone-style tab shell in compact ones, with rotation, a keyboard-aware layout, push-notification deep links, and the chat's reading position preserved when the layout switches. Requires iOS 16.4 or later.
- The desktop window can shrink to 480px and stay usable: the right panel closes first and the sidebar collapses after it, the composer toolbar keeps to one row, pickers keep working as popovers, and tool approvals fit a compact single line. A narrow window no longer falls into the mobile sheet layout.

### Changed

- Chat replies, reasoning traces and file previews render on a new WASM-accelerated markdown engine, with a lightweight fallback for older WebViews. Code highlighting is faster and shares one theme across chat and diffs; mermaid diagrams get a rebuilt viewer with zoom, fullscreen and PNG/SVG export; wide tables scroll instead of overflowing; safe inline HTML in replies renders again.
- Permission modes read by color at a glance — green auto, purple plan, orange full access — without chevrons or colored borders.
- Operon's built-in agent follows the same standing rules as external agents — memory lookup, clickable file citations, visual replies and UI blocks — on new, restored and forked sessions, while background one-shot jobs keep their lean task-only prompts.

### Fixed

- A Codex apply_patch call shows the changes that were actually applied — added and deleted files included, as per-file diffs with line counts — instead of a raw JSON result, and the final result wins over the streamed input when they differ.
- The word-diff display preference now also applies to edit/write diffs shown inside chat.

## [1.5.27] - 2026-11-19

### Added

- Operon chats can run on another machine over SSH. Add an environment under Settings → Operon — host, user, a remote working directory, and a private key, the SSH agent or a password — test the connection, then pick it from the environment menu on a new chat's bar. The chat's tools read, edit and run on that machine; the choice is fixed by the first message, and reopening the chat reconnects. Passwords are kept in the system's secure storage, and a host key that OpenSSH's known hosts does not already trust is shown as a fingerprint to confirm before anything connects.
- The phone gets the environment menu too: a new Operon chat there can start on an SSH environment, and an established remote chat names its environment above the composer.

### Changed

- An SSH chat keeps its distance from the local workspace: no project or worktree picker, file mentions, annotation trays or side chats, and file references and images in replies stay plain text rather than opening files that exist only on the remote machine.

### Fixed

- A question from Operon's own runtime reaches the chat even when it arrives before the asking tool call's own stream event, and its multi-select options keep their checkboxes.
- While a question or an approval waits for you, the thread's status reads "Waiting for your input" instead of a spinner counting seconds as if the agent were still working.
- A mermaid diagram's action buttons align with its compact header.

## [1.5.26] - 2026-11-17

### Added

- Background sub-agents are no longer Claude Code's alone. Codex's spawned agents, OpenCode's `subagent` calls and Operon's own runtime's background `Agent` all show in the session panel as they start, work and end — long past the turn that spawned them. Each can be stopped, finished ones cleared, and its steps are read from the provider's own record of it, so a background agent's card has content even though its steps never reach the chat's messages.
- On OpenCode, the reply the parent agent writes on its own when a sub-agent's report comes in arrives in the chat as a turn of its own instead of being dropped; the next message you send waits for that reply to finish.

### Changed

- Update the bundled agent SDKs: Claude Agent SDK 0.3.326, Copilot SDK 1.0.34, OpenCode client 2.3.0, Qoder Agent SDK 1.0.59 and the ACP SDK 2.7. OpenCode session events now run through one shared stream that reconnects on a drop and stays open while a background sub-agent is still running.

### Fixed

- Closing the right panel no longer makes the session cards' column overshoot its width and spring back: the chat's padding and the panel animate on the same duration and curve.

## [1.5.25] - 2026-11-17

### Changed

- The assistant's memory keeps the conclusion, not the story: one fact per line, at most about 120 characters, with steps, figures and open questions left in the day note and the line pointing at it ("(days/YYYY-MM-DD.md)"). Updating a line rewrites it whole with today's date, sections stay in date order, and a line that is no longer true is dropped rather than kept as history. Nothing about the assistant itself — its runs, checks, tools or errors — goes into memory.md; how the user wants things done stays. "In progress" items name the next date to act on, and the background check follows that date. The wrap-up pass merges lines about the same thing, cuts long lines down to their conclusion and restores date order.
- A reply no longer carries "Remembered: …" chips when the assistant saves something to memory; the save is silent.

### Fixed

- The bare NO_REPLY marker never reaches the thread, whatever started the turn, and anything the user writes — even just "ok" — gets a real reply.
- The phone's file tree no longer shakes at its bottom edge: iOS's rubber-band bounce fought the virtualizer's scroll clamp, so the scroller no longer overscrolls.

## [1.5.24] - 2026-11-17

### Added

- The assistant's question reaches the user as a form in the thread — the same card Codex's own questions use — whichever agent it runs on (Claude Code's AskUserQuestion, Codex's `request_user_input`, Operon's own). The turn no longer waits for it: the agent is told the question is in front of the user and ends its turn, and the choice comes back as the next message.
- Its list tools take a page at a time and say which slice of how many they show, so a long history is read in full instead of the first rows: `list_tasks` filters by status (active, finished, all) and kind (helpers or coding agents) and shows what is running before what has finished, `board_list` lists a project's open tasks unless asked otherwise, `workspace_list` narrows to one project or to the workspaces with something running or waiting, and `workspace_overview` pages a workspace's conversations. A new `running_list` reads what is live in memory, so a conversation that has run for days is still found.
- On Operon's own runtime the assistant's own actions are the session's tools, run in process — no MCP server in the middle and no RunCode to call them through.

### Changed

- On Operon's own runtime the assistant's main session is not offered a shell or subagents (`Bash`, `Agent`, `Workflow`) and runs in auto mode, so it hands work to a helper or a coding agent instead of doing it itself; its prompt now says not to look into the project first — the coding agent finds that out.
- Update the bundled Operon agent runtime to `0.1.0-alpha.35`. A session can take tools away by name wherever they come from (`SessionConfig.disabledTools`), and a host can hand in its own tools to run in process beside the agent profile's (`bindings.extraTools`).
- Agent lists show each agent's logo without the coloured wash, which made a row read as acting; OperonSpec's mark is a document with a sparkle in its open corner.
- A background monitor's row in the session panel names what it watches for rather than the whole watch loop, keeps the radar mark and its kind, and shows the command underneath.

### Fixed

- An ACP agent that opens a browser sign-in — Antigravity's login once its stored credentials are rejected — is no longer killed by the model probe's timeout, which made the sign-in impossible to finish and opened a fresh login page on every refresh. The probe is kept alive for up to ten minutes and the provider's static models are used meanwhile; a failed probe now replays what the agent wrote to stderr.
- A node that reconnected to the other broker instance could flip its route back and forth, so about half the web requests landed on the dead connection and hung. The newest connection now owns the node's route, a leftover one drops itself within a heartbeat, and its teardown no longer deletes its successor's route; an uplink silent for three minutes with no batch in flight is dropped instead of ten.
- On the phone the file tree's last rows scroll clear of the floating tab bar instead of jittering at the bottom and staying under it.

## [1.5.23] - 2026-11-16

### Added

- A new chat's bar gets a project picker and, under "More settings", a New worktree switch and a branch — no branch name to make up. With the switch on, the chat's first message cuts a worktree from that branch, names it after the message (`operon/fix-login-timeout`, or `chat-…` when the message has no Latin words) and is sent from there; a draft that is never sent leaves no worktree behind, and if the worktree cannot be made the message stays in the composer. With it off, picking a branch checks it out where the chat runs.

### Changed

- New chat starts on the project's own checkout instead of in the worktree the previous chat made. The bar's menus open upward, clear of the composer.

### Fixed

- Archiving or cancelling a task — from the board, by its agent or from Linear — deletes its worktree and its workspace, so abandoned specs no longer pile up in the sidebar; the branch is kept. Bringing a spec back checks its worktree out again from that branch.

## [1.5.22] - 2026-11-16

### Added

- New chat: ⌘N and the sidebar's New chat entry open a blank chat in the current workspace on the agent you used last. Until the first message a bar above the composer switches its agent and moves it to another workspace — one already there, or a new worktree created on the spot — so all three are settled before anything starts running.
- A menu-bar icon on macOS shows the unread count, lists what needs you, and opens the inbox, the Assistant, a new chat or an update check. It reads the inbox from the app's own storage, so it stays current while the window is hidden.

### Changed

- On macOS the close button now hides the window instead of quitting: Operon keeps running in the menu bar and the dock, and a dock click or the menu-bar icon brings the window back with its tabs as they were.
- Steer — a follow-up while the model answers — appears only once there is something to send, and takes the filled send button's place while Stop steps back to outline, so the composer shows one primary action at a time. Its icon is a steer mark rather than a plain message bubble.

### Fixed

- On the phone, the last row of the file tree is no longer hidden behind the floating tab bar, and an open file preview gives it the full height, clear of the bottom safe area.

## [1.5.21] - 2026-11-14

### Added

- External agents can work in a workspace of their own. A conversation creates one in its project with `workspace_create` — a new branch in its own worktree, shown in the sidebar — and hands it to a run with `workspace_id`; the run's reply and result report say which branch and worktree hold the changes. A "Created workspace" line in the thread opens it.
- The Session panel gets an Agents card: the external agents this conversation started, the ones that need you on top, each opening its child conversation with its own model and mode. A child's approval request is answered right there — or from its card in the thread — with the request's own preview, so it is not approved blind; a question or a plan offers to open the child.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.34`. A workspace's MCP servers are told the workspace (MCP `roots`): a server that checks paths against roots (chrome-devtools-mcp saving a screenshot) accepts project paths instead of refusing them, and an stdio server with no `cwd` of its own starts in the workspace instead of inheriting the app's.
- A new external agent no longer opens a tab of its own — ten of them would bury the tabs you opened. Its row in the Agents card and its card in the thread open it on demand.
- A turn the agent starts on its own — woken by a finished background task or a teammate's report — asks for approvals and questions in the UI like any other turn, instead of parking where nothing shows or answers it.

### Fixed

- An external agent run nested in a Code Mode program shows its live status and opens its conversation: with the call's own output empty, its agent is found by what the call asked for.
- On the web and the phone, a reply stream cut by a network drop — typically the app coming back from background — shows "Reconnecting…" while it resumes with a short backoff, and offers Retry when it cannot recover, instead of a raw "Load failed" error.

## [1.5.20] - 2026-11-14

### Added

- Extension settings. An extension that declares settings in its manifest gets a Configure page in Settings → Extensions, built from its schema by one form: text, numbers, switches, enums, ordered lists, and model / permission-mode pickers. Saving checks every field and reloads the extension onto the new value without interrupting an open conversation; a saved value that no longer fits the extension as installed is listed and read as its default.
- Teams, under its own settings, shows what settings cannot: the teams running right now, what each has spent, and disbanding a team.
- A scheduled task created or changed in a conversation renders its editor inline — the same form the Schedule page uses, over the schedule server's MCP App — instead of a trace line that linked out to it.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.33`. Teammate types, budget and a teammate's prompt, title and model are the Teams extension's own settings and defaults; the app no longer keeps a `peers.json`, a Teams host service, or a name and description of its own for a known extension.
- Auto mode judges tool calls with Claude Code's latest rule set: a blocked call is refused with the reason sent back to the model instead of asking you, and you are asked only after repeated blocks. A new Monitor tool streams a command's output to the model as events while it runs.
- A finished background task reaches the model at its next step instead of waiting for the whole turn to end, and its notice carries the result — a sub-agent's final answer or a workflow's report — without a second fetch. Active sessions keep their cloud sandbox alive instead of letting it expire mid-conversation.
- A teammate's conversation appears the moment the teammate exists, at its session start, instead of a sweep picking it up a few seconds later; a session an extension creates gets the workspace's MCP servers and `config.toml` policy like any other.
- The sidebar's Active list, the Agent panel's task rows and the session panel keep their state through a right panel opening: the Session cards come back when it closes and it was the one that hid them.

### Fixed

- A conversation whose runtime session is not loaded — a chat reopened from history before its first message — no longer flashes its loading skeleton every few seconds while it polls, and keeps its last error on screen instead of blinking back to empty.
- Re-entering a conversation from the sidebar's Active list lands on its latest output, a running turn included, instead of an earlier position its tab still held.
- The built-in light and dark themes now reach charts, the schedule editor and other rendered HTML: row hover, tint, accent green and the scrollbar thumb are passed through instead of falling back to defaults.
- A cloned repository can no longer ship its own auto-approval allow rules for Auto mode: only your user-level settings are read.

## [1.5.19] - 2026-11-12

### Added

- The sidebar's Active list shows every conversation in play, across projects and workspaces, grouped as Needs you, Done, Running and Recent. A row opens the chat's tab wherever it is, including one closed earlier or driven from the phone.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.31`. A session stores its own setup and restores from it, and the workspace's MCP servers, plugins and `config.toml` policy are applied on every open.
- Teams keeps one roster, mailbox and budget per app process instead of one per workspace, and a teammate's seat on the roster survives a restore.
- The inbox keeps the history: its Done filter is gone, and a row that stops waiting on you leaves Needs you.
- Claude rate limits: a manual refresh wins over the number already shown, a weekly limit reset by hand is picked up instead of staying at 100%, and the per-model weekly window from response headers shares a row with the usage endpoint's.

### Fixed

- Answering a question sends only the answer, not the draft, attachments or context selected in the composer.
- Answering a question while the turn is still running works, and the question locks once answered.
- Opening a chat that is already open focuses its tab instead of opening a second one in the workspace a notification named.
- Approval rows leave Needs you once answered or the turn ends, and rows left over from before a restart are settled at startup.
- A follow-up sent during a running turn streams its own run in the same reply, which ends once both are done.
- Hand-entered model IDs stay in the picker when a provider's live list fails, and a provider's live list is reused for a minute instead of fetched on every catalog refresh.

## [1.5.18] - 2026-11-10

### Added

- Chat replies can render charts, metrics, flows, comparisons, and timelines inline as the response streams.

### Changed

- Memory writes with a matching page slug add directly to its timeline. Dated updates go on the timeline of the person, project, or other entity they concern. Existing event pages remain readable.

### Fixed

- Updating a memory page summary immediately after adding a fact no longer duplicates the timeline entry.

## [1.5.17] - 2026-11-10

### Added

- Choose a dedicated decision model to review tool calls in Auto mode.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.30` and apply AI provider settings changes without restarting the app.
- Assistant's background workers and heartbeat checks can report results without prompting for approval by default.

### Fixed

- In development, Electron waits for the previous process to exit before restarting after a rebuild.
- Restore signing and architecture checks for macOS release builds.

## [1.5.16] - 2026-11-10

### Added

- Choose a dedicated model to review tool calls in Auto mode for chats and Assistant.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.28`.
- Assistant shows when a scheduled run is in progress and records its outcome when it finishes.
- Reuse the searchable model picker across settings and hide file tabs when only one file is available.

### Fixed

- Heartbeat uses a dedicated reporting tool and distinguishes empty, incomplete, and failed checks.
- Assistant keeps routine background updates out of the transcript when there is nothing to report.
- Pressing Escape stops a reply while focus is in the chat transcript.
- Desktop Review follows the latest turn with changes and refreshes its diff on demand.

## [1.5.15] - 2026-11-10

### Changed

- Update the Claude Agent SDK to `0.3.321` for Claude Code sessions.

## [1.5.14] - 2026-11-09

### Added

- Workspace chats show the countdown and attempt number when Operon automatically retries a model request.
- Inbox approval cards show a preview of the tool arguments when available.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.27`, which accepts more MCP configuration formats and improves auto-approval compatibility with Mistral.

### Fixed

- Opening a workspace chat from an Inbox notification jumps to its newest message, even if the chat is already open.
- Operon approvals and questions include the tool arguments as soon as they appear, and Inbox approval cards refresh after a response.
- On desktop, the Assistant transcript and composer stay aligned when the scrollbar appears.

## [1.5.13] - 2026-11-09

### Added

- Hover over Projects or Inbox in the collapsed sidebar to preview the project tree or notifications. Open a notification from the preview to jump to its source.
- Press Escape in the chat composer to stop a running reply and keep your draft. If a composer menu is open, Escape closes it first.

### Changed

- Update the bundled Operon agent runtime to `0.1.0-alpha.26`.

### Fixed

- The desktop composer keeps focus after clicking Send, so you can immediately type a follow-up.
- The copy button is visible again in code block headers.

## [1.5.12] - 2026-11-09

### Added

- Set the thinking effort independently for Assistant's main, worker and background agents when the selected model supports it.

### Changed

- macOS builds reuse a checksum-verified Computer Use driver archive across architectures and retry downloads through both GitHub release endpoints.

### Fixed

- Operon's model picker refreshes after provider settings change or a custom provider is removed.
- Mistral Large 4 uses its default reasoning behavior when no effort is selected and offers Low, Medium and High when setting it explicitly.

## [1.5.11] - 2026-11-09

### Added

- Create board tasks from Assistant or a workspace chat, then choose an agent to dispatch the task directly from its card.
- Start an OperonSpec from Assistant, answer its questions, and follow its progress in the same conversation.
- Answer agent questions from inline forms with suggested options or a written reply.
- Run Operon Dev alongside the installed app with its own database, browser profile and cloud sign-in.
- Configure Mistral in AI Providers and use its models in Operon.
- Preview local images referenced in a completed workspace chat reply in a gallery below the message.

### Changed

- Follow-up messages can steer an active coding agent or queue for its next turn, depending on what the provider supports.
- Memory searches can filter by date range and page. New timeline entries can be saved independently of the page summary.
- Attachments begin uploading as soon as they are added to the composer, reducing the wait when sending.
- Computer Use and Browser Use use the `operonrepl` MCP server so they can coexist with Codex's built-in `node_repl`.

### Fixed

- Fenced code blocks in streaming replies update as their content changes, even when the fence stays on the same lines.
- Mobile chat keeps the latest messages in view when the keyboard opens and resumes following new replies after you scroll back to the bottom.
- Mobile composers dismiss the keyboard after sending and preserve the draft when a goal cannot start.
- Background replies report their final status so waiting callers can detect completion or failure.

## [1.5.10] - 2026-11-06

### Changed

- Desktop titlebars track the sidebar during its animation and keep content clear of the fixed sidebar toggle.
- Mobile layout updates its viewport and keyboard measurements only when they change.

### Fixed

- Streaming replies respect manual scrolling, even when a reply arrives during a scroll gesture.
- Chat keeps the current message in view as nearby messages resize and removes the extra scroll space after readers move away from a completed short reply.

## [1.5.9] - 2026-11-05

### Changed

- The review toolbar removes its bottom divider to match the file browser.
- Project, grouping and task filter controls use borderless buttons with subtle hover and open backgrounds.
- The task list and board switch removes its outer border and selected-state shadow while keeping the selected view highlighted.

## [1.5.8] - 2026-11-05

### Added

- The collapsed sidebar becomes an icon rail: every destination stays one click away, Projects opens the project tree in a popover, and a downloaded update shows above the bottom buttons.
- The review toolbar adds word wrap, word-level diff and refresh buttons; wrap and word-level diff are remembered.
- Theme presets include GitHub Dark, Monokai Classic, Ayu Light and Ayu Mirage, with matching file-preview and diff colors.

### Changed

- The sidebar toggle and the panel toggles stay fixed at the window corners while panels open and close; the right panel's maximize button sits next to them.
- With the sidebar collapsed, the titlebar runs as one band across the window.

### Fixed

- Opening and closing the sidebar animates smoothly instead of stalling and jumping to the end, and titlebar text follows the sidebar edge.
- File previews and diffs follow the selected theme, including syntax highlighting, line numbers, change markers and file headers; switching presets updates existing highlights without re-tokenizing the file.

## [1.5.7] - 2026-11-04

### Added

- Memory timeline entries record what was learned, the supporting evidence and the source conversation; evidence is visible in memory settings.
- The landing site showcases site adapters with interactive examples and illustrates how desktop, browser and mobile access connect through the broker.

### Changed

- Memory extraction focuses on durable user facts and standing preferences, preserves conversation context and distinguishes repeated chunk context from new content.
- Memory maintenance counts actual timeline writes and removes unused token and merge counters from run history.
- The web sign-in page uses a centered layout with a compact connection diagram and setup guide.
- Landing page copy and social sharing artwork are refreshed.
- Command palette search fields use softer borders and a flat background.

### Fixed

- Memory extraction preserves source message positions when skipping empty or system messages and considers seven days of conversations to avoid missing chats between daily runs.
- Memory maintenance isolates background sessions from project instructions, prevents overlapping runs, closes interrupted runs on startup and reports providers without memory MCP support.
- Antigravity sessions receive their configured MCP tools.
- Selecting a model closes the model selector dialog.

## [1.5.6] - 2026-11-04

### Added

- Claude Code suggests the next prompt after a reply; press Tab or Right Arrow in an empty desktop composer to use it.
- Claude Code settings include switches for prompt suggestions and auto memory.
- The landing site supports English and Chinese, follows the browser's preferred language and remembers manual language choices.

### Changed

- The composer uses a slider for thinking effort and a menu for mode selection.
- Streaming replies are saved incrementally, writing only changed message parts, and replay buffers compact long turns to reduce memory use.
- Provider icons are refreshed across desktop, iOS and Android.
- The follow-up action uses a compact icon button.

### Fixed

- Chat history updates messages by id, avoiding revision conflicts and duplicate messages during approvals and follow-ups.
- Follow-up messages stay ahead of the reply being streamed, and memory extraction waits for running replies to finish.
- Composer option popovers stay open when interacting with their controls.

## [1.5.5] - 2026-11-03

### Added

- The mobile image viewer supports pinch zoom, double-tap zoom, tap-to-toggle controls and drag-down dismissal.

### Changed

- Codex conversations, account usage queries and model and skill discovery share one app-server connection per host.
- Workspaces with streaming replies show an activity animation even when they are not selected.
- Opening the right panel collapses the session panel to keep the conversation readable.

### Fixed

- Chat drafts retain text, attachments and selected skills when switching workspaces, and previously applied prompts no longer overwrite edited drafts.
- Codex image attachments use the correct app-server protocol field.
- Codex account limits appear in new chats, share the top bar's cache and refresh after a reply finishes.
- Full-screen mobile image previews hide native navigation and composer controls.
- Remote connections request pairing again when the stored encryption key is no longer valid.

## [1.5.4] - 2026-11-03

### Changed

- Messages sent while a reply is streaming look like any other message.
- Spec tasks show their running state on the stage badge, and the mobile task list shows the badge under the title.

### Fixed

- Switching back to a chat with the session panel open no longer slides the conversation over again.
- iOS tab titles update when the app language changes.

## [1.5.3] - 2026-11-03

### Added

- The Claude Code session panel lists its tasks (shell commands, sub-agents, workflows, monitors) with live output, stop and clear-finished actions.

### Changed

- Times show in 24-hour format.

### Fixed

- Answering an approval or steering a running chat no longer hangs while several live panels are open.
- Scrolling up while a reply streams is no longer pulled back to the bottom, and the scroll-to-bottom button shows reliably.
- Sideways swipes, scrolling inside code blocks and typing in fields no longer stop a chat from following new output.
- Jumping to a turn, loading older history and returning to a phone tab keep the message you were reading in place.

## [1.5.2] - 2026-11-02

### Added

- Cited files open in a bottom sheet on mobile.
- Read tool calls show the images they inspected at full size when their details are opened.
- The mobile Changes tab can switch between uncommitted changes and a recent commit, with added and removed line counts on file rows.

### Changed

- Mobile conversations use 17px reading text, more spacing, and horizontally scrollable code lines.
- Compact mobile inputs place the attachment button on the left and use updated spacing and styling.
- Android 1.0.6 refreshes launcher and provider icons and adds a monochrome launcher icon.
- Mobile project and workspace pickers use muted icons, and the inbox bell appears only on the Chats tab.

### Fixed

- Android inputs follow the resized WebView when the keyboard opens, avoiding a second keyboard offset.
- Desktop file image URLs include the API token so image previews load with authentication enabled.
- Mobile diff review controls no longer overlap the refresh action.
- iOS follows system appearance changes without pinning the WebView to its previous theme.
- The mobile new-chat picker reuses cached providers while refreshing them in the background.

### Security

- Interactive HTML previews restrict remote resources to approved CDNs and local images to the workspace and temporary directories, including checks on symlink targets.
- Preview links and images require user activation before opening through the host, and previews can no longer forward keyboard shortcuts to the app.

## [1.5.1] - 2026-11-02

### Changed

- The iOS composer uses a smaller capsule when idle and shows image attachments as removable thumbnails.
- Edit and Write tool rows show added and removed line counts, with duplicate file headers removed from their diff previews.
- Assistant instructions are shorter and require choosing a coding agent and model in the current conversation.

### Fixed

- Conversations keep following streamed replies after downward trackpad momentum, sideways scrolling or input that does not move the transcript.
- Expanding tool details in a short new turn preserves its position at the top of the conversation.

## [1.5.0] - 2026-11-01

### Added

- The iOS composer gives text its own row when focused, with an options menu for model, thinking and mode. Skills and commands chosen from the `/` list appear as inline chips, and suggestions open in a panel above the input.

### Changed

- Relative times, durations and file sizes use one format across the app and follow the UI language.
- Pages opened from another full-screen page, such as Plugins opened from Settings, stack on top, and Back returns to the previous page.

### Fixed

- Failed mobile sign-ins show an error instead of leaving the login page waiting.
- Sending a message no longer makes the conversation jump for a frame. Collapsed tool groups stay closed while slower parallel calls finish.
- Switching projects, channels or conversations no longer shows stale data from the previous one on the Board, in Channels, in the session panel or on the workflow canvas.
- Opening a workflow no longer marks it as edited or saves it.
- Settings, providers, plugins and schedules refresh everywhere after a change and no longer send duplicate requests.
- Removing a row from environment variables or workflow lists, conditions and loop variables no longer moves values into the wrong rows.
- Jumping to a line in a large file preview no longer fails silently.
- Touch screens no longer leave a hover tint on file tree rows, and mobile diff and file headers show only the back arrow.

## [1.4.22] - 2026-10-30

### Added

- iOS conversations use native Liquid Glass input bars with attachments, model settings, command suggestions and Skill chips, plus a native scroll-to-bottom button.

### Changed

- Mobile usage analytics and account deletion move into a Privacy & account page, with a single-line analytics switch and separate explanatory text.
- Native input controls share the app's purple accent in light and dark mode.
- The Spec Changes view hides the redundant Open workspace action.

### Fixed

- Opening the mobile keyboard resizes the chat viewport so the newest messages stay above the input bar. Input text and action icons align consistently.
- Native input preserves drafts after failed sends and submits the latest text without waiting for draft synchronization. Sending no longer dismisses the keyboard or clears text entered while a submission is pending.
- Reading earlier messages stays stable while history loads or deferred rows resize; explicit jumps and new-turn anchors no longer compete with reading-position preservation.
- Workspace history includes Spec and workflow agent conversations with the correct agent behavior, while global history continues to exclude workflow agents and temporary side chats.

## [1.4.21] - 2026-10-29

### Changed

- Refreshed the conversation layout and message controls, with a compact Goal banner that shows progress and pause, resume and clear actions.
- Spec links in the chat bar keep their status and progress visible beside long titles.

### Fixed

- Assistant messages and approvals show unread reminders on the Assistant entry on desktop and mobile, instead of the Inbox. Marking the Inbox read leaves assistant notifications unread.
- New and updated Specs appear in project navigation without opening the Board, including active Specs without a workspace. Repeated task updates no longer redraw unchanged project rows.
- Codex goals restore their persisted state, update progress reliably, and pause or clear without stale updates bringing them back. Autonomous turns honor the selected reasoning effort and no longer stop at an arbitrary 50-turn limit.
- Sending a message while reading earlier replies preserves the reading position; resizing the conversation and selecting text also keep scroll anchors stable.
- Assistant replies retain their identity through approval continuations, and OpenCode question forms attach to the correct tool call.

## [1.4.20] - 2026-10-29

### Changed

- Older chat messages load earlier and render gradually to keep scrolling responsive in long conversations.
- Chat tabs and file previews avoid unnecessary re-renders when sending messages, updating tab details or editing comments in another file.
- New-tab and conversation menus use consistent hover highlights.
- Starting or finishing a reply no longer redraws the sidebar, tab bar and the rest of the window.
- Streaming replies update the chat once per chunk and leave the open Session panel alone.

### Fixed

- Scrolling up during a streaming reply no longer pulls the conversation back to the bottom.
- Finishing a reply no longer rebuilds its Markdown and code blocks, avoiding a pause at the end of long responses.
- Streaming replies use the AI SDK's current throttling option to limit unnecessary updates.
- Scrolling up right after reaching the bottom of a conversation now moves on the first try.

## [1.4.19] - 2026-10-28

### Fixed

- Interactive pages from Claude show up in the conversation instead of staying folded into the tool calls.
- Opening the left sidebar no longer makes the right panel jump past the window edge and back.

## [1.4.18] - 2026-10-28

### Added

- Agents can show interactive pages — diagrams, charts, explainers — right in the conversation; collapse one when you're done, save it as HTML, or open it full screen on desktop.

### Changed

- Side panels and the project sidebar keep their contents when closed, so reopening a large file or a tab no longer reloads it.

### Fixed

- Images and other attachments load again in the mobile and web apps.
- Expanding a card near the end of a conversation keeps your place instead of jumping to the bottom.
- Sidebar +N / -N counts skip archived tasks and workspaces whose folder was removed.

## [1.4.17] - 2026-10-28

### Changed

- Claude sessions, initialization and usage queries identify as Operon, overriding inherited SDK entrypoint labels as a workaround for reported subscription metering differences.

### Fixed

- Dual-architecture Mac builds restore native binaries for the local machine on completion, failure or interruption, so the Intel build no longer leaves ARM development using incompatible modules.
- Development startup rebuilds Vite's dependency cache to avoid stale code-highlighting chunks when opening file previews.

## [1.4.16] - 2026-10-28

### Added

- The assistant can run on Qoder.
- Each workspace in the sidebar shows its uncommitted +N / -N line counts.

### Changed

- Menus, popovers and dialogs open with a short animation; a menu closes at once when you pick an item.
- Code blocks in replies use a built-in copy button that sits level with the language label.
- The theme pickers in Settings → Appearance and the model picker support keyboard navigation and search like the other menus.
- On phones, bottom sheets no longer pop up the keyboard until you tap a field, and return focus when closed.

### Fixed

- The assistant's notifications are no longer marked read while its page is hidden behind another view.

## [1.4.15] - 2026-10-27

### Added

- Qoder is now a coding agent: install its CLI and sign in, then start a Qoder chat from the New Chat menu.

### Changed

- The New Chat menu lists agents in a new order: Claude Code, Codex, OpenCode, Operon, Antigravity, Grok, Cursor, Copilot, Kimi, Qoder.
- Claude chats can switch to Bypass mode mid-conversation, not just before the first message.
- Publishing a task to Linear also publishes its subtasks as sub-issues, and subtasks added later follow automatically.

### Fixed

- A long workspace name in the top bar no longer pushes the usage bar out of view.
- Restoring an archived task also restores the subtasks that were archived with it.
- In the task list, spec badges and labels sit next to the timestamp instead of floating mid-row, and finished specs no longer show a badge.

## [1.4.14] - 2026-10-26

### Changed

- Selected tabs in the side panel and the open-files strip show a plain highlight instead of a raised outline.
- A turn's change card notes when another chat was editing the same workspace at the time, since some of the listed changes may be from it.
- File references in replies can point to files outside the current workspace, and open in that file's own folder.
- The file browser shows the open file's path again, and its toolbar and Review's line up with the chat tabs.

### Fixed

- The assistant's heartbeat no longer piles up repeated "Already told" sections, and no longer reports that something has ended unless the checklist asks for it.
- The assistant keeps scripts, downloads and other working files out of the outputs folder, leaving only finished deliverables there.
- A comparison base that no longer exists falls back to the default, so the diff toggle doesn't disappear.
- The running animation in the sidebar shows only on the selected workspace and stays inside its row.

## [1.4.13] - 2026-10-26

### Fixed

- Opening a task shows its title and loading state immediately, with an error message if loading fails. Closing the page or switching tasks ignores late responses.
- On iOS, the native top bar no longer covers the back button when opening task details or file diffs.
- Codex assistant sessions approve Operon's own MCP tools under the host's policy, avoiding rejected heartbeat reports while leaving other servers' approval settings unchanged.

## [1.4.12] - 2026-10-26

### Changed

- Context and quota usage moved from the pills above the composer into the Session panel, which phones now open from the conversation's top bar.
- The Session panel shows the current branch, working directory, model and effort.

### Fixed

- Installed plugins no longer lose their skills and MCP servers after the marketplace refreshes.
- The top bar's buttons are evenly spaced.
- Codex usage in the top bar no longer shows 100% when only 1% is used.

## [1.4.11] - 2026-10-26

### Changed

- OperonSpec has its own icon, and the assistant's Soul and Memory cards have new artwork.

### Fixed

- Spec sessions whose worktree has been removed are read-only and no longer show another workspace's branch.
- On iOS, the More tab no longer covers the back button of the pages it opens.
- The Cursor logo is no longer larger than other provider icons.

## [1.4.10] - 2026-10-23

### Changed

- The sidebar separates Workspaces and Specs. Specs open a dedicated page with Overview, Discussion, Sessions and Changes; Board entries keep their task detail view.
- Discussion opens the conversation that created the Spec, while Sessions supports continuing agent conversations with the normal chat, file and diff tools.
- Spec sessions are grouped by phase, show provider avatars and label the coordinating conversation as Coordinator.
- On mobile, open Specs from the project picker, switch conversations from the title and return to the session list. iOS and Android use the native back button and conversation title.

### Fixed

- Discussion drafts survive switching between Spec sections and conversations.
- Spec chats, file reviews and annotations use their own workspace context, including conversations whose execution workspaces have been removed.
- Hidden conversations no longer consume annotation requests or clear unread state, and switching Specs does not show the previous Spec's response.

## [1.4.9] - 2026-10-23

### Changed

- ACP agents use their advertised model, mode and reasoning effort options, with support for switching them during a chat.
- Kimi discovers available settings when starting a session; Grok reads each model's supported reasoning effort levels.

### Fixed

- The reasoning effort picker updates when the model changes and clears options the agent no longer offers.
- ACP sessions apply the selected reasoning effort before the first prompt and report unsupported values instead of silently ignoring them.

## [1.4.8] - 2026-10-22

### Changed

- OpenCode runs on version 2. Pick a thinking level, attach files, switch models during a chat, and see how much context is in use. Its commands show up in the slash menu.
- OperonSpec starts only when you run /operon-spec or ask for it.
- On the phone, the project picker lists Specs. Choosing one opens that Spec's conversations on Chats.

### Fixed

- A long Spec title on iPhone no longer hides the project switcher and the inbox button in the overflow menu.
- Slash commands that share a prefix, such as MCP prompts, stay separate entries.

## [1.4.7] - 2026-10-22

### Added

- OperonSpec: take a change through grounding, competing designs, approval, implementation and review, with a coordinator for work that needs a decision.
- Use a Spec's chat as its entry point, switch the agents assigned to its roles, and inspect each stage and agent call in the workflow view.
- Open the conversations behind a Spec or workflow, including ticket chats after their workspaces have been removed.
- The board shows each task's running state, provider and assignee as they change.

### Changed

- Projects fold independently in the sidebar; a Spec groups its chat, coordinator and tickets in one folder.
- Spec documents remain available as saved snapshots after completion; execution files are removed before the change lands.
- Archiving a task also archives its descendants, and archived Specs stay out of the sidebar.
- Provider labels, Spec controls, Markdown headings and mobile layouts have a more consistent appearance.

### Fixed

- Messages sent during a running turn show where the agent consumed them, with clearer delivery state and support for changing Claude Code settings without restarting the session.
- File references open against the conversation's original directory instead of the currently selected workspace.
- Spec sign-off checks that the reviewed design is still current and preserves the full default-branch name during integration.
- Workflow sub-agents keep their own conversations without inheriting app-only MCP servers.
- Operon Code Mode reads structured MCP results and calls tools whose names contain a hyphen.
- The model picker's search takes focus when it opens, and the assistant shows as working during its own turn.

## [1.4.6] - 2026-10-19

### Changed

- The assistant, inbox, board and channels stay as you left them when you switch away and back.

### Fixed

- The plugin page no longer stalls on its first open of the day.
- Quitting from the Dock no longer leaves Operon "running in the background".

## [1.4.5] - 2026-10-19

### Added

- Copy the full image from its preview with the copy button or ⌘C / Ctrl+C.

### Changed

- Image previews open in a large viewer with zoom, drag to pan, actual size and fit-to-window controls, before and after sending.

### Fixed

- Image attachments now reach Codex, ACP agents (including Grok), Claude Code and OpenCode instead of being skipped during message conversion.
- Release publishing retries failed updates to the download page's version instead of stopping at the first failure.

## [1.4.4] - 2026-10-19

### Added

- Models that can't load tools on demand no longer get every MCP tool up front: they reach them through a short program, so plugins no longer fill the context (Operon and OpenCode).
- A program's tool calls show inside its card; agent, schedule and task cards and approvals stay in sight.

### Fixed

- The context panel counts what is actually sent to the model.
- Workspace mode no longer asks for approval for commands that discard errors with `2>/dev/null`.
- OpenCode: the summary written when a conversation is compacted no longer shows up in the reply.

## [1.4.3] - 2026-10-19

### Added

- The board, channels and workflows show every project at once, with a project filter.
- The assistant's messages and permission requests show up in the inbox and as phone notifications.
- The file preview marks what changed against a base you pick, with next / previous change.
- The file tree flags changed files and the folders that hold them.
- Search every file in a workspace with fuzzy matching, including folders you haven't opened.

### Changed

- A message sent while the agent is working appears in its reply where the agent read it.
- "Open with…" moved from the top bar into the file preview's toolbar.
- The file and review toolbars have a new look.
- The workspace file filter stays in place when switching tabs, panes or apps.
- Phone: each screen has its own header, and the message box floats over the conversation.
- The inbox follows the app's language.
- Hover, status and line-count colours are consistent across the app, and settings pages share one layout.

### Fixed

- A web tab left open across an update reloads itself instead of breaking.
- Review: the branch view no longer comes up empty when the remote's default branch shares no history with yours.
- Review: filtering changed files now narrows the tree.
- Closing a toolbar menu with the mouse no longer leaves a focus ring on its button.
- Development: restarting the desktop app no longer intermittently opens a blank window.
- The file preview no longer stays squeezed after switching pages or resizing the window; previously saved narrow panel widths are repaired.

## [1.4.2] - 2026-10-16

### Added

- Vercel AI Gateway as a model provider.
- Add your own model provider: any endpoint that speaks OpenAI Chat Completions, OpenAI Responses or Anthropic Messages.
- Assistant: a Files tab with the plans, reports and documents it made for you; files open in a preview beside the chat.

### Changed

- The chat's session panel opens from the top bar, in a column beside the conversation.
- iOS: new tab bar icons, and the assistant's top bar shows its name.

### Fixed

- A task dispatched from the board shows its replies and approvals in its chat, and opens as a tab when you enter its workspace.
- Picking a model in a Cursor or Antigravity chat now takes effect.
- An external agent's card no longer folds into "Ran N commands".
- Assistant: no longer replies twice in one turn.
- Assistant: steps that need you, like logging in, open in your own Chrome.
- Assistant: sending a message scrolls to it, and the conversation stays at the bottom when the phone keyboard opens.
- Phone: live updates resume as soon as you come back to the app, and it reopens on the tab you left.
- Assistant: opens much faster, especially on the phone.

## [1.4.1] - 2026-10-15

### Added

- Pin projects to the top of the sidebar.
- The assistant's top bar shows your Codex and Claude Code usage.
- Each assistant profile file explains what it is, when it's used and who changes it.
- The board's toolbar has an Agents button; tasks and dispatches link straight to managing agents.

### Changed

- The board opens on the board instead of a channel; channels open in a side panel. On a phone it opens on the task list.
- Agents show as coloured avatars on the board, in the assistant and in the phone's chat list.
- Assistant: remembers small things that will matter later, and finds older details in its daily notes.
- Assistant: a friendlier default personality for new users.

### Fixed

- Assistant: scrolling up the conversation on a phone no longer jitters.
- Assistant: the heartbeat no longer misses an alert, and no longer counts a check that didn't finish as "nothing new".
- Assistant: the phone's header no longer shows "Assistant" before your assistant's name loads.
- Long task titles no longer push the task list off the screen.

## [1.4.0] - 2026-10-14

The assistant now manages your coding work across projects.

### Added

- Assistant: manages your coding work — tells you how your projects are going, starts Codex, Claude Code and other agents in a workspace, and reports back when they finish or need you.
- Assistant: can have several agents propose a design, let them answer each other, and give you one recommendation.
- Assistant: adds projects, creates workspaces, opens pull requests and updates board tasks when you ask.
- An agent's approvals and questions can be answered right on its card in the assistant; questions can also be answered from the inbox.
- Choose the reasoning effort when the assistant or a chat starts another agent.

### Changed

- Agents the assistant starts approve safe actions on their own and ask you about risky ones.
- The heartbeat follows a checklist you and the assistant keep, instead of checking every connected app.
- Coding activities open their details first, with a button into the conversation.
- Agents using the browser open sites without asking; downloads, uploads and history still ask.

## [1.3.45] - 2026-10-12

### Changed

- Assistant: remembers things as you talk, in your language, with dates and details instead of vague summaries.
- Assistant: tasks and scheduled runs write what they find into that day's notes.

## [1.3.44] - 2026-10-12

### Added

- Assistant: one ongoing conversation with a personal assistant that works in the background, remembers what matters, checks your connected apps every 30 minutes and runs tasks on a schedule. It runs on Codex, Claude Code, OpenCode or Operon, on desktop and phone.
- Any agent can set up a scheduled task from a conversation.

### Changed

- The inbox opens beside the sidebar instead of covering the window.
- Inbox rows open the conversation or task directly, and approvals can be answered in the row.
- The inbox skips "finished" notices for chats you are looking at, and clears read ones after 30 days.
- Chats in the same project share one set of MCP servers instead of starting their own.
- Claude models on OpenRouter load MCP tools only when needed.

### Fixed

- Plugin sign-ins such as Grafana and Linear no longer drop when their token is refreshed.
- A plugin whose access was revoked on the provider's side now shows as not connected.
- Tools from plugins with long names load again.

## [1.3.43] - 2026-09-29

### Added

- Plugins now work for every agent — Claude Code, Codex, OpenCode and the rest, not just Operon. Sign in to a plugin once and all of them can use it.
- MCP settings list the servers your plugins add.

### Changed

- Plugins has its own page in the sidebar; Skills moved into Settings.
- The sidebar shows each workspace as a branch under its project folder.

## [1.3.42] - 2026-09-28

### Added

- Computer Use can be allowed or blocked app by app in Settings.
- Browser permissions live on one page and apply to both the built-in browser and Chrome.

### Changed

- Operon asks for the macOS permissions Computer Use needs.
- Agents operate apps in the background and only bring a window to the front when there is no other way.
- Several conversations can use Computer Use at the same time instead of waiting for each other.
- Chat apps show one status message per turn instead of a stream of drafts.
- Inline links use a softer colour.

### Fixed

- Computer Use no longer stops responding after a few idle minutes or after a conversation's session is reset.
- Browser page details no longer appear in the wrong conversation.
- Old Computer Use screenshots are cleaned up instead of piling up.

## [1.3.41] - 2026-09-24

### Fixed

- Computer Use screenshots from cua-driver now appear in app state results.

### Changed

- Development startup fetches the verified cua-driver binary when needed and starts it when Computer Use is enabled. Packaged app startup is unchanged.

## [1.3.40] - 2026-09-24

### Fixed

- GitHub CLI installations added to PATH during app startup are now detected correctly, including Homebrew installs when Operon is opened from Finder.

## [1.3.39] - 2026-09-21

### Changed

- The Codex quota badge follows your plan's 5-hour window instead of whichever pool has been used the most.
- Usage percentages are grey again — only the bars change colour as a window fills up.
- The queued-message list is tighter and no longer highlights a row when you pass over it.

## [1.3.38] - 2026-09-19

### Changed

- The title bar shows how much quota each signed-in provider has left, with a refresh button.
- Claude's usage updates while a reply is streaming instead of waiting for the next poll.
- Refreshing usage now actually re-reads it rather than repeating the cached number.
- Usage bars follow the 5-hour window and use a softer red; the percentages themselves stay grey.
- Create PR moved from the chat box to the review toolbar, and uses your own `gh` login — no token to paste, and the old one is deleted from the database.
- PR titles and descriptions are drafted from the diff, and you can stop the draft while it runs.
- Draft PRs, opening a PR in the browser, and jumping to a branch's existing PR are all in the review toolbar.
- Stopping a reply no longer discards the part that was already on screen.
- Usage and context cards above the chat box open when you rest on them, not when you pass over them.

## [1.3.37] - 2026-09-18

### Changed

- The context window popover colour-codes where your tokens go, with a bar across the top and a swatch on every row.
- Rows that sit outside the context window show "—" instead of a made-up percentage, and moved to the bottom of the list.
- Projects and workspaces have their own icons in the sidebar, and a workspace now lines up under its project's name.
- Sidebar text and icons are easier to read against the rail.
- Pasted and attached images reach the agent again.
- The chat column lines up with the composer below it, and a reply now runs the full width.

## [1.3.36] - 2026-09-17

### Changed

- Opening or closing the right panel keeps the chat pinned to the bottom; narrowing text grows upward instead of sliding.
- Approving a new phone or browser now only works from the desktop window, and every new device shows up in the inbox and as a system notification.
- Diff cards offer Undo only on the latest turn that changed files; older turns can be rewound from the user message with "Rewind to here". Rewinding never touches the conversation.
- Codex rate limits open on hover on desktop and in a sheet on mobile; Claude and Codex usage bars turn green, orange and red as a limit gets close.
- Tool calls show an icon for their kind, keep the file name visible in long paths, and no longer jump from a card to a row when they finish.
- Browser tabs show the page's favicon and a shorter title.
- Slow folders in the file tree show a spinner while they load, and long names no longer flicker while scrolling.
- Code blocks show syntax colors in light theme and have a more compact header.
- Scroll areas next to toolbars and the composer fade at the edge instead of cutting a line in half.
- Settings tabs are grouped, with AI Providers first.

## [1.3.35] - 2026-09-15

### Changed

- Chat tabs show a warning mark when the agent is waiting for your answer, approval or plan review.
- External agent cards show what the agent is waiting for, and let you allow or deny a tool request right from the card.
- External agents keep running and report back even when the tab that launched them is closed.
- Phone pushes are held while you are using the computer and sent once you step away; the iOS app no longer shows a banner for events it is already displaying.
- Several OpenCode tabs open at once no longer mix up each other's tool calls.
- Sub-agent tabs show the model they actually run instead of the first one in the list.
- Antigravity file searches that fail no longer spin forever.

## [1.3.34] - 2026-09-14

### Changed

- Scrolling over a Mermaid diagram in Markdown now scrolls the page; hold Ctrl (or pinch) to zoom the diagram.
- Mermaid diagrams use the same compact frame as code blocks, and stay readable in dark mode.
- The file preview has find: press ⌘F (Ctrl+F) to search the open file, with match case, whole word and regex.
- Opening another file in the file preview keeps the current one open in a strip of up to 8 files; the least recently viewed one closes first, and the file tree follows whichever file is on screen.
- Reopening the file tree reveals and scrolls to the file you were viewing.
- On web and mobile, a failed machine list shows the reason and a Retry button instead of an empty list or a false "Offline".
- Extensions and Linear settings say when they are unavailable on the connected machine instead of showing an error.

## [1.3.33] - 2026-09-13

### Changed

- The iOS app has a native tab bar and navigation bar, and the inbox, agent picker, model picker, context usage and subscription usage open as native sheets.
- Phones get a dedicated sign-in screen, larger chat text, and layouts that stay clear of the notch and the tab bar.
- The Android app gets the same native navigation bar and system sheets.
- Linear and GitHub can now be installed as apps: delegate a Linear issue to Operon and it becomes a task in the repo named by its `repo:owner/name` label, run by your default agent, with progress posted back to the issue.
- Task status, title, description, priority and comments stay in sync with the linked Linear issue in both directions.
- Agents can open pull requests on their own, and PR comments from the task owner send them back to work.
- Tasks can be published to Linear from the task page.
- Replies under a channel message are easier to spot and show when the last one came in.
- The desktop reconnects on its own when its remote-access connection silently drops.

## [1.3.32] - 2026-09-07

### Changed

- Computer Use runs on a new engine. It can now press keyboard shortcuts, pick items from an app's menu bar, resize a window, zoom into part of one, and read or write the clipboard — none of which it could do before.
- Computer Use can search a window for the controls it needs instead of reading the whole screen, which makes it quicker in large apps like Chrome.
- Computer Use can confirm an action actually took effect rather than assuming it did.
- Reading the whole screen or the clipboard now asks for its own permission, separately from approving an app.
- The Computer Use preview window is gone; the agent's pointer is shown on screen as it works instead.
- Google Antigravity is now a provider; Settings installs its ACP server for you and tells you whether it is signed in, so a Google login page never appears mid-conversation.
- Grok, Kimi, Cursor and Antigravity conversations pick up where they left off after you restart Operon, instead of starting over with no memory of the chat.
- Removed the Gemini CLI provider, which no longer works.
- New Terminal can open the Antigravity CLI.
- Skills can be installed for Antigravity.
- Agents can now hand work to Grok and Antigravity through the external-agent tool.

## [1.3.31] - 2026-09-04

### Changed

- Teams are now per repository: each project you open keeps its own teammates, mailbox and budget, and a teammate is spawned into the repo its lead is working in.
- Computer Use and the browser are ready from the first line of code, so the agent no longer spends a turn setting them up.
- The agent is now told which of Computer Use, the in-app browser and Chrome are actually on, instead of being offered ones you turned off.
- Open chats share one JavaScript runtime process instead of one each, cutting a few hundred megabytes with six conversations open.
- A runaway script's output is trimmed in the middle rather than filling the conversation.
- The agent can reset its JavaScript session on its own; your browser tabs and apps stay as they are.
- Extensions that failed to load now say so, with what went wrong and a Try again button, instead of showing as approved.
- Operon looks for a compatible build of a broken extension on every launch and loads it once one is published.
- The marketplace only lists extensions that run on your version of Operon.

## [1.3.30] - 2026-09-02

### Changed

- Teams is now a built-in extension: it appears in Settings → Extensions with Load / Unload, and its settings sit behind a Configure button on its row instead of a separate tab.
- Teammate names only need to be unique within their team; teammates address their lead as `lead`.
- A teammate's message now shows as a card with its sender's name instead of looking like something you typed.
- The Team panel's token total can be expanded to see who spent it.
- Disbanding a team now asks first, and says how many teammates are mid-task.
- The Session panel is split into what's happening now and what the session can do; sections with nothing in them no longer take up space.
- Tightened the Session panel: healthy servers no longer announce themselves, row controls appear on hover, and the whole session fits on one screen.
- Click a skill in the Session panel to read it, then drop its slash command into the composer; plugin and extension rows open their repo or their settings.
- Click a connected MCP server in the Session panel to see the tools it offers.
- An empty panel now lists the things you can open as plain rows instead of big cards.
- Opening the bottom panel goes straight to a terminal.
- Keyboard shortcuts for opening Files, Review, Browser, Terminal and a side chat; the new-tab menu shows the keys.
- Added Settings → Keyboard shortcuts, where every shortcut can be rebound, given a second key, or removed.
- An extension shows as updatable when the framework inside it moves, not only when its own version does.
- The Chinese interface is complete again — extensions, the session panel, shortcuts, teams and account screens were still falling back to English.

## [1.3.29] - 2026-09-01

### Changed

- Side chats now work with Claude Code and OpenCode, not just Codex.
- Select text in a reply to add it to the chat, or ask about it in a side chat.
- Select text in a file preview to add it to the chat.
- Markdown previews have an outline button for jumping between headings.
- Trimmed the side padding in markdown previews.
- Toggling fast mode no longer restarts the conversation's agent session.

## [1.3.28] - 2026-08-26

### Changed

- The conversation now has a scrollbar.
- Added a rail beside the conversation with one mark per question — click one to jump back to it.
- The chat input no longer draws a border when focused, or changes color with the mode.
- Softened the shadow around the chat input.
- Fixed buttons having no visible hover state in dark mode.
- Tightened the button row at the bottom of dialogs.
- The update dialog no longer uses the brand color.

## [1.3.27] - 2026-08-25

### Changed

- Fixed chats becoming unresponsive when several conversations are open.
- The top loading bar now shows only while a conversation's history is loading.
- Fixed some MCP tool calls failing.
- Fixed auto approval staying off after a temporary model error.
- Fixed a crash caused by tool scripts that exit early.

## [1.3.26] - 2026-08-24

### Changed

- Collect less analytics data.

## [1.3.25] - 2026-08-24

### Changed

- Optimize the update notification UI.

## [1.3.24] - 2026-08-20

### Changed

- Reworked the memory system. Existing memories are reset.

## [1.3.23] - 2026-08-18

### Changed

- Optimize rewind.
- Optimize message list loading.
- Optimize diff layout on mobile.

## [1.3.22] - 2026-08-16

### Changed

- Fixed a cross-process security issue.

## [1.3.21] - 2026-08-10

### Changed

- Add e2e encrypt.

## [1.3.20] - 2026-08-09

### Changed

- Add loading skeleton.

## [1.3.19] - 2026-08-07

### Changed

- Optimize the display of Claude cache invalidation notifications..

## [1.3.18] - 2026-08-07

### Changed

- Fixed the issue of overlapping components above the dialog box.

## [1.3.17] - 2026-08-06

### Changed

- Polished the Workflows panel.

## [1.3.16] - 2026-08-05

### Changed

- Reworked workflows: runs are easier to follow in the Workflows panel.

## [1.3.15] - 2026-08-03

### Changed

- Remote connects through a new address.

## [1.3.14] - 2026-08-01

### Added

- Skills can now be installed per project, not just globally.

## [1.3.13] - 2026-07-31

### Fixed

- Chrome Use no longer skips the permission prompt.

## [1.3.12] - 2026-07-31

### Changed

- Improved the Claude Code usage display.

## [1.3.11] - 2026-07-30

### Added

- Spec-driven changes can now be checked by an independent verifier agent before you sign them off.

## [1.3.10] - 2026-07-30

### Changed

- Upgraded Claude Agent SDK.

## [1.3.9] - 2026-07-29

### Added

- MCP status display.

## [1.3.8] - 2026-07-29

### Fixed

- Reopening an older conversation showed unrelated later edits in its last turn's diff card. Each turn's changes are now pinned when the turn ends.

## [1.3.7] - 2026-07-29

### Added

- Tasks an agent creates now appear as a card in the conversation that opens the task.

### Fixed

- The context window panel reported a much higher percentage than the real usage.

### Changed

- Image attachments are kept outside the conversation, so chats with screenshots load faster and take up far less space. Existing conversations are converted on first launch.
- Chat history and long conversations load faster.

## [1.3.6] - 2026-07-27

### Removed

- The Linear Agent integration (@mentions on Linear issues routing to your machine) is retired — use the built-in task system instead. Sharing a message to Linear as an issue still works.

### Fixed

- Live updates now recover after a dropped connection.
- Backend errors show an error state instead of a blank view.

### Changed

- UI polish and terminal startup improvements.

## [1.3.5] - 2026-07-22

### Added

- Computer Use: agents can now see and operate native macOS apps on your Mac — reading on-screen UI, moving the cursor, clicking, and typing — through a built-in Computer Use engine.

## [1.3.4] - 2026-07-09

### Added

- Prompt-cache regression monitor: flags conversations whose LLM prompt cache stops being read unexpectedly.

### Fixed

- Assistant action row (send-to / copy / share) now stays at the bottom of the turn, even when it ends on a tool call.

## [1.3.3] - 2026-07-07

### Fixed

- Markdown tables (and strikethrough / task lists) now render correctly in chat messages.

### Changed

- Increased chat/markdown line height for more comfortable reading.

## [1.3.2] - 2026-07-01

### Removed

- Dropped the deprecated per-agent live-stream endpoints; sub-agent progress now renders inline from the main chat stream.

## [1.3.1] - 2026-06-20

### Added

- SAAS Page and PWA.

## [1.3.0] - 2026-06-15

### Added

- Refactor memeory system.

## [1.2.0] - 2026-05-29

### Added

- Replicated Codex's sidebar features and UI.

## [1.1.1] - 2026-05-19

### Added

- Slack Quick Setup: one-click Slack app creation via the Apps Manifest API.

## [1.1.0] - 2026-05-14

### Added

- Slack IMBridge: agents can now read, reply, and hold threaded conversations on Slack channels and DMs from inside operon, with inline image support.
- GitHub integration: PR / issue context flows into agent sessions so agents can pick up work from GitHub events.
- Linear integration: per-issue agent sessions backed by isolated git worktrees, with `create_linear_issues` for delegating work to teammate agents and optional `team:<name>` inbox coordination.

## [1.0.6] - 2026-04-18

### Changed

- Add support fot slack.

## [1.0.5] - 2026-04-17

### Changed

- Add Opus 4.7 for claudecode.

## [1.0.4] - 2026-04-17

### Fixed

- Fix agentsdk import error.

## [1.0.3] - 2026-04-16

### Changed

- Refined UI density across the app: tighter line heights, reduced paragraph spacing, and wider content areas for better information density.
- Added collapsible side panels for both the workspace sidebar and the right-side tool panel.
- Optimized Claude Code integration for smoother execution and improved responsiveness.

## [1.0.2] - 2026-04-14

### Added

- Add kimi code provider.

## [1.0.1] - 2026-04-13

### Fixed

- Fix custom compact service.

## [1.0.0-beta.11] - 2026-04-10

### Added

- Add /compact for custom provider.

## [1.0.0-beta.10] - 2026-04-09

### Fixed
- Fix gemini tool approve.

## [1.0.0-beta.9] - 2026-04-08
 
### Fixed
- Fix terminal UI.

## [1.0.0-beta.8] - 2026-04-06

### Added
- Error handling and fallback mechanism for agent wakeUp when message injection fails

### Fixed
- IME composition Enter key bug in prompt input caused by race condition between compositionend and keydown events
- Chat tab memory leak — only actively streaming tabs stay mounted when switching workspaces
- Unnecessary state updates in setWorkspace when workspace hasn't changed

## [1.0.0-beta.7] - 2026-04-01

### Added
- Mid-Stream Message Injection (Steering) — Ability to inject messages during AI streaming for real-time guidance

## [1.0.0-beta.6] - 2026-03-31

### Added
- Streaming status indicators showing active/unread chat counts in workspace sidebar

## [1.0.0-beta.5] - 2026-03-30

### Fixed
- Fix conversation scrolling performance issues.

## [1.0.0-beta.4] - 2026-03-30

### Fixed
- Fixed  cc  subagnet  can't approve

## [1.0.0-beta.3] - 2026-03-27

### Fixed
- Fixed Intel macOS builds shipping `arm64` native modules, which could prevent the app window from opening on macOS 15
- Switched the macOS app icon pipeline to use the pre-rendered PNG source directly to preserve the intended logo colors

## [1.0.0-beta.2] - 2026-03-27

### Changed
- Elapsed time now shows as `XXs` or `Xm Xs` format instead of `XX.Xs`

## [1.0.0-beta.1] - 2026-03-16

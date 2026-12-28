# Bots

## What is it

A Bot is a role you keep: a name and avatar, an agent and model, instructions, a **soul** (how it talks and decides) and its own **memory**. Chat with it privately, add it to [Channels](channels), assign it [tasks](tasks), give it scheduled work, or reach it from Slack and Telegram.

Any Bot can be your personal assistant. Bots replace the Assistant page of earlier versions: on upgrade, a configured Assistant becomes a Bot with its name, model, memory and daily notes. Old chats, activity, approvals and plans are not carried over.

## Creating a bot

Use **+** next to **Bots** in the sidebar, or **View all** to open the Bot directory, where you can search, create, edit, pin and delete Bots on each machine.

Choose the agent (Codex, Claude Code, Cursor, OpenCode or another connected agent), the model and the permission mode, and write its instructions. Pinned Bots appear at the top of the sidebar.

You can switch a Bot to another agent or model later with **Edit bot**. It keeps its instructions, soul and memory, and its chats hand over to the new agent on their next message. Work that is already running finishes on the old one.

**Allow delegation to other agents** lets you ask the Bot to hand work to other Bots and coding agents, or to dispatch tasks on the Board.

## Private chat

Select a Bot to open its private chat. The avatar shows when it is waiting for you or working in the background; select it to open **Activity** or **Details**.

A Bot's private chat, its tasks and its channel conversations are kept apart. [Projects](projects) run their threads with agents, so a Bot can't be added to one.

## Details

The right panel shows:

- **Details** — instructions, working directory, **Connections**, channels, assigned work, **Soul** and **Memory**.
- **Activity** — background workers the Bot started; open one to see its chat.
- **Files** — the Bot's folder, with the reports and documents it saves under **Outputs**. Edit `soul.md` and `memory.md` directly, or ask the Bot to remember or forget something.
- **Scheduled tasks** — the Bot's own jobs.

## Schedules and heartbeat

Ask a Bot for recurring work ("every weekday at 9:00, check…") or add it under **Scheduled tasks**. Tasks run on the clock of the Bot's machine; you can pause, resume, delete or **Run now**.

The **heartbeat** runs the Bot's own checklist (`heartbeat.md`) on an interval. It stays quiet when nothing changed, holds ordinary findings during **quiet hours**, and lets urgent ones through. Keep the desktop running for background work.

## Slack and Telegram

Open **Details → Connections → Connect account** and choose Telegram or Slack. Send `/pair` with the pairing code in a private chat, then check the sender on the desktop and confirm. [Slack and Telegram](im-platforms) covers setup, commands and permissions.

By default the connection gets its own private chat. Sharing the main conversation, workspace chats, diff uploads and group chats are each turned on separately. In groups, the Bot only answers mentions from the paired user in rooms you allowed.

## Webhook triggers

A Bot's **Scheduled tasks** and a project's **Context** can add a webhook trigger: a signed public URL that either **notifies** the main chat or **runs** an independent worker. Turns started from outside have tools and MCP disabled in the main chat. Triggers can be paused, resumed and their queue cleared.

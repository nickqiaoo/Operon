# Bots

## What is it

A Bot is a role you keep: a name and avatar, an agent and model, instructions, a **soul** (how it talks and decides) and its own **memory**. Chat with it privately, link it to [Projects](projects) and [Channels](channels), give it scheduled work, or reach it from Slack and Telegram.

Any Bot can be your personal assistant. Bots replace the Assistant page of earlier versions: on upgrade, a configured Assistant becomes a Bot with its name, model, memory and daily notes. Old chats, activity, approvals and plans are not carried over.

## Creating a bot

Use **+** next to **Bots** in the sidebar, or **View all** to open the Bot directory, where you can search, create, edit, pin and delete Bots on each machine.

Choose the agent (Codex, Claude Code, Cursor, OpenCode or another connected agent), the model and the permission mode, and write its instructions. Pinned Bots appear at the top of the sidebar.

## Private chat

Select a Bot to open its private chat. The avatar shows when it is waiting for you or working in the background; select it to open **Activity** or **Details**.

A Bot's private chat, its work in projects and its channel conversations are kept apart. Linking a Bot to a project doesn't let it take over the project's main chat.

## Details

The right panel shows:

- **Details** — instructions, working directory, **Connections**, linked projects, channels and assigned work.
- **Activity** — background workers the Bot started; open one to see its chat.
- **Files** — `soul.md`, `memory.md` and other files in the Bot's folder. Edit them directly, or ask the Bot to remember or forget something.
- **Scheduled tasks** — the Bot's own jobs.

## Schedules and heartbeat

Ask a Bot for recurring work ("every weekday at 9:00, check…") or add it under **Scheduled tasks**. Tasks run on the clock of the Bot's machine; you can pause, resume, delete or **Run now**.

The **heartbeat** runs the Bot's own checklist (`heartbeat.md`) on an interval. It stays quiet when nothing changed, holds ordinary findings during **quiet hours**, and lets urgent ones through. Keep the desktop running for background work.

## Slack and Telegram

Open **Details → Connections → Connect account** and choose Telegram or Slack. Send `/pair` with the pairing code in a private chat, then check the sender on the desktop and confirm.

By default the connection gets its own private chat. Sharing the main conversation, workspace chats, diff uploads and group chats are each turned on separately. In groups, the Bot only answers mentions from the paired user in rooms you allowed.

## Webhook triggers

A Bot's **Scheduled tasks** and a project's **Context** can add a webhook trigger: a signed public URL that either **notifies** the main chat or **runs** an independent worker. Turns started from outside have tools and MCP disabled in the main chat. Triggers can be paused, resumed and their queue cleared.

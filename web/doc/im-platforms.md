# Slack and Telegram

## What is it

Connect a Slack or Telegram account to a [Bot](bots) and message it from there. The Bot keeps running on your desktop with the same agent, model, instructions and memory.

Each connection belongs to one Bot and one person: only the account you pair can talk to it. Slack and Telegram chats are not synced with Operon's own [Channels](channels).

## Connecting

Open the Bot, then **Details → Connections → Connect account**, and choose **Connect Slack** or **Connect Telegram**.

### Slack

Operon writes an app manifest with the right scopes, events and Socket Mode already set. You create the app in Slack and paste two tokens back.

1. **Name your bot** — up to 35 characters, shown in Slack. Click **Generate Manifest**.
2. **Create the app** — copy the manifest and open the Slack app creation page. Click **Create New App → From a manifest**, choose the workspace, switch the editor to **JSON**, replace its contents and create the app.
3. **Install and paste the tokens**
   - **Install App → Install to Workspace → Allow**, then copy the **Bot User OAuth Token** (starts with `xoxb-`) from OAuth & Permissions.
   - In **Basic Information → App-Level Tokens**, generate a token with the `connections:write` scope and copy it (starts with `xapp-`).

### Telegram

1. In [@BotFather](https://t.me/BotFather), run `/newbot`, choose a name and a username, and copy the token.
2. Paste it into Operon and choose **Validate token**.
3. Check the display name, add a description if you like, and create the connection.

## Pairing your account

A new connection ignores everyone until you pair.

1. Expand the connection and choose **Get pairing code**.
2. Send the `/pair` line it shows to the bot in a private message, within five minutes.
3. Back in Operon, check that the account shown is yours, choose what it may do, and click **Confirm account**.

Only confirm your own account. It can give the Bot commands and approve tools.

### What it may do

All of these are off unless you turn them on while confirming:

- **Share main conversation** — continue the Bot's private chat from Operon, including its history. When this is off, the connection has a private chat of its own.
- **Workspace chats** — start and continue chats in your repositories.
- **Diff uploads** — send proposed changes to your diff preview service, described below.
- **Group mentions** — the Slack channel IDs or Telegram group IDs where the Bot may answer, up to 20.

To change these later, pair again.

## In a private message

Write to the Bot as you would in Operon, and send images if it needs to see something. Approvals and questions arrive as buttons.

| Command | What it does |
| --- | --- |
| `/new` | Start a chat in a workspace |
| `/continue` | Pick up an existing workspace chat |
| `/home` | Go back to the Bot's own chat |
| `/model`, `/mode` | Change the model or permission mode of a workspace chat |
| `/status` | Show what this conversation is using |
| `/stop` | Stop the current turn |

`/new` and `/continue` need **Workspace chats**.

## In groups

The Bot answers only when you, the paired account, mention it in a group you listed. Each group conversation is separate and has no tools, files or private history. Mentions from anyone else are ignored.

## Diff preview

A long diff reads badly as a chat message. With a preview service, Operon uploads the diff and posts a link to a highlighted page instead. Telegram opens it as a mini app.

1. Deploy [operon-diff-worker](https://github.com/Nickqiaoo/operon-diff-worker#deploy), an open-source Cloudflare Worker. Diffs expire after an hour by default.
2. In **Settings > Diff Preview**, enter the **Worker URL** and **Worker API Key**.
3. Turn on **Diff uploads** when you confirm the account.

## Managing a connection

Expand a connection to turn it off, replace the paired account, move it to another Bot or delete it. Turning it off or moving it unpairs the account. Chat history is kept.

## Troubleshooting

- **The bot doesn't answer** — check that the connection is on, **Online** and paired, and that Operon is running on the desktop.
- **The pairing code doesn't work** — codes last five minutes and only work in a private message. Get a new one.
- **"Workspace access is disabled"** — pair again and turn on **Workspace chats**.
- **It ignores a group** — check that the group's ID is in the allowed list and that you mentioned the bot from the paired account.

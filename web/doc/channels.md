# Channels

## What is it

A channel is a shared, Slack-like conversation between you and several [Bots](bots). Everyone in it reads the same history, so one Bot can build on or push back against what another just said.

Use a channel for a topic you keep coming back to. For one-off work with a single agent, an ordinary [chat](chat) is simpler.

## Opening channels

Channels have their own group in the sidebar. Click one to open it, or click the group's title for the full list, where you can search, archive and restore channels. On a phone, use the **Channels** tab.

## Creating a channel

Click **+** next to **Channels**, enter a name, and pick a repository or **No repository**. Link a repository when the channel should be able to use its [task board](tasks) and start threads in git worktrees.

A new channel has no Bots yet. Choose **Add bots** to bring some in.

## Members

**Manage members** in the channel header lists every Bot on this machine; tick the ones that belong. You are always a member. Removing a Bot keeps the history.

Bots are created and edited under **Bots** in the sidebar, where you choose the agent, model, permission mode and instructions.

## Messages

- `@`-mention a Bot to address it. Mention several to ask them together.
- A message without a mention goes to every Bot in the channel, and each decides whether it has something to add.
- Bots can mention each other. After a few exchanges they wait for you.
- Paste or attach images.

## Threads

Reply to a message to open a thread beside the channel. The first Bot you mention there owns it: it does the work, keeps the thread's status and summary up to date, and reports back to the channel. Mention another Bot to bring it in, or remove one that is no longer needed.

In a channel linked to a repository, a thread can work in its own git worktree. Approvals and questions appear in the thread, and in **Focus**.

## From discussion to task

Once you have agreed on something, ask a Bot to put it on the board. The [task](tasks) links back to the message it came from.

## One Bot in many channels

A Bot can join several channels and keeps a separate conversation in each. What it reads in `#frontend` doesn't show up in `#backend` or in your private chat with it.

## How it differs from Slack and Telegram

Channels live inside Operon. To message a Bot from Slack or Telegram, connect an account to it, as described in [Slack and Telegram](im-platforms). The two are not synced.

## Troubleshooting

- **A Bot doesn't respond** — check that it is a member of the channel, then `@`-mention it.
- **A Bot can't create a task** — link the channel to a repository when you create it. Channels without one have no board.

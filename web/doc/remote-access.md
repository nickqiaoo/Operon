# Remote Web Access

## What is it

Remote Web Access lets you drive the agents running on your desktop from a browser, iPhone, or Android device. Chats, tasks, files, terminal sessions, and git review still run against the repositories and tools on your own machine.

The browser connects through Operon's Broker, so your machine doesn't need an inbound port. It keeps an outbound connection to the Broker, which routes remote requests back to the selected machine. The mobile apps can also connect directly over your local network or Tailscale; see [Mobile](mobile). Request and response content is end-to-end encrypted between each approved client and the desktop.

## Connecting

1. Open **Settings → Remote** in the desktop app.
2. Sign in and keep **Use Broker** on.
3. Open the web or mobile app, sign in, and select the machine.
4. Complete the one-time secure pairing shown by the client.

For pairing instructions, including how to paste a code when you cannot scan the QR, see [Mobile](mobile).

## What works remotely

Chat, [Projects](projects), [Bots](bots), Focus, tasks, channels, files, terminal sessions, and git review work through the Broker, including streaming responses and stopping a running turn. They share the connected desktop's data; work still runs on that machine.

Some settings that control local desktop hardware are hidden in remote builds, including the in-app Browser, Computer Use, Chrome control, desktop logs, and the Remote settings page itself.

## Disconnecting

Turn off **Use Broker**, or sign out, in **Settings → Remote**. Remote clients can no longer reach the machine through the Broker. Local Network and Tailscale have their own switches on the same page. Local conversations, tasks, and repositories remain unchanged.

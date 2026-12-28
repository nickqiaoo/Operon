# Mobile

## What is it

Operon for iOS and Android works with the agents running on your desktop. There are three ways to connect, and you can turn on more than one:

- **Local Network** — the phone connects straight to the computer while both are on the same Wi-Fi or Ethernet network. No account or Tailscale needed. Available in the mobile apps.
- **Tailscale** — a direct connection over your own Tailscale network, from anywhere.
- **Broker** — Operon's hosted relay, for when neither works. It is also what delivers push notifications and serves the web app. Your desktop only makes an outbound connection, and the Broker routes encrypted traffic without holding the keys.

By default the app tries Local Network first, then Tailscale, then Broker.

## Connect your desktop

1. Open **Settings → Remote** in the desktop app.
2. Turn on **Local Network** or **Direct connections (Tailscale)**, or sign in to use Broker.
3. Keep the desktop app running while you use a remote client.

For the web app and push notifications, sign in and keep **Use Broker** on. The Remote page shows whether the machine is connected and the name that appears in the machine picker.

## Pair a device

1. Open the iOS or Android app. To go through Broker or use the web app, sign in and select your machine.
2. In the desktop app, open **Settings → Remote** and click **Pair device**.
3. Scan the QR code from the remote device. If you are using a browser on the same computer, click **Copy pairing code** on the desktop and paste it into the browser instead.
4. Confirm the device name and fingerprint, then click **Approve** on the desktop.

Pairing is required once per browser profile or native installation. Removing browser storage or reinstalling the app requires pairing again.

## Using it on your phone

The phone layout has five tabs: **Focus**, **Chats**, **Projects**, **Bots**, and **Channels**.

- **Focus** — what needs you across all your machines (approvals, questions, dispatch forms), then recent work. Answer approvals and dispatch forms right there. The top shows how much Claude, Codex, Antigravity and Grok quota is left, and the Board button opens your [tasks](tasks).
- **Chats** — the current workspace's chats, with New chat, Files and Changes.
- **Projects** — projects from every machine; open the main chat, its threads or its Context.
- **Bots** — pinned and all Bots; open a private chat, Activity or Details.
- **Channels** — [channels](channels) and their threads.

Allow [push notifications](notifications) to hear about unread chat replies, approvals and questions when you're away from your computer. They are delivered through Broker.

## End-to-end encryption

Remote API request and response bodies, AI streams, WebSocket messages, and attachment content are encrypted between the paired client and the desktop. Routing metadata needed to deliver traffic remains visible to the Broker. Release clients require encryption; the development-only switch exists for local debugging and is not exposed as a user setting.

Approved devices are listed under **Settings → Remote → End-to-end encryption**. Revoking a device removes its access immediately; pair it again to restore access.

## Troubleshooting

- **Machine is offline** — Open Operon on the desktop and check **Settings → Remote**. For a direct connection, check that both devices are on the same network, that the phone allows Operon to use the local network, or that Tailscale is running on both.
- **The browser cannot scan the QR code** — Use **Copy pairing code**, then paste it into the pairing form.
- **Waiting for approval** — Return to the desktop and approve the pending device before the code expires.
- **Pairing is requested again** — The local pairing key may have been removed or revoked. Generate a new code and pair again.

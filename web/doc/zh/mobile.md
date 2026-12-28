# 移动端

## 这是什么

Operon 的 iOS 和 Android 应用使用桌面端上运行的 Agent。连接方式有三种，可以同时打开：

- **Local Network（局域网）** — 手机和电脑在同一个 Wi-Fi 或有线网络时直接相连，不需要账号，也不需要 Tailscale。仅移动应用可用。
- **Tailscale** — 通过你自己的 Tailscale 网络直连，在哪里都能用。
- **Broker** — Operon 托管的中转，前两种都用不了时使用。推送通知和网页端也靠它。桌面端只需要主动向外连接，Broker 转发加密流量，不持有密钥。

默认情况下，App 会先试局域网，再试 Tailscale，最后用 Broker。

## 连接桌面端

1. 在桌面应用中打开 **Settings → Remote**。
2. 打开 **Local Network** 或 **Direct connections (Tailscale)**，或者登录以使用 Broker。
3. 使用远程客户端期间保持桌面应用运行。

要使用网页端和推送通知，请登录并保持 **Use Broker** 打开。Remote 页面会显示连接状态，以及机器选择器中使用的名称。

## 配对设备

1. 打开 iOS 或 Android 应用。要通过 Broker 连接或使用网页端，请先登录并选择机器。
2. 在桌面应用中打开 **Settings → Remote**，点击 **Pair device**。
3. 用远程设备扫描二维码。如果网页端和桌面端在同一台电脑上，点击桌面端的 **Copy pairing code**，再把内容粘贴到网页端。
4. 核对设备名称与指纹，然后在桌面端点击 **Approve**。

每个浏览器配置或原生安装只需配对一次。清除浏览器存储或重新安装应用后，需要重新配对。

## 在手机上使用

手机底栏有五个标签：**Focus**、**Chats**、**Projects**、**Bots** 和 **Channels**。

- **Focus**：所有机器上等你处理的事（审批、提问、派发表单），以及最近的工作。审批和派发表单可以直接在这里处理。顶部显示 Claude、Codex、Antigravity、Grok 的剩余额度，Board 按钮可以打开[任务看板](tasks)。
- **Chats**：当前工作区的对话，带 New chat、Files 和 Changes。
- **Projects**：所有机器上的项目，可以打开主对话、线程或 Context。
- **Bots**：置顶的和全部 Bot，可以打开私聊、Activity 或 Details。
- **Channels**：[频道](channels)和其中的线程。

允许[手机推送](notifications)后，离开电脑时也能收到未读聊天回复、审批和提问的提醒。推送通过 Broker 送达。

## 端到端加密

远程 API 的请求与响应正文、AI 流、WebSocket 消息和附件内容都会在已配对客户端与桌面端之间加密。Broker 仍能看到完成路由所需的元数据。正式发布的客户端强制启用加密；仅开发环境保留本地调试开关，不向用户提供设置项。

已批准设备会显示在 **Settings → Remote → End-to-end encryption**。撤销设备后会立即失去访问权限，需要重新配对才能恢复。

## 故障排查

- **机器离线** — 打开桌面端 Operon，检查 **Settings → Remote**。直连时，确认两台设备在同一个网络、手机允许 Operon 使用本地网络，或两边都在运行 Tailscale。
- **网页端无法扫码** — 使用 **Copy pairing code**，然后粘贴到配对输入框。
- **一直等待批准** — 在配对码过期前回到桌面端，批准待确认设备。
- **再次要求配对** — 本地配对密钥可能已被清除或撤销，请生成新配对码重新配对。

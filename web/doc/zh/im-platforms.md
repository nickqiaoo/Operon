# Slack 与 Telegram

## 这是什么

给 [Bot](bots) 绑定一个 Slack 或 Telegram 账号，就能在那边给它发消息。Bot 仍然运行在你的桌面端，用的是同样的 Agent、模型、指令和记忆。

每个连接只属于一个 Bot 和一个人：只有你配对的账号能和它说话。Slack、Telegram 里的对话不会和 Operon 自己的[频道](channels)同步。

## 连接

打开 Bot，进入 **Details → Connections → Connect account**，选择 **Connect Slack** 或 **Connect Telegram**。

### Slack

Operon 会生成一份应用清单（manifest），权限、事件和 Socket Mode 都已配好。你在 Slack 里创建应用，再把两个 token 粘贴回来。

1. **给 bot 起名** — 最多 35 个字符，会显示在 Slack 里。点 **Generate Manifest**。
2. **创建应用** — 复制清单，打开 Slack 的应用创建页，点 **Create New App → From a manifest**，选择工作区，把编辑器切到 **JSON**，替换里面的内容并创建。
3. **安装并粘贴 token**
   - **Install App → Install to Workspace → Allow**，然后在 OAuth & Permissions 页复制 **Bot User OAuth Token**（以 `xoxb-` 开头）。
   - 在 **Basic Information → App-Level Tokens** 生成一个带 `connections:write` 权限的 token 并复制（以 `xapp-` 开头）。

### Telegram

1. 在 [@BotFather](https://t.me/BotFather) 里发送 `/newbot`，起好名称和用户名，复制 token。
2. 粘贴到 Operon，点 **Validate token**。
3. 确认显示名称，需要的话填一段描述，然后创建连接。

## 配对账号

新连接在配对之前不会理会任何人。

1. 展开连接，点 **Get pairing code**。
2. 在五分钟内，把显示的 `/pair` 那一行私聊发给 bot。
3. 回到 Operon，核对显示的账号是不是你自己的，选择允许它做什么，再点 **Confirm account**。

只确认你自己的账号，因为它可以给 Bot 下命令、批准工具。

### 可以授权的内容

下面几项默认都关闭，需要在确认时打开：

- **共用主对话** — 直接接着 Operon 里和 Bot 的私聊往下聊，包括历史记录。不打开时，这个连接有自己单独的私聊。
- **工作区对话** — 在你的仓库里新建和继续对话。
- **上传 Diff** — 把改动发到你自己的 Diff 预览服务，见下文。
- **群聊提及** — 允许 Bot 回应的 Slack 频道 ID 或 Telegram 群 ID，最多 20 个。

之后想改，重新配对一次即可。

## 私聊

像在 Operon 里一样给 Bot 发消息，需要它看图时可以直接发图片。审批和提问会以按钮形式出现。

| 命令 | 作用 |
| --- | --- |
| `/new` | 在某个工作区里新建对话 |
| `/continue` | 继续已有的工作区对话 |
| `/home` | 回到 Bot 自己的对话 |
| `/model`、`/mode` | 切换工作区对话的模型或权限模式 |
| `/status` | 查看当前对话的设置 |
| `/stop` | 停止当前这一轮 |

`/new` 和 `/continue` 需要打开工作区对话权限。

## 群聊

只有你（已配对的账号）在允许的群里提及 Bot，它才会回应。每个群的对话互相独立，不能使用工具、文件，也看不到私聊历史。其他人的提及会被忽略。

## Diff 预览

很长的 Diff 直接发成聊天消息很难读。配置预览服务后，Operon 会上传 Diff，再发一个带语法高亮的网页链接。Telegram 会以小程序形式打开。

1. 部署开源的 Cloudflare Worker：[operon-diff-worker](https://github.com/Nickqiaoo/operon-diff-worker#deploy)。上传的 Diff 默认一小时后过期。
2. 在 **Settings > Diff Preview** 填写 **Worker URL** 和 **Worker API Key**。
3. 确认账号时打开上传 Diff。

## 管理连接

展开连接可以关闭它、更换配对账号、移给另一个 Bot 或删除。关闭或移动都会解除配对，聊天记录会保留。

## 故障排查

- **bot 不回复** — 确认连接已打开、显示 **Online** 并且已配对，桌面端的 Operon 也在运行。
- **配对码无效** — 配对码五分钟内有效，而且只能在私聊里使用。重新获取一个。
- **提示 "Workspace access is disabled"** — 重新配对，并打开工作区对话权限。
- **在群里没反应** — 确认群 ID 在允许列表里，并且是用已配对的账号提及它。

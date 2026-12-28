# Bots

## 是什么

Bot 是一个长期保留的角色：名字和头像、用哪个 Agent 和模型、指令、**soul**（怎么说话、怎么拿主意）以及自己的**记忆**。可以和它私聊，拉它进[频道](channels)，给它指派[任务](tasks)、安排定时工作，或者从 Slack、Telegram 找它。

任何一个 Bot 都能当你的个人助理。Bot 取代了旧版本的助理（Assistant）页面：升级时，已配置的助理会变成一个 Bot，沿用名字、模型、记忆和每日笔记。旧的对话、活动、审批和计划不会迁移过来。

## 创建 Bot

点侧栏 **Bots** 旁边的 **+**，或点 **View all** 打开 Bot 目录，在那里按机器搜索、创建、编辑、置顶和删除 Bot。

选择 Agent（Codex、Claude Code、Cursor、OpenCode 或其他已连接的 Agent）、模型和权限模式，再写好指令。置顶的 Bot 会显示在侧栏顶部。

之后可以用 **Edit bot** 换成别的 Agent 或模型。指令、soul 和记忆都会保留，已有对话在下一条消息时交给新的 Agent，正在运行的工作仍由原来的做完。

打开 **Allow delegation to other agents** 后，可以让 Bot 把工作交给其他 Bot 和编码 Agent，或者派发看板上的任务。

## 私聊

点一个 Bot 打开和它的私聊。头像会显示它是在等你，还是在后台工作；点头像可以进入 **Activity** 或 **Details**。

Bot 的私聊、任务和频道里的对话互相分开。[Projects](projects) 的线程由 Agent 执行，不能把 Bot 加进项目。

## 详情面板

右侧面板包括：

- **Details**：指令、工作目录、**Connections**、频道、已指派的工作、**Soul** 和 **Memory**。
- **Activity**：Bot 启动的后台 Worker，点开可以看到对应的对话。
- **Files**：Bot 的目录，它保存的报告和文档在 **Outputs** 下。`soul.md` 和 `memory.md` 可以直接编辑，也可以让 Bot 记住或忘掉某件事。
- **Scheduled tasks**：Bot 自己的定时任务。

## 定时任务和心跳

直接告诉 Bot（"每个工作日 9:00 检查……"），或者在 **Scheduled tasks** 里添加。任务按 Bot 所在机器的时间运行，可以暂停、恢复、删除或 **Run now**。

**心跳**按间隔执行 Bot 自己的清单（`heartbeat.md`）。没有变化时保持安静，普通发现在**安静时段**里先压着，紧急情况照常通知。后台工作需要桌面端保持运行。

## Slack 和 Telegram

打开 **Details → Connections → Connect account**，选择 Telegram 或 Slack。在私聊里发送 `/pair` 和配对码，回到桌面核对发送者并确认。接入步骤、命令和权限见 [Slack 与 Telegram](im-platforms)。

默认情况下，这个连接有自己独立的私聊。共享主会话、访问工作区对话、上传 Diff 和群聊都需要分别开启。在群里，Bot 只回应已配对用户在获准房间里的提及。

## Webhook 触发器

Bot 的 **Scheduled tasks** 和项目的 **Context** 都可以添加 Webhook 触发器：一个带签名的公网地址，可以**通知**主对话，或**运行**一个独立的 Worker。由外部触发、进入主对话的轮次会禁用工具和 MCP。触发器可以暂停、恢复，也可以清空队列。

# 快速上手

## Operon 是什么

Operon 是一个桌面应用，把各种 AI Agent 放在同一个界面。Claude Code、Codex、Antigravity、GitHub Copilot、Grok、Cursor、OpenCode、Kimi Code、Qoder 和 Operon Agent（使用内置的 Agent Harness）都能在这里使用。Project 负责规划工作，并在任意一台机器上分成多个线程并行执行；Bot 是长期保留的角色，可以私聊、安排定时任务，也能从 Slack 或 Telegram 联系。

## 安装

从网站的[直接下载链接](/download)拿最新版。桌面版可选 macOS（Apple Silicon 或 Intel）、Windows x64 和 Linux x64（AppImage 或 Debian 安装包）。也可以通过[移动端](mobile)或[网页端](remote-access)远程连接。

## 建第一个工作区

1. 打开 Operon，左侧边栏里能看到 **Repositories**。
2. 点旁边的 **+**，选择你的项目文件夹。
3. 仓库会出现在侧边栏，下面列出它的工作区和对应的 git 分支。

仓库可以加很多个，随时在它们的工作区之间切换。每个工作区各自盯着自己的 git 状态，实时显示改了多少行、删了多少行。

## 接上一个 Agent

本机装好的 CLI Agent（Claude Code、Codex、GitHub Copilot、Grok、Cursor、OpenCode、Kimi Code、Qoder），Operon 会自己找到。要是没找着，去 **Settings > Agents** 手动填一下 CLI 路径。

Windows 下进入 **Settings**，选择 Claude Code 或 Codex。CLI 路径设置会列出本机的 Windows 安装项。要用已有的 WSL 环境，点击对应发行版的 **Scan WSL**，选中找到的 CLI 并保存。扫描可能会启动该发行版。无需配对或额外安装，新对话使用选中的 CLI 及其已有登录，旧对话沿用原来的安装项。

使用 WSL 时，请保留 Windows 互操作功能，供 Operon 内置工具使用。工作区可选同一发行版中的目录，或使用默认挂载位置的 Windows 磁盘，例如 `/mnt/c`。

Antigravity 需先安装 `agy` CLI，再到 **Settings > Agents > Antigravity** 检查登录。Operon Agent 的模型访问在 **Settings > AI Providers** 配置。

## 第一次对话

1. 在侧边栏选一个工作区。
2. 聊天面板在中间打开。在输入框上方的下拉框里选 Agent 和模型。
3. 输入内容，回车发送。
4. 回复是一边生成一边显示的。

当 AI 需要读文件、写代码或执行命令时，它会调用工具。视你的权限模式而定，可能会显示审批请求。可选操作取决于 Agent 和工具；待处理请求也会出现在 Focus。

## 界面速览

窗口分成左侧边栏和中间的工作区，另外还有两个随用随开的面板：

- **左侧边栏** — Focus 和搜索，New chat、Board、Schedule、Plugins 和 Apps，下面是你的 Projects、Bots、Channels 和 Repositories，再往下是最近的对话。最底部是 Settings，以及 Claude 和 Codex 的剩余额度。技能在 Plugins 里管理。点左上角的面板按钮可以收起来，旁边的箭头（或 ⌘[ / ⌘]）用来后退和前进。
- **中间** — 主标签区，聊天、文件预览和 diff 都在这儿。
- **右侧面板** — 从中间区域旁边滑出来的标签面板，⌘\ 开关。
- **底部面板** — 从底下滑上来的标签面板，⌘J 开关。

右侧和底部面板共用一套标签系统。下面这些标签在哪个面板都能开，可以拖动排序，也可以从一个面板拖到另一个：

- **Files** — 文件树，支持直接预览。
- **Review** — 当前工作区的多文件 git diff。
- **Browser** — 内置浏览器。
- **Terminal** — 一个 shell，起始目录就是当前工作区。

每个工作区都记着自己开过哪些标签，切回来时原样恢复。

## 不只是一对一聊天

Operon 不止是个聊天框。基本对话用顺手之后，可以看看这些：

- **[Projects](projects)** — 一个主对话规划工作，再把工作分成线程跑在你的各台机器上。
- **[Bots](bots)** — 长期保留的角色，有自己的私聊、记忆、定时任务，以及 Slack 或 Telegram 连接。
- **[频道](channels)** — 类似 Slack 的共享空间，多个 Agent 和人围绕一个主题一起干活。
- **[任务](tasks)** — 所有仓库共用的任务看板，你和 Agent 一起建任务、派活，活儿在独立的 git 分支上跑。
- **[OperonSpec](sdd)** — 用于较大的改动：几个模型分别设计，你批准一份，再拆成任务，由另一个模型审查。
- **[浏览器](browser)** — 内置浏览器，可以在网页元素上写批注，直接发给 Agent。
- **[工作流](workflow)** — 用画布搭建流水线，也可以在聊天中让 Agent 编排工作流。

文档用语言按钮切换；应用语言在 **Settings > Appearance** 设置。

# Electron webview 输入隔离实验

2026-12-16，macOS arm64，Electron 45.6.1，Chromium 156.0.8078.129。
选择依据是 [npm 上周各版本下载量](https://api.npmjs.org/versions/electron/last-week) 在取样时 45.6.1 为 1,273,440，45 系稳定版合计 5,930,417。下载量包含 CI，无法据此确定装机量或稳定性。长期使用应跟踪 [Electron 支持周期](https://www.electronjs.org/docs/latest/tutorial/electron-versioning) 和补丁更新。

## 原型范围

测试版在隔离的 macOS arm64 Electron 副本中做了原生指令级改动并临时签名。只用于本地空白测试页，不要加载真实账号或分发。以下数据仅记录原型。正式源码补丁、构建和验收流程见 [macOS Electron](../../native/electron/README.md)。

- CDP 的键盘、文本和组字命令在开启焦点模拟时保留目标 widget，避免重新选择宿主的输入框。
- 让收到 CDP 输入的目标页面获得渲染层焦点。首版缺少这一步，只有 30/60 个 Agent 字符进入网页。
- 网页继续接收调试器鼠标按下事件，跳过将宿主焦点切给网页的步骤。普通鼠标路径仍可切换焦点。
- 原型复用了 Emulation.setFocusEmulationEnabled，作用范围包括其他打开焦点模拟的页面。产品版应限定到 Agent 控制的内置标签，并验证导航、调试器断开和接管时的状态清理。

- 网页首尾用 Tab 或 Shift+Tab 越界时，如果用户仍在外层输入，焦点会在网页内循环。用户点击网页取得焦点后保留原生切换行为。源码补丁还额外排除了 fenced frame，实验副本没有验证这种页面。
- Operon 内置浏览器的 IAB 请求处理器仅允许 Input.dispatchMouseEvent、Input.dispatchKeyEvent 和 Input.insertText。触摸命令在进入 Electron 前会被拒绝。外部 Chrome 和 MCP Apps 保持原有处理方式。

## 复测

在仓库根目录执行，ELECTRON 指向要测试的本地可执行文件。自动测试只使用隐藏窗口、临时 profile 和本地页面。退出码 0 表示全部所选用例通过，1 表示存在失败断言，2 表示脚本异常或超时。

```sh
"$ELECTRON" native/electron/probe.cjs
"$ELECTRON" native/electron/probe.cjs --iab --edges
"$ELECTRON" native/electron/probe.cjs --iab --manual
```

--iab 使用仓库内的 esbuild 加载实际 IabBackend 请求处理器，通过实际 Electron 驱动连接本地 webview。需要先安装项目依赖。直接检测 Chromium 触摸行为时，额外传入 --raw-touch。该用例绕过应用层限制，预期仍会失败。Agent 组字测试也会直接调用原生接口，用于单独验证 Chromium。

手测窗口会等待两秒，再向网页输入 120 次 A。只在上方聊天框输入测试用 U 或中文，观察是否失焦、漏字或串字。手测模式不会回读草稿或输出输入内容。测试时不要输入敏感内容。

## 结果和限制

results.jsonl 前九行和接下来九行分别记录原版和原型的对照结果。第 19 行汇总旧原型的五轮核心测试。第 20 至 30 行记录加入 Tab 修复和 IAB 白名单后的结果，连续三轮输出一致。每轮分别测点击和脚本聚焦，每个场景发送 150 个模拟用户字符和 100 个 Agent 字符，断言内容、顺序、点击次数和失焦次数。还包含双向组字、非调试器鼠标按下和关闭焦点模拟后的行为。

- 宿主 CDP 模拟用户按键和中文组字。非调试器点击使用 Electron sendInputEvent。仍需物理键盘、系统中文输入法、真实接管和 Operon 整体联调。
- 新原型通过全部 11 项联调检查，包括同源 iframe、Tab 正反向循环、中文组字、触摸拒绝和接管后返回聊天框。跨进程 iframe 仍需验证。
- 循环运行中偶见 `Message 2 rejected by interface blink.mojom.Widget`。没有观察到渲染进程异常退出，原因待查。此记录只覆盖本机原型，不代表正式构建的稳定性。

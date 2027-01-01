# operon 设计准则

改任何界面都按这份文件写，也按这份文件查。每条规则有编号，review 时直接引用（例："违反 T2"）。

- 第 1–10 节的范围是桌面端。手机端共用颜色、边框、阴影、文案规则，字号和行高另有一套；页面怎么铺、按钮怎么浮见第 11 节。
- 标 ⚙ 的规则由 `npm run check:design` 自动检查，其余靠看截图。
- 颜色、阴影、圆角的取值和原理在 `CLAUDE.md` 的 UI Design Guidelines 和 `docs/frontend-implementation/02-styling-system.md`，这里只写"该用哪个"。
- 标"待对齐"的条目，现有代码还没做到。新代码按准则写；改到旧组件时顺手对齐，不做全局替换。

## 0. 三条原则

1. **内容第一，外壳安静。** 层级靠灰度差和浅边框，不靠阴影、颜色和大字号。
2. **同一件事只有一种样子。** 动手前先找第 8 节的共用组件；没有就先抽出来，不要在页面里再画一个。
3. **每个状态都要设计。** 空、加载、失败、内容很长、窗口很窄、键盘操作，缺一个就没做完。

## 1. 文字 T

**T1 一屏只用一种无衬线字体。** 界面、输入框、对话正文同一个字体，代码用 `--font-code`。字体是系统自带的（Mac 上是 SF），只在 `globals.css` 的 `--font-sans` 定义一次。组件里不写 `font-sans`，继承 body。

**T2 ⚙ 字号只用这几档。** 不写 `text-[Npx]` 的其他值。

| 角色 | 写法 |
|---|---|
| 正文里的大标题（每页最多一个） | `text-xl font-semibold`（20px） |
| 标题栏里的页面名、面包屑 | `TitlebarTitle` / `TitlebarCrumb`（13px） |
| 弹窗、详情标题 | `text-base font-semibold`（16px） |
| 分组标题 | `text-sm font-semibold`（14px） |
| 正文、列表行、按钮 | `text-sm`（14px） |
| 次要列表、紧凑卡片 | `text-[13px]` |
| 说明、元信息 | `text-xs`（12px） |
| 侧栏分组名、徽标 | `text-[11px]`（可读文字的下限） |
| 计数角标里的数字 | `text-[10px]`（唯一用途） |

**T3 ⚙ 要读的字对比度 ≥ 4.5:1。** 浅色下 `text-muted-foreground` 是 4.9:1，再降透明度就不合格：`/80` 3.3、`/70` 2.8、`/60` 2.4、`/50` 2.0、`/40` 1.7。文字只有这几档：

| 档 | 写法 |
|---|---|
| 主要 | `text-foreground`、`text-foreground/85` |
| 次要：说明、编号、日期、分组名 | `text-muted-foreground` |
| 对话里的步骤行 | `text-step`（各主题 3:1 以上，默认约 3.4:1，唯一的例外：让正文从步骤里跳出来，2026-12-30 用户定） |
| 占位符、禁用 | `text-muted-foreground/70`（占位符里不放必须看到的信息） |

`/60` 及以下只给装饰图标和分隔符。想让次要信息更安静，用小一号的字或挪到行尾，不要调淡。

**T4 数字用 `tabular-nums`**，同列的编号、日期、时长要对齐。

**T5 截断要能分辨。** 用 `truncate`（tab 用 `title-fade`）加完整内容的 `title`；一列里截断后出现两个一样的名字，就加宽或把有区别的部分放前面。生成的标题在词边界截断并加 `…`。

## 2. 间距与对齐 S

**S1 4px 网格。** 常用 4 / 6 / 8 / 12 / 16 / 24 / 32。

**S2 高度分档，同一行、同一组必须一致。** 侧栏主入口 32，列表行 28 或 32，工具栏和设置行控件 32（`h-8`），弹窗表单 36（`h-9`），标题栏和 tab 条 40（`h-10`）。

**S3 同一列表的文字从同一条竖线开始。** 图标放进固定宽度的槽里，图标大小不同也不改变文字位置。编号列给固定宽度，标题才能对齐。

**S4 图标尺寸**：行内 14，列表和导航 16，空状态 20–24。图标和文字的间距用父级 `gap-*`，不给图标加 `mr-*`。

**S5 靠近表示同组。** 组内间距小于组间间距。对话里步骤行与相邻段落至少 8px。

**S6 内容宽度**：对话和文档 `max-w-3xl` / `max-w-4xl`，设置 `max-w-4xl`，看板铺满。

**S7 切换页面或 tab 时内容不能横移。** 会出现滚动条的页面容器加 `[scrollbar-gutter:stable]`。

## 3. 颜色与表面 C

**C1 ⚙ 颜色只用语义 token。** 状态用 `status-*`，增减行用 `diff-*`，量表用 `accent-*`。允许调色板的只有类别色（见 CLAUDE.md）。

**C2 ⚙ 边框只有 `/40`、`/50`、`/60`，暗色 `/35`。** 不写裸 `border-border`、`border-input`、`border-sidebar-border`。

**C3 ⚙ 阴影只用** `shadow-card / input / float / modal / drawer / tab`。

**C4 ⚙ 圆角按尺寸**：4 徽标、6 行内小按钮、8 控件、12 卡片、圆形。不新增 `rounded-sm`、`rounded-2xl`、`rounded-3xl`、`rounded-[N]`。

**C5 ⚙ 悬停只能更明显。** 按钮用 `*-hover` / `*-active`，行用 `row-hover` / `row-selected`，不写 `hover:bg-xxx/60`。

**C6 选中态只有一种：`bg-row-selected`。** 侧栏、设置左列、弹窗里的列表都一样，不给选中项加卡片边框或阴影。例外是分段控件的滑块。

**C7 品牌紫只用于**发送按钮、聚焦强调、品牌图标。一屏里最多一个品牌色按钮。

**C8 动的表示在忙，点表示要你来看。** 运行中的标题用 `text-foreground/70 shimmer` 扫光（选中的行也调暗，深色下接近纯白的字扫光看不出来），不加小点；小点只给"等你处理"（`bg-accent-warm`）和"有新回复"（`bg-tint`）。里面的行已经在扫光时，上一级不再动。

## 4. 页面结构 L

**L1 标题栏（`h-10`）写"我在哪"。** 一级页面写页面名，详情页写面包屑 `Bots › Atlas`，点上一级返回。不要另加一行返回箭头。都用 `app-shell/TitlebarCrumbs.tsx`；详情组件嵌在列表页里面时，用 `TitlebarDetail` 把自己的面包屑和按钮放进标题栏。

**L2 一级页面的名字只出现一次。** 标题栏写了，正文就不再重复（标题栏是切换标签的页面除外，如 Plugins，正文写当前标签的标题）；设置页的标题和第一个分组名不要相同。侧栏写什么，页面就叫什么（不能一处 Schedule、一处 Schedules）。

**L3 标题栏右侧只放对当前页面有效的操作。** 进入详情后，列表的筛选要收起来。

**L4 任何面板组合下，对话区不小于 `CENTER_CONTENT_MIN_WIDTH`（360px）。** 放不下时，后打开的面板改成浮层，或先收起另一个。用 1440、1280、1024 三种宽度，把右侧面板、Session 面板、侧栏全打开检查。

**L5 点当前已选中的导航项，回到该页面的首层**，并保留筛选条件。

**L6 空状态要给出下一步，不能只放 logo。** 一般是图标 + 一句话 + 一个主操作；按钮自己就能说清楚时（工作区没有打开的对话 → 只放 New chat），去掉图标和那句话，别写"这里是空的"这种看一眼就知道的话。

## 5. 组件 K

**K1 按钮**

| 用途 | 写法 |
|---|---|
| 主操作（每个区域一个） | `variant="secondary" size="sm"` |
| 次要、取消、刷新 | `variant="ghost" size="sm"` |
| 确认删除 | `variant="destructive" size="sm"`，只出现在确认弹窗里 |
| 发送消息 | `variant="brand"` |

`variant` 必须写出来。省略时是黑底的 `default`，会比主操作还抢眼。黑底只留给一处：智能体停下来等你批准或回答时的"允许"按钮。

**K2 按钮位置固定。** 弹窗用 `DialogFooter`，右对齐，取消在左、主操作在右。设置页的保存放在该分组右下角。

**K3 能立即生效就不要保存按钮。** 开关、下拉、分段控件改了就存；要打字的才用 Save，没改动时禁用。

**K4 禁用要说明原因。** 按钮不可点时，用 `title` 或旁边一行小字写清缺什么，例如 "Choose a repository"。

**K5 ⚙ 删除类操作统一用应用内确认弹窗。** 写法是 `if (!(await confirmDialog({ title, description, confirmLabel, destructive: true }))) return`（`lib/confirm-dialog.ts`）。不用 `window.confirm` / `alert`，也不用"再点一次删除"。标题写对象，按钮写动词（Delete bot）。能撤销的操作直接执行，再给带 Undo 的提示。

**K6 三种切换各司其职。** 切面板用 `Tabs`；2–4 个选项的单选用 `SegmentedControl`；打开的东西（对话、文件、面板里的页）用 tab 条，外观只有 `app-shell/tabs/tab-styles.ts` 一份：选中 `bg-row-selected`，宽度随标题变化，上限 176px，放不下的标题在末尾淡出（`title-fade`，不用省略号；放得下的不淡），关闭按钮常驻，当前 tab 自动滚进视野。

**K7 输入区同一套。** 对话、频道、Bot、评论的附件图标、发送图标、占位符颜色要一致。

**K8 表单**：外观来自 `ui/form-styles.ts`，成组的选择收进 `FieldPanel`。必填项缺失时在该字段标出来。

**K9 卡片只用于独立的、可点开的对象。** 不卡片套卡片；设置分组不是卡片。

## 6. 交互 X

**X1 ⚙ 能点的就是 `<button>` 或 `<a>`。** 不给 `div` 挂 `onClick`；拖拽等特殊情况要补 `role`、`tabIndex` 和键盘操作。

**X2 只有图标的按钮必须有 `aria-label` 和提示。** 开关要有可读名称。点击区 ≥ 24×24，图标可以更小。

**X3 键盘走得通。** Tab 顺序和视觉顺序一致，有 `focus-visible` 环；菜单能用方向键；弹窗关闭后焦点回到触发它的按钮。

**X4 不能丢用户打的字。** 弹窗里有内容时，按 Esc 或点外面要先询问，或自动保留草稿。

**X5 悬停才出现的操作必须有第二个入口**（右键菜单、"…" 菜单或详情页）。侧栏里的对象支持右键菜单；界面文字加 `select-none`，右键不应选中文字。

**X6 反馈时间**：按下立即有变化；超过 300ms 显示加载；整块加载用骨架屏，按钮里用 `Loader2`。失败要写原因和重试，不只弹一下提示。

**X7 ⚙ 动效**：颜色 150ms，浮层和展开 200ms，面板 300ms。只过渡需要的属性，不写 `transition-all`。遵守 `prefers-reduced-motion`。

**X8 浮在内容上的按钮不能把字切成两半。** 用 `liquid-glass`，或放在内容下方的留白里。

## 7. 文案 W

**W1 ⚙ 界面英文一律句首大写**：New task、Interface font。专有名词除外（Claude Code、GitHub、Computer Use、Broker、Local Network）。

**W2 ⚙ 省略号用 `…`**，不用三个点。

**W3 同一个东西一个名字。**

| 用 | 不用 |
|---|---|
| Agent（Codex、Claude Code…） | Adapter、Provider |
| Bot（自己建的助手） | Agent |
| AI provider（只指模型供应商） | — |
| Repository | 用 Project 指代码仓库 |
| Project（只指逻辑项目） | — |
| Schedule | Job、Cron |
| Task | Card、Issue |

**W4 按钮写"动词 + 对象"，从入口到提交用同一个词**：New schedule → Create schedule。

**W5 说明写用户得到什么**，不写内部实现（"Injected into the agent's system prompt" 这类不要）。

**W6 列表和标题显示对象自己的名字。** 任务对话显示任务标题，不显示提示词开头（"You've been assigned task #8: …"）。

**W7 时间统一走 `lib/format.ts`。**

## 8. 共用组件

| 需要 | 用 |
|---|---|
| 加载、失败 | `ui/load-state.tsx` |
| 没有内容（L6） | `EmptyState`（`ui/empty-state.tsx`） |
| 状态标签 | `StatusBadge`（`ui/status-badge.tsx`）；行首图标块用同一份 `STATUS_TONE` |
| 只有图标的按钮（X2） | `IconButton`（`ui/icon-button.tsx`） |
| 打开或开始一样东西的方块 | `LaunchTile`（`ui/launch-tile.tsx`） |
| 右键菜单（X5） | `ui/context-menu.tsx`；侧栏的行用 `project/sidebar-menus.tsx` |
| 标题栏的页面名和面包屑 | `app-shell/TitlebarCrumbs.tsx` |
| 删除等操作前的确认 | `confirmDialog()`；弹窗里还要放别的内容时用 `ui/confirm-dialog.tsx` |
| 设置分组、设置行 | `SettingsSection`、`SettingsRow` |
| 打开的东西的 tab 条 | `app-shell/tabs/tab-styles.ts` |
| 按钮旁的快捷键提示 | `CommandKeys`（`app-shell/tabs/ShortcutBadge.tsx`，跟着用户改键变） |
| 目录页（搜索 + 新建 + 列表） | `coordinator/Directory.tsx` |
| 对话里的步骤 | `TraceLine` |
| 表单 | `ui/field.tsx`、`Input`、`Textarea`、`SelectTrigger`、`SearchInput` |
| 图标 | `ProviderIcon`、`AgentAvatar`、`LogoImage` |
| 增减行数 | `review/DiffStats.tsx` |

## 9. 性能与代码 P

**P1 整页组件用 `lazyPage()`（`lib/lazy-page.ts`）加载**，首屏只带侧栏和对话。不要写 `manualChunks` 把第三方库合成一个包。

**P2 一个文件一个职责，超过 800 行就拆。** 先拆出互不依赖的子组件，再拆 hook。

**P3 store 只选需要的字段**；流式输出时只有正在变化的那条消息重渲染。

**P4 长列表用 `content-visibility` 或虚拟化**；动画只动 `transform` 和 `opacity`。

**P5 图标不用带模糊滤镜的 SVG；`@container` 不包长内容。**

**P6 新代码不手写 `memo` / `useMemo` / `useCallback`。** React Compiler 会给组件和 hook 自动加缓存（测试里也开着）。它有把握才处理，处理不了的会原样跳过，用 `npm run check:compiler` 查：新写的组件出现在里面，先改写到能处理，改不了再手写。旧代码里的不用专门去删。

**P7 渲染时只读 props、state 和 hook 的返回值。** 编译器按"读到的值变没变"决定要不要重算，读别处的东西会一直停在第一次的结果：

- 现在几点：`useNow(running)`（每秒）、`useRelativeTime()`（"5m ago"），不在渲染时调 `Date.now()` 或 `formatRelativeTime`。
- store：`useStore(store, selector)`，不在渲染时调 `getState()`。
- 换对象就重来：给组件加 `key`，不靠 `useMemo(() => createX(), [chatId])` 里那个没用到的 `chatId`（`check:compiler` 会报）。

数据请求、store、类型的规则见 `CLAUDE.md`。

## 10. 交付前检查

1. `npm run check:design`，必须是 0 违规。确实有理由的例外，在那一行或上一行写 `// design-ok <规则编号>: <原因>`（例如 `// design-ok C4: the shape of an app icon at any size`），原因要说明为什么这里不适用，不能只写"例外"。改了组件或 hook 再跑 `npm run check:compiler`（P6）。
2. 截图：浅色、暗色各一张；1440 和 1024 宽各一张。
3. 逐项看：
   - [ ] 页面标题、选中态、按钮位置和相邻页面一样（L1、L2、C6、K2）
   - [ ] 最淡的那行字看得清（T3）
   - [ ] 左边缘和文字起点对齐，同一行控件等高（S2、S3）
   - [ ] 空、加载、失败、超长名字四种情况都看过（L6、X6、T5）
   - [ ] 所有面板打开时，对话区仍然能用（L4）
   - [ ] 只用键盘能完成主要操作，Esc 不丢内容（X3、X4）
   - [ ] 打开弹窗时没有多余的焦点环
   - [ ] 新增的文案符合第 7 节
   - [ ] 手机上也有的页面，按第 11 节在手机上看过

## 11. 手机端 M

依据是苹果的设计规范（Human Interface Guidelines 的 [Materials](https://developer.apple.com/design/human-interface-guidelines/materials)、[Layout](https://developer.apple.com/design/human-interface-guidelines/layout)、[Scroll views](https://developer.apple.com/design/human-interface-guidelines/scroll-views)、[Toolbars](https://developer.apple.com/design/human-interface-guidelines/toolbars)）：**内容是一层，占满整个屏幕；按钮是另一层，用系统的 Liquid Glass 浮在内容上。**

**M1 内容铺满整个屏幕。** 从屏幕最上边到最下边都是页面本身，滚动时从标题栏、标签栏、浮动按钮和底部横条下面穿过去，不在任何一条线上被截断。

**M2 底部什么都不垫。** 浮动按钮和输入框周围不加模糊带、渐变、底色、分隔线，也不做一整条的底部横栏。

- 给底部让出的空间加在**滚动区自己的内边距**上，这样只有滚到底时才看得见；加在外层盒子上，屏幕底部就会一直空一条。
- 留多少不自己算：普通页面用 `useMobileContentBottom()`，有浮动底部按钮的用 `NATIVE_FOOTER_SPACE`，Project 和 Bot 的子页用 `var(--sheet-top)` / `var(--sheet-bottom)`。

**M3 只有上边有淡化。** 时间和标题没有玻璃，直接写在内容上，所以上边用 `TopScrollEdge` 从屏幕边缘淡到没有，不能有看得出来的下沿。有系统标题栏的页面由 `MobileHeader` 自动画，不要再手写渐变。手机上 `scroll-fade-y` 不起作用。

**M4 有系统控件就用系统控件（iOS）。**

| 要什么 | 用什么 |
|---|---|
| 标题栏、返回、右上角按钮和菜单 | `MobilePageBar` / `MobileHeader` |
| 标题下面的分段切换 | `MobilePageBar` 的 `segments` |
| 底部的主要操作 | `MobilePageBar` 的 `footer`，最多两个按钮 |
| 列表页的搜索 | `MobileHeader` 的 `search`（在标题栏里，不在页面里再放一个搜索框） |
| 写消息、写评论 | `NativeChatComposer` |

玻璃不染色、不加底色和描边。小按钮后面的字会和按钮上的字叠在一起，只在按钮自己的形状里加一层模糊，不能超出按钮。

**M5 第一行离标题栏 0.75rem（卡片、分组标题）或 0.5rem（列表行）。** 标题栏有多高用 `useFloatingHeaderOffset()` 取，不写死。

**M6 改动行数用彩色**：`text-diff-add` / `text-diff-remove`，系统控件里也一样；是 0 的那一边不显示。

**M7 长按按钮和列表行不会选中文字**（`globals.css` 统一处理）。正文、代码和消息可以选。例外是 Bot 对话的气泡：长按弹出 Copy / Select text 菜单（`MessageMenu`），要选一段话走 Select text 打开的面板。

**M8 Android 和浏览器没有这些系统控件，用网页版。** 上面的组件会自己切换，页面里不写平台判断。网页自己画的浮动控件用 `liquid-glass`，M1、M2 照样适用。

**M9 从左边缘滑动返回只有一种样子：整页跟着手指向右移出，底下是上一页。** 每个整页都要做到（`usePageBack`，或给 `useBackHandler` 传 `preview`），不加箭头、圆圈之类的提示。底部面板和弹窗不是页面，不响应侧滑。

**交付前**：在 iPhone 模拟器里用手指滑动的方式从顶滚到底，停在中间看一次、停在最底看一次，浅色暗色各一遍。改滚动位置的脚本测不出"滑动时下面像被盖住"这类问题。填表的整页（如新建任务）可以保留网页标题栏的 Cancel / Create。

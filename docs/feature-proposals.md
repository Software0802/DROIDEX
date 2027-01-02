# 新功能提案

供挑选的 5 个新功能，按“价值与工作量之比”从高到低排列。只提方案，没有改代码。

核对基准：官方 `main` 的 `56aeb2f`（比 1.8.4 新），以及 2026-12-30 当天所有打开的 pull request 和 issue。文中的文件和行号都以这个提交为准。结论来自读代码，没有运行新版实测。

工作量：**小**，改几个文件，不动跨进程协议；**中**，跨两层或要加新界面；**大**，要改 Project 的运行状态和恢复逻辑。

## 一览

| # | 功能 | 一句话 | 工作量 |
| --- | --- | --- | --- |
| 1 | 额度用完，换个 agent 接着聊 | 聊天卡在额度上时，一键带着上下文转到另一个 agent | 小 |
| 2 | Project 之间的防护 | 碰别的 Project 的文件和聊天记录前先问你 | 先做小的一步，完整版为中 |
| 3 | 在截图上圈画 | 发送前直接在截图上画框、箭头、写字 | 中 |
| 4 | 所有 Project 的待办页 | 一页看完并回答各个 Project 等你的事 | 中 |
| 5 | 暂停 Project | 先停下一个 Project，把额度让给更急的 | 大 |

**建议先做第 1 个。** 后台已经支持把对话交给另一个 agent，缺的主要是入口；你又常碰到额度用完，做完马上用得上。如果你现在更在意 Project 互相影响，就先做第 2 个的第一步，它也很小。

## 1. 额度用完，换个 agent 接着聊

**问题。** 普通聊天碰到额度上限时，输入框上方只有“Manage usage”，个别情况多一个“Switch model”，而且只能换同一个 agent 的模型（`src/components/composer/UsageLimitTab.tsx:51-62`）。聊天开始后就不能换 agent（`src/components/useModelPicker.ts:63`）。现在有一条绕路：开侧边聊天、选另一个 agent、问一句，再点“Continue as chat”（`src/components/sidechats/SideChatDetail.tsx:91-93`、`134`）。但额度提示里没有说，要走好几步，第一句还会被当成“关于这段对话的提问”，而不是接着干活。多数人只会等重置，或者新开聊天重新交代。

**你会看到什么。** 额度提示条上多一个“换 agent 继续”。点开后选 Codex、Antigravity 等已登录的 agent，再确认要发的话。新聊天在同一个文件夹打开，读得到之前的对话，并标明从哪个聊天接过来。原聊天保留。

**范围。**

- 做：额度提示条上的入口、agent 选择、新聊天自动打开、来源链接。没发出去的话一起带过去。
- 不做：自动切换；Project 里的任务，它们已经能换 agent 继续。
- 已有基础：`session.fork` 可以指定另一个 agent，会带上对话文字、文件夹和权限级别（`sidecar/src/SessionForks.ts:263-297`）。目前界面上只有侧边聊天用到它（`src/components/sidechats/useAskSideChat.ts`）。
- 缺的部分：跨 agent 的新聊天目前不会自动打开，需要补上（`src/hooks/storeSessionArrivals.ts:138-149`）。

**涉及文件。** `src/components/composer/UsageLimitTab.tsx`、`src/components/composer/UsageTabs.tsx`、`src/components/PromptInput.tsx`、`src/hooks/useForkChat.ts`、`src/hooks/storeSessionArrivals.ts`；agent 选择参考 `src/components/sidechats/SideChatHarnessPicker.tsx`。预计不用改 sidecar。

**工作量。** 小。

**主要风险。** 新 agent 只拿到对话的最后 6 万个字符，每个工具结果最多 2,000 个字符（`sidecar/src/branchPrompt.ts:13`、`sidecar/src/sessionMarkdown.ts:8`），长聊天的开头会丢。界面要说明这一点。接手时读这段对话也会消耗新 agent 的额度。

**为什么值得做。** 直接解决你常遇到的停工，而且最难的部分已经写好。

## 2. Project 之间的防护

**问题。** Project 各有自己的代码副本，但不是互相隔离的。这次就发生了两件事：一个 Project 安装测试浏览器时，删掉了另一个 Project 正在用的共享缓存；还有工作读到了别的 Project 的聊天记录。现状见[附录](#附录project-之间现在隔离了什么)。

**你会看到什么。** agent 要读写另一个 Project 的文件夹，或者翻看各 agent 保存的聊天记录时，先停下来弹出确认，写明是哪个 Project、哪个文件。Project 设置里有一行说明哪些是分开的、哪些是共用的。

**范围。**

- 第一步（小）：启动 worker 时设置 `PLAYWRIGHT_SKIP_BROWSER_GC=1`，正好防住这次的缓存误删；每份任务说明固定加上“不要碰别的 Project 的文件、聊天记录和共享缓存”。
- 第二步（中）：扩展现有的确认机制。它现在会拦“删除自己文件夹以外的东西”，但不拦读取和修改（`sidecar/src/projects/gateNet.ts:67-78`）。新增一类“其他 Project 的内容”，涵盖别的 Project 的代码副本和资料、DROIDEX 数据目录、各 agent 的聊天记录目录；agent 自己的那份除外。
- 不做：虚拟机、容器、单独的系统用户。

**涉及文件。** 第一步：`sidecar/src/projects/ProjectRuntime.ts`、`sidecar/src/projects/leadTools.ts`。第二步：`sidecar/src/projects/gateNet.ts`、`sidecar/src/projects/gateApproval.ts`、`sidecar/src/SessionInteractions.ts`、`packages/protocol/src/projects.ts`、`src/features/projects/projectToolLabel.ts`、`src/features/projects/promptWords.ts`、`docs/projects.md`。

**工作量。** 第一步小，两步合计中。

**主要风险。** 误拦会让 worker 常常停下来等你，所以要先把“自己的文件”认准。各 agent 的效果也不一样：Claude Code 每次用工具前都会经过 DROIDEX；Codex 在沙箱里读文件不会来问，读取就拦不住。新的确认类型只用于自动拦截，不要加进 agent 主动申请的那一类；后者会写进 Project 记录，旧版本读不了。

**它防不住什么。** 这是防误操作的护栏，不是安全边界：

- 命令内部的副作用。DROIDEX 只看得到命令本身，看不到它运行时删了什么。上面那个变量只解决 Playwright 这一种已知情况。
- 藏在脚本里的读取，以及不来询问的 agent 所做的读取。
- 共用的系统登录、钥匙串、Git 设置和工具缓存。给每个 Project 单独的主目录会让各 agent 掉登录，代码里已注明（`sidecar/src/childEnv.ts:2-3`）。
- 共用的账号和额度。一个 Project 用完，其他 Project 也得等。

要真正隔离，只能用不同的系统用户或虚拟机，超出了 DROIDEX 现在的设计。

**为什么值得做。** 问题已经实际发生，而你会同时开几个 Project。第一步成本很低。

## 3. 在截图上圈画

**问题。** 你常用截图说明问题。现在截图发送前只能裁剪（`src/components/media/ImageCrop.tsx`），要指出“就是这里”只能靠文字描述，或者先去别的软件标注。内置浏览器可以在网页上圈画，但截图不行。

**你会看到什么。** 点开输入框里的截图，“裁剪”旁边多一个“标注”：方框、箭头、画笔、文字，可以撤销。保存后缩略图更新，agent 收到的是标注后的图。

**范围。**

- 做：粘贴进输入框的图片；四种工具、一种醒目的颜色、撤销和取消；键盘可操作；输入文字时支持拼音。
- 不做：已发送的图片、按路径附加的原文件（现在的裁剪也不改它们）、图层和再次编辑。

**涉及文件。** 新建 `src/components/media/ImageMarkup.tsx`；修改 `src/components/media/ImageLightboxContent.tsx`、`src/components/composer/ComposerImageViewer.tsx`、`src/components/composer/useComposerDraft.ts`、`src/components/composer/composerDraftPaste.ts`、`src/lib/imageFiles.ts`、`src/components/PromptInput.tsx`。保存沿用裁剪的流程。

**工作量。** 中。

**主要风险。** 图片要重新保存，标注的位置和清晰度必须在缩放后仍然准确。保存时如果马上点发送，要等标注后的图，不能发出旧图。

**为什么值得做。** 每次发截图都可能用到，一个箭头常常胜过几句解释，也减少 agent 改错地方。

## 4. 所有 Project 的待办页

**问题。** 侧边栏只显示每个 Project 有几件事等你（`src/features/projects/SidebarProjects.tsx:201-220`），要知道是什么事、急不急，得逐个点进去。侧边栏的 Activity 视图只收普通聊天，不含 Project（`src/lib/listedChats.ts:9-17`）。

**你会看到什么。** Projects 标题旁有一个总数，点开是一页清单：按 Project 分组，列出待批准的操作、失败和提问，写明任务名和等了多久。可以当场批准、拒绝或回答，也可以跳进那个 Project。下面用一行概括其他 Project 的进展。

**范围。**

- 做：汇总已有的待办、当场回答、空状态和出错状态、键盘操作。
- 不做：批量批准、新的通知、把普通聊天也放进来。
- 与进行中的工作不重复：打开的 #1214 是 macOS 菜单栏里的最近聊天和 Bot；“Fix the needs-you box not opening”只修单个 Project 内点了没反应的问题。

**涉及文件。** 新建 `src/features/projects/ProjectsNeedYou.tsx`；修改 `src/features/projects/SidebarProjects.tsx`、`src/features/projects/InlinePrompts.tsx`、`src/features/projects/waitingEntries.ts`、`src/features/projects/waitingAnswers.ts`、`src/features/tabs/tabStrip.ts`、`src/hooks/persistedUiPreferences.ts`、`src/App.tsx`、`src/lib/lazySurfaces.tsx`。数据和回答命令都已存在，预计不用改 sidecar。

**工作量。** 中。

**主要风险。** 在汇总页批准，容易没看清就放行。每一项都要显示 Project、任务和完整命令。同一件事在两个地方回答时，两边都要立即更新。

**为什么值得做。** 同时跑的 Project 越多，省下的来回切换越多，任务也少一些空等。

## 5. 暂停 Project

**问题。** 每个 Project 最多同时跑 3 个 worker，但这个上限是各算各的（`sidecar/src/projects/ProjectService.ts:53`、`2304-2310`），额度却是大家共用。想让急事先跑，只能逐个停下 agent，或者归档；而归档会结束工作，并丢掉负责人还没读的消息。

**你会看到什么。** Project 菜单里多一个“暂停”，可选“直到我继续”“到额度重置”或指定时间。侧边栏显示已暂停和恢复时间。继续后，各个 worker 在原来的代码副本里接着做。

**范围。**

- 做：停止派新 worker、让正在进行的一步收尾或立即停下、暂存消息和唤醒、手动或定时恢复、重启后保持暂停。
- 不做：按百分比给 Project 分额度、自动决定谁先跑。

**涉及文件。** `packages/protocol/src/projects.ts`、`packages/protocol/src/commands.ts`、`packages/protocol/src/wire/projects.ts`、`sidecar/src/projects/projectStore.ts`、`sidecar/src/projects/ProjectService.ts`、`sidecar/src/projects/ProjectWakeQueue.ts`、`sidecar/src/projects/ProjectRuntime.ts`、`sidecar/src/projects/bridge.ts`、`src/features/projects/ProjectMenu.tsx`、`src/features/projects/SidebarProjects.tsx`、`docs/projects.md`。

**工作量。** 大。

**主要风险。** 暂停可能正好撞上 worker 启动、汇报、等待批准或应用重启。处理不好会重复派工或丢消息。另外，Project 记录的格式检查很严，多一个字段旧版本就读不了整个文件（`sidecar/src/projects/projectStore.ts:252-255`、`294-310`）；用过暂停再退回旧版本，会打不开所有 Project，所以要先想好怎么保存。

**为什么值得做。** 额度紧张时，由你决定先做哪个 Project。它排在最后，是因为改动深，而第 1 个功能已能缓解普通聊天的停工。

## 查过但没有提的

| 想法 | 原因 |
| --- | --- |
| 中文界面 | 正在做：#1216，对应 issue #1195 |
| 提交后自动审查代码 | 已有 issue #28 |
| 菜单栏图标、最近聊天 | 正在做：#1214 |
| Bot 的界面、日历和提醒 | 正在做：#1032 至 #1037、#1047 |
| 额度重置后自动发送排队的话 | 已有；离开聊天或重新加载后的问题在 UX 审查的 C6 里 |
| 搜索所有聊天、定时发送、导入其他工具的聊天 | 已有 |

## 附录：Project 之间现在隔离了什么

### 已经分开的

| 内容 | 现状 | 依据 |
| --- | --- | --- |
| 代码副本 | 在 Git 仓库里，每个 Project 有自己的副本，每个新 worker 也有一份。不在 Git 里的文件夹，Project 直接使用原文件夹 | `sidecar/src/projects/ProjectService.ts:301-325`、`sidecar/src/projects/ProjectRuntime.ts:1713-1719` |
| 分支 | 每个 Project 一条集成分支，每个 worker 一条自己的分支 | `sidecar/src/projects/threadWorkspace.ts:217`、`sidecar/src/projects/ProjectRuntime.ts:1717` |
| 端口 | 每个 worker 分到 10 个端口，不与其他 worker 重复。这是约定，程序仍可占用别的端口 | `sidecar/src/projects/portRanges.ts:7-9`、`54-99` |
| 计划、说明和笔记 | 每个 Project 一个文件夹，Project 工具只能打开自己的 | `sidecar/src/projects/projectFolder.ts:9-13`、`130-140` |
| Library 文件 | 负责人只能搜到自己 Project 的；worker 没有搜索 Library 的工具。普通聊天能搜到所有 Project 的文件 | `sidecar/src/projects/leadTools.ts:614-637`、`sidecar/src/SessionToolServers.ts:201-237`、`sidecar/src/library/libraryMcpServer.ts:452-458` |
| 其他聊天 | 负责人和 worker 都没有读取其他聊天的 DROIDEX 工具；worker 仍可能从磁盘上的记录或屏幕上读到 | `sidecar/src/SessionToolServers.ts:201-205` |
| 负责人的权限 | Claude Code 上的负责人没有读文件和运行命令的工具 | `sidecar/src/providers/claude/claudeOptions.ts:227-230` |
| 删除 | 能识别出的、删除自己文件夹以外内容的操作要先批准 | `sidecar/src/projects/gateNet.ts:74`、`298-310`、`1157-1173` |

### 仍然共用的

| 内容 | 现状 | 依据 |
| --- | --- | --- |
| 主目录和工具缓存 | worker 用你的主目录，npm、Playwright 等缓存都是同一份 | `sidecar/src/childEnv.ts:1-3`、`22-28` |
| 读取文件 | 确认机制不拦读取。Claude Code 的 worker 以完全权限运行，能读你账号可读的任何文件 | `sidecar/src/projects/gateNet.ts:67-78`、`sidecar/src/projects/ProjectRuntime.ts:1769-1772` |
| 修改文件 | Codex 的沙箱默认只让写自己的文件夹和临时目录；Claude Code 没有这层限制 | `sidecar/src/providers/codex/codexApprovals.ts:37-43`、`72-83` |
| 聊天记录 | 各 agent 把所有 Project 的聊天存在自己的同一个目录下 | `sidecar/src/nativeSessionImport.ts:255-262`、`sidecar/src/droidexPaths.ts:22-24` |
| 记忆 | 个人偏好对所有 Project 生效；同一个仓库的 Project 共用仓库记忆 | `sidecar/src/library/LibraryMemory.ts:560-568` |
| Git 仓库 | 同一个仓库的多个 Project 共用提交、分支列表、stash 和仓库设置 | Git worktree 的固有行为 |
| 浏览器登录 | 使用同一浏览器档案的页面共用登录状态 | `electron/browserProfiles.cjs:80-90` |
| 电脑操作和外部服务 | worker 可以使用电脑操作工具，也会带上你配置的 MCP 服务，不分 Project；电脑操作另有自己的应用授权 | `sidecar/src/SessionToolServers.ts:219-235`、`326-343` |
| 账号和额度 | 按 agent 的登录账号计算，不分 Project | `sidecar/src/projects/ProjectRuntime.ts:1591-1596` |
| 后台进程 | 所有 Project 由同一个 sidecar 管理，记录在同一个文件里 | `sidecar/src/projects/projectStore.ts:282-284` |

# 多个 Bot · 三个完成条件核对

基线 `be7a5b470`。只读产品代码，只用临时资料和假运行时。没有打开应用，没有用真实账号或 CLI。
「实测」= 跑过；「读码」= 只读了代码。

## 结论

| 完成条件 | 结果 |
| --- | --- |
| 各 Bot 的对话、记忆、任务互不相串（切换、暂停、删除后也一样） | **窗口命令、会话工具、记忆、界面切换：实测不串。有一个漏洞：Bot 用自己的读写文件和命令行步骤能直接碰另一个 Bot 的存档，不弹卡。** |
| 旧单 Bot 的 bot.json 原样成为第一个 Bot | 通过 |
| 搬家导入带上新 Bot 资料 | 通过 |

## 1. 现有测试（下面 10 个文件共 88 个用例，全过）

| 证明什么 | 文件 | 用例名 | 没盖住的 |
| --- | --- | --- | --- |
| 对话、记忆、任务隔离；暂停、删除后 | `sidecar/src/bot/Bots.test.ts` | `a Bot reads only its own chat, memory and tasks, also after a pause and a removal` | 只查了“新 Bot 读第一个”一个方向，新 Bot 是空的；不含切换 |
| 别的聊天碰不到 Bot 的聊天 | `sidecar/src/SessionManager.botBoundary.test.ts` | `ordinary commands, tools, history and startup can neither list nor reach a Bot chat` | 调用方不是 Bot |
| 定时任务按 Bot 分 | `sidecar/src/automations/AutomationManager.test.ts` | `Bot runs automations below High in chats of their own, pauses any, and moves them with its folder` | 没有 `botId` 的旧记录 |
| 旧 bot.json 原样成为第一个 | `sidecar/src/bot/Bots.test.ts` | `the saved Bot becomes the first one with everything it had` | 旧文件是用现在的代码造的。补查：`git diff a9a41c59d^ be7a5b470 -- sidecar/src/bot/botStore.ts` 只加了 4 个可选字段（`createdAt`、`pinnedAt`、`notifies`、`removing`），版本仍是 2；第一个 Bot 的文件夹名规则没变。从打包用的 `56ffb3efd` 到多 Bot 之前，`botStore.ts`、`wire/bot.ts` 没改过 |
| 搬家处理每个 Bot | `electron/profileImport.test.cjs` | `holds what would start by itself and leaves the old data alone` | 不查能否读出、不查第二个 Bot 的 Claude 原生对话 |

同批还跑了 `bridge.test.ts`、`SidebarSessions.test.ts`、`SessionInteractions.bot.test.ts`、`src/features/bot/client.test.ts`、`botLibraryAuthorization.test.ts`、`libraryMcpServer.test.ts`。

## 2. 实测补的部分（脚本和原始输出在 `tasks/T90/probe/`）

| 试了什么 | 实际结果 |
| --- | --- |
| 两个 Bot 都有记忆、对话、任务，双向读；暂停第二个、暂停第一个、重启重载后再读 | 各看得到自己的，对方的 0 处 |
| 删掉第二个后用它的编号读；同名新建一个再读 | 都读不到旧内容，存档只剩 `bot.json` |
| 第一个 Bot Home 身份调 `session_list / history / read / send / stop / restore / search` 指向另一个 Bot 的聊天 | 列表里没有，`history / read / send / stop / restore` 全部拒绝 `No sidebar chat has that id`。对照读用户自己的聊天时过了身份检查，停在假运行时没有历史记录上。`search` 连用户的聊天也没搜到，说明不了什么，搜索按读码算 |
| 一个 Bot 写共享记忆、另一个 `memory_search` | 写被拒，搜到 0 条 |
| 切换：两个窗口客户端共用连接；面板状态；草稿键 | 消息、暂停状态、实时输出（`bot.chat.live` 不带 `botId`，按聊天编号分）都不过界，面板和聊天草稿按 Bot 分（任务草稿按随机任务编号分，读码：`JobPage.tsx:163`、`botTools.ts:561`） |
| 按两个 Bot 的真实目录搬家，再用产品代码读 | 两个 Bot 的名字、形象、职责、记忆、置顶、工作文件夹、Claude 原生对话都带过去，旧资料未改 |

两个 Bot 的双向读只查了窗口命令的回复，没有搜提示词和 Bot 工具结果。读码：一个 Bot 的服务能看到别的 Bot 的记录（`BotService.ts:1276`、`:1647-1657`），用处是拦两个写手改同一批文件、合算额度，只回一句“另一个 Bot 在改这些文件”，不带内容。

## 3. 发现

### 3.1 漏洞：原生步骤能读、改、删另一个 Bot 的存档和文件夹（建议修）

触发：建第二个 Bot。在任一 Bot 对话里让它读 `~/.factory/droidex/bot/` 下另一个 Bot 的 `.json`（第一个是 `bot.json`），或 `cat` 它。

实测 DROIDEX 的放行判断（用代码实际使用的存档目录）：

- `Read`、`Glob`、`Grep` 指向另一个 Bot 的存档：Home、writer、reader 三种会话在 autonomy off 下都不审。
- 第一个 Bot Home 的 `Edit` 另一个 Bot 的存档、`Write` 进它的文件夹、`cat` 存档、`rm -rf` 文件夹：全部不弹卡直接放行。

存档是明文 JSON，含对话、记忆、任务。定稿方案第 4 节写的是“凡是 DROIDEX 看得见的步骤，指向别的 Bot 的文件夹或存档时会被拒绝”，现在只有派子会话选文件夹时拒绝。
没做：真实 CLI 实际执行这一步。以上是每步问 DROIDEX 的工具（Claude Code、Droid）；Codex 另有自己的沙箱（`botRoles.ts:22-26`），没查。
代码注释本来就写明这道判断只看命令、不做隔离（`childSteps.ts:66-70`）。

位置：

- `sidecar/src/bot/botMcpServer.ts:668`、`:691-703`：读类步骤免审，不看路径。
- `sidecar/src/bot/decisions.ts:1127-1131`、`botRoles.ts:20`：Home 固定 `high`。
- `sidecar/src/bot/childSteps.ts:72-79`：`high` 时不看路径。
- `sidecar/src/bot/childFolder.ts:32` 的 `requireNotAnotherBots` 只在 `childLaunch.ts:468` 用到。

最小修法（未做）：在放行判断里，路径落在存档目录或别的 Bot 的文件夹时一律拒绝，免审读取也过这一步。命令行里拼出来的路径仍挡不住，这不是磁盘沙箱。

### 3.2 要你定：Bot 写的文件会进共享文件库

实测：第二个 Bot 用 `artifact_search` / `artifact_read` 读到了第一个 Bot `artifact_save` 的内容。文件库不按 Bot 过滤，脚本直接调用收录函数后，写在第一个 Bot 文件夹里的文件也一样读得到。
读码（没有端到端跑）：Bot 聊天的回合结束时会自动收录它写的文件（事件记录 `SessionManager.ts:917`，回合 `:2791`，收录 `:2827`，都没有排除 Bot）。
定稿方案写明“Library 里的成品每个 Bot 都能看”。自动收录的草稿、笔记算不算成品，方案没说。
位置：`libraryMcpServer.ts:488`、`:263`。Bot 专用的 `droidex-bot artifact_read` 按 Bot 过滤（实测拒绝）。

### 3.3 旧 Bot 建的定时任务，新 Bot 能改能删

实测：没有 `botId` 的定时任务，新 Bot 能列出、改内容、暂停、删除。旧版单 Bot 建的任务没记 `botId`（读码：`a9a41c59d^` 的 `automationCatalog.ts`），所以和你自己建的分不开；你自己建的任务 Bot 本来就能管。脚本直接调的任务管理器，没经过 Bot 会话。
位置：`automationCatalog.ts:216-219`、`AutomationManager.ts:186`。按现有记录无法可靠回填。

### 3.4 读码，没跑：建议任务跨 Bot

后来的 Bot 用 `task_suggest` 记下的任务只显示在第一个 Bot 的面板（`BotRuntime.ts:363`、`SuggestedTasks.ts:111-118`）。同一文件夹同标题会互相覆盖，也能互相撤掉。

## 4. 后续四块接在哪（读码；范围按定稿方案第 8 节，文件已确认存在）

路径省略 `sidecar/src/bot/`。

| 块 | 自己的文件 | 共用文件 |
| --- | --- | --- |
| 权限和文件夹 | `botRoles.ts:20`、`decisions.ts:1131`、`homeSwitch.ts:93`、`userApprovals.ts:74`、`childLaunch.ts`、`childSettings.ts`、`childSteps.ts`、`botMcpServer.ts`、`../SessionInteractions.ts` | `botStore.ts`、`BotService.ts`、`wire/bot.ts`、`CustomizeTab.tsx` |
| 定时任务（自己排） | `reminders.ts`、`Reminders.tsx`（`BotService.ts` 里是 `setTimeWatch:2388`、`fireDue:2566`） | `botStore.ts`、`BotService.ts`、`wire/bot.ts`、`bridge.ts`、`botTimers.ts`、`CustomizeTab.tsx` |
| 记忆整理 | `botMemory.ts`、`botTools.ts`、`Notes.tsx` | `botStore.ts`、`BotService.ts`、`BotRuntime.ts`、`botTimers.ts`、`wire/bot.ts`、`bridge.ts`、`CustomizeTab.tsx` |
| 固定 skill | `../skills/readSkills.ts`（复用）、`botGuidance.ts:246`（`settingsKey`） | `botStore.ts`、`BotRuntime.ts`、`wire/bot.ts`、`bridge.ts`、`CustomizeTab.tsx` |

会改同一个文件的：

- **四块都改**：`botStore.ts`、`packages/protocol/src/wire/bot.ts`、`src/components/bots/chat/CustomizeTab.tsx`。
- **三块**：`BotService.ts`（权限、定时、记忆）、`bridge.ts`（定时、记忆、skill）。
- **两块**：`BotRuntime.ts`（记忆、skill）、`botTimers.ts`（定时、记忆）。
- 哪一块新增 `bot.*` 命令，还要同时改 `sidecar/src/bot/bridge.test.ts`（有一条用例要求每个命令都有回复）和 `src/features/bot/client.ts`。
- 改 `botMcpServer.ts` 里的工具声明会换工具集哈希，旧 Codex 对话续不上（`botMcpServer.ts` 顶部注释）。
- 固定 skill 不用改各工具的防护（`claudeOptions.ts`、`botCodexHome.ts`、`droidBotContainment.ts`），方案是把 `SKILL.md` 文字放进提示词。

## 重跑

```sh
# 仓库根目录
node tools/run-tests.mjs sidecar/src/bot/Bots.test.ts sidecar/src/bot/bridge.test.ts sidecar/src/SessionManager.botBoundary.test.ts sidecar/src/sidebar/SidebarSessions.test.ts sidecar/src/SessionInteractions.bot.test.ts sidecar/src/automations/AutomationManager.test.ts sidecar/src/library/botLibraryAuthorization.test.ts sidecar/src/library/libraryMcpServer.test.ts src/features/bot/client.test.ts electron/profileImport.test.cjs
node --import tsx --import ./tools/ignore-stylesheets.mjs --test --test-force-exit tasks/T90/probe/switching.probe.ts
# sidecar/ 下；bots、session-tools、native-steps、import 各一个
node --import tsx --import ./src/testing/isolatedTestEnv.ts --test --test-force-exit ../tasks/T90/probe/bots.probe.ts
```

临时资料在系统临时目录（`t90-library-*`、`t90-automations-*`、`t90-native-*`、`t90-import-*`、`droidex-sidecar-test-*` 等），没有手动删。

# 多 Bot 实装方案

基线：fork `integration/droiedx` 的 `56ffb3efd`（2027-01-01 联网核对，是最新提交）。文中行号都以它为准。
这一步只读代码、出方案，没有改产品代码，也没有跑产品测试。

## 1. 先看结论

- **做法**：每个 Bot 一份自己的存档、一个自己的 `BotService` 和一个自己的 `BotRuntime`。外面加一层很薄的名册，负责把命令和会话事件送到正确的 Bot。现有的单 Bot 逻辑大部分原样保留。
- **旧 Bot 不搬家**：现在的 `bot/bot.json` 就是第一个 Bot 的存档。文件不动、id 不变，对话、记忆、提醒和设置都在原处。新 Bot 各自新建文件。
- **拆成 6 块**，第一块是地基，其余 5 块各加一项能力。整个功能做完后用 Playwright 走一遍。
- **许可**：DS Bot 是 Apache-2.0，可以拷，但建议一行都不拷。OpenBot 是非商用许可，不能拷，也不能照着改写。
- **要你定的有 3 件事**（第 9 节），每件都附了我的建议。第 1、3 件影响第一块里的一小部分，第 2 件影响第二块，其余部分可以先做。
- **两处要小心**：首屏体积几乎用光；第一块和权限那块会碰到 Project 重构也要改的文件。

### 做完是什么样（可以逐条核对）

1. 侧边栏仍是一行 `Bots`，角标是所有 Bot 的未读总数。点开后左边是 Bot 列，右边是所选 Bot 的对话。
2. 能新建、置顶、暂停、继续、删除 Bot。置顶 1 个时头像 112px，2 个 92px，3 个及以上 72px。
3. 每个 Bot 能单独设置：职责、模型和强度、固定加载的 skill、几天整理一次记忆、定时任务、权限和文件夹、能否求助、是否通知。
4. 升级后，原来的 Bot 是第一个，置顶，不能删除，对话、记忆、提醒和设置与升级前一致。
5. 给 A 说的话、A 记住的事、A 的定时任务，在 B 的存档、提示词、Bot 工具结果和审批里都找不到。你自己的东西仍是所有 Bot 都能看的，见第 4 节“共享的部分”。

## 2. 设计稿检查

`HANDOFF.md`、浅色预览、深色预览、三张截图和 `source/` 都在，压缩包能正常打开。我用隐藏的无头浏览器把两个预览都点了一遍，断网运行，没有页面报错。

走通的有：选中和切换、发消息、切走后回复仍落在原来的 Bot、置顶和取消、暂停和继续、六组设置、新建、删除，以及 1440、1100、820、390 四种宽度。

实装时要处理的几点：

| 看到的 | 怎么处理 |
| --- | --- |
| 置顶 Bot 冒出气泡时，气泡盖住头像右上角的 `…`，点不到菜单 | 真实缺陷。实装时气泡不拦点击，`…` 放在气泡上层 |
| 设计稿里暂停后不能打字；现有产品暂停后仍能和它说话（`Held.tsx`，“It still answers you”） | 保留现有行为。你要求“现有对话样式保持不变”，这条优先于设计稿 |
| Folders 里的开关，我的脚本没看到变化 | 未确认是脚本还是设计稿的问题。实装按本方案第 4 节做，不受影响 |
| 没有加载、出错、空列表的画面 | 按现有 Bot 界面和 `docs/design-system/` 补 |

## 3. 对照现有代码

### 已有，可以直接用

| 能力 | 在哪里 |
| --- | --- |
| 一个 Bot 的完整存档：对话、记忆、提醒、任务、决定都在一条记录里 | `sidecar/src/bot/botStore.ts:509-559` |
| 改动排队写入，写成功才广播，序号每次加一 | `BotService.ts:953`，`wire/bot.ts:853` |
| 广播已带 `botId`；子会话已记着是哪个 Bot 开的（`startedBy.botId`） | `wire/bot.ts:853`，`wire/bridge.ts:145` |
| 职责：现有的 Instructions，上限 4,000 字 | `BotService.ts:1019`，`InstructionsDialog.tsx` |
| 模型和推理强度，运行中可换 | `homeSwitch.ts`，`ThinksWith.tsx` |
| 每天、工作日、每周重复；错过多次只补一次；处理夏令时 | `reminders.ts:35` |
| 文件夹名单，以及“新文件夹先问我” | `childLaunch.ts:460-477`，`childFolder.ts` |
| 四档权限的名称和含义 | `src/lib/autonomy.ts:14-17` |
| 从磁盘列出所有 skill | `sidecar/src/skills/readSkills.ts` |
| 6 种形象、头像、心情标记 | `src/components/bots/plush/`，`BotAvatar.tsx`，`kit/MoodMark` |
| 侧边栏那一行和对话都是按需加载 | `Sidebar.tsx:59`，`App.tsx:154`、`:1202` |

### 缺少，要新增

| 能力 | 说明 |
| --- | --- |
| 名册 | 列出、新建、删除、置顶，以及判断一个会话属于哪个 Bot |
| Bot 列和三个小界面 | Bot 列、新建框、删除确认、`…` 菜单 |
| 每个 Bot 的权限 | 现在写死为 Full access：`botRoles.ts:20` |
| 固定加载的 skill | 现在 Bot 会话故意不加载任何 skill：`claudeOptions.ts:204-225`、`botCodexHome.ts`、`droidBotContainment.ts:78` |
| 定期整理记忆 | `botMemory.ts` 只有存、改、删。Library 的整理（`library/memoryTidy.ts`）管的是另一份记忆 |
| 用户自己新建、开关定时任务 | 现在只能由 Bot 设，用户只能取消：`BotService.ts:2443` |
| Bot 之间求助 | 没有 |
| 每个 Bot 的通知开关 | 现在只有全局的 |

### 要改的（写死“只有一个 Bot”的地方）

| 位置 | 现状 | 改成 |
| --- | --- | --- |
| `sidecar/src/index.ts:67`、`:734-776` | 只建一个 service 和 runtime，把会话钩子直接指向它 | 建名册，钩子按归属转发 |
| `index.ts:116`、`:203-204`、`:289`、`:801`、`:823` | 事件、提醒、停机只问这一个 | 逐个 Bot 问，提醒合并后再报 |
| `bot/bridge.ts:35-82`，`wire/bot.ts:594-722` | 所有 `bot.*` 命令都没说是哪个 Bot | 每条命令必须带 `botId`，不带就拒绝 |
| `wire/bot.ts:865` | `bot.chat.live` 没带 `botId` | 带上 |
| `botStore.ts:617-626` | 路径写死 `bot/bot.json` | 路径由名册给 |
| `BotRuntime.ts:284-299` | Bot 自己的文件夹按名字取，同名会共用 | 新 Bot 的文件夹名总带 id 后缀，第一个 Bot 照旧 |
| `childFolder.ts:14`、`:24` | 所有 Bot 的文件夹都算“自己的临时区” | 只有本 Bot 的那个算，别的 Bot 的拒绝 |
| `BotService.ts:633` | 检查“两个写手改同一处”只看本 Bot | 也看其他 Bot 正在写的 |
| `BotService.ts:322-334`、`:1593` | 各自统计刚用掉、还没读到的额度 | 同一账号合起来算 |
| `BotRuntime.ts:353`，`electron/main.cjs:231` | 一个“别睡眠”开关，多个 Bot 会互相关掉 | 任何一个 Bot 需要就保持 |
| `BotRuntime.ts:356`、`:1142` | 回复预测和建议任务只认一个 Bot | 只留给第一个 Bot |
| `chatNews.ts:195-203` | 会听到用户所有会话的动静 | 新 Bot 只听自己关注的（现成字段 `watchedChatsOnly`） |
| `decisions.ts:1131`，`homeSwitch.ts:93`，`userApprovals.ts:74` | 三处都用写死的 Full access | 读该 Bot 的权限 |
| `botMcpServer.ts:710-724` | Bot 的会话、Library、自动化工具不看权限一律放行 | 低于 Full access 时按普通会话的规则 |
| `automations/automationCatalog.ts:87-114`，`wire/automations.ts:128` | 自动化不记是谁建的。B 能改删 A 建的，删掉 A 后它建的还会照常运行 | 记下建它的 Bot；别的 Bot 不能改删；删除 Bot 时关掉它建的，留在 Automations 页由你处理 |
| `electron/profileImport.cjs:305-317`、`:424` | 搬家只处理 `bot.json` 一个文件 | 处理该目录下每个 Bot 的文件 |
| `electron/appQuit.cjs:152-200` | 退出提醒只写一个 Bot 的名字 | 多个时合并数量和最近时间 |
| `src/features/bot/bot.ts`，`client.ts:1277-1292` | 全窗口一个客户端，收到别的 `botId` 就整份重拉 | 每个 Bot 一个客户端 |
| `chat/botUi.ts`（`BOT_ID`），`chat/draft.ts:43`，`BotHost.tsx:21`，`lastKnown.ts` | 面板、草稿、已读位置、上次状态都只有一份 | 按 `botId` 分开 |
| `botChatOpen.ts:4`，`useFinishNotifications.ts:50-70`、`:257` | 通知只认 `droidex-bot` 这一个 | 能指出是哪个 Bot |
| `docs/internal/bot-architecture.md:177`、5.2、5.5 | 写着“Every DROIDEX has one Bot” | 一起更新 |

## 4. 数据怎么存，怎么隔开

### 文件

```text
历史目录/bot/bot.json          第一个 Bot，原文件，不动
历史目录/bot/<botId>.json      其他 Bot，一个一份，格式相同
数据目录/bot/home/<文件夹>      每个 Bot 自己的工作文件夹
```

不另建名册文件。有哪些 Bot，看目录里有哪些存档。存在 `bot.json` 里的就是自带的那个，不能删除。

某个文件读不了时，只有那个 Bot 显示错误，其他照常工作，坏文件原样留着。Project 现在就是这样处理的（`projects.snapshot` 的 `unreadable`）。

### 存档新增的字段

全部可选。不写就等于今天的行为，所以旧文件不用转换。

```ts
pinnedAt?: number | null          // 置顶时间。自带 Bot 不写也算置顶
autonomy?: 'off' | 'low' | 'medium' | 'high'   // 不写 = high，即 Full access
notifies?: false                  // 不写 = 通知
skills?: { name: string; path: string }[]
tidy?: { on; everyDays; lastAt?; ranOnRevision?; failures?; retryAt?; undo? }
asksBots?: true
removing?: true                   // 正在删除，重启后接着删完
```

另有三处小改：定时任务加 `off`，记忆条目加 `by: 'user'`，待办来源加 `tidy` 和 `bot`。

存档版本仍是 2。代价是：写入新字段后，旧版 DROIDEX 会拒读这个 Bot，提示更新，文件不受损。现在的格式改动也是这样处理的（`botStore.ts:640-645`）。

### 为什么是“一个 Bot 一份服务”

另一种做法是所有 Bot 放进一个文件、一个服务。那样 2,500 多行的 `BotService` 处处要加“是哪个 Bot”的判断，漏一处就串，写坏一次全部受影响。分开以后，一个 Bot 的代码手里根本没有别人的数据。

### 名册的规则（`sidecar/src/bot/Bots.ts`，新文件）

- **命令**：按 `botId` 找 Bot。找不到、正在删除，都直接拒绝。
- **会话**：子会话看 `startedBy.botId`，Bot 自己的对话看各存档的 `segments` 和正在切换的那个。查不到归属就拒绝，**绝不默认交给第一个 Bot**。
- **用户自己的会话**：不属于任何 Bot，各 Bot 按自己是否关注来听。
- **一个 Bot 启动失败**，不影响其他 Bot 启动。

### 隔离验证

做法：A、B 两个 Bot 各放一个独特暗号，写进职责、记忆、定时任务和对话，跑完后在对方的存档、提示词、Bot 工具结果和审批里搜，必须是 0 处。下面“共享的部分”不算在内。

| 东西 | 靠什么隔开 | 要防的事故 | 怎么查 |
| --- | --- | --- | --- |
| 对话 | 各自的存档和会话段 | 切换后迟到的回复写进另一个 Bot | A 回复途中切到 B，再放行 A 的回复 |
| 记忆 | 各自的存档；提示词只由本存档生成 | A 的记忆进了 B 的提示词 | 搜暗号 |
| 定时任务 | 各自的计时器和待办 | 到点后送错 Bot，删除后还在响 | 两个同一分钟到点；删除后把时钟拨过去 |
| 子会话 | `startedBy.botId`，加各存档的绑定 | B 能读、停、批准 A 的子会话 | 用 B 调用 A 的会话 id，必须拒绝 |
| 审批和一次性许可 | 只问归属的 Bot | A 的许可被 B 用掉 | 同一条命令，两边各申请一次 |
| 自动化 | 记下是哪个 Bot 建的 | B 改删 A 建的；A 删掉后还在跑 | 用 B 去改 A 的，必须拒绝；删 A 后到点不运行 |
| 工作文件夹 | 文件夹名带 id；别人的拒绝 | 同名共用，或接手已删、已改名 Bot 的文件 | 建同名、删掉、再建同名 |
| 代码分支和文件夹 | 写手检查跨 Bot | 两个 Bot 的写手互相覆盖 | 两个 Bot 接同一个 PR |
| 草稿、已读、面板 | 按 `botId` 存 | 给 A 写了一半的话出现在 B | 切换来回看 |
| 删除 | 先落“正在删除”，再停，再删文件 | 迟到的写入让文件复活 | 删除途中放行一次迟到的写入，再重启 |

**共享的部分**：你的聊天、Project、PR、自动化列表和 Library 里的文档，本来就是你的，每个 Bot 都能看。所以 A 存进 Library 的成品，B 用搜索也能找到。共享记忆怎么处理见第 9 节第 1 件。

**查过、本来就不会串的**：密钥的授权按会话记，不按 Bot 记（`secrets/outsideCards.ts:101`）；任务编号是随机的，写进 Library 的记录不会撞号（`botTools.ts:561`，`childTools.ts:80`）。

**要说清楚的边界**：这里隔开的是 DROIDEX 给 Bot 的一切，包括提示词、工具、记忆、任务和审批。它不是磁盘沙箱。能跑命令的 Bot 仍可能用命令行去读磁盘上的其他文件，今天所有会话都是这样。凡是 DROIDEX 看得见的步骤，指向别的 Bot 的文件夹或存档时会被拒绝。

## 5. 旧 Bot 怎么变成第一个 Bot

1. `bot/bot.json` 不移动、不改名、不转换。`botId`、对话、记忆、提醒、任务、文件夹都不变。
2. 它自动成为自带的那个：排第一、已置顶、不能删除。
3. 它的设置与升级前一致，只有一处可能例外：第 9 节第 1 件若选 A，它不再往共享记忆里写。其余不变：权限仍是 Full access，新文件夹仍不用先问，通知照旧，没有固定 skill，不求助别的 Bot。
4. **自动整理默认关着**。你要求“原样”，而整理会改写记忆，所以由你自己打开。新建的 Bot 按设计稿默认每 3 天一次。
5. 已读位置、上次状态这两个本机记录沿用旧的键名给第一个 Bot，升级后不会冒出一堆未读。
6. **搬家导入**：`bot` 目录已经在清单里，新文件会被带走。但暂停和改路径只处理了 `bot.json`，要改成处理每个 Bot。
7. **顺带要核实的旧问题**：`profileImport.cjs:424` 搬 Claude 对话记录时只找 `bot/home`，而 Bot 实际在它下面的子文件夹里工作（`BotRuntime.ts:285`）。读代码看，搬家后 Bot 在 Claude 上的原生对话会接不上，要另起一段。没有实际跑过。第一块里先复现，属实就一起修。

验收：用合成的旧资料（不碰你的真实资料）启动一次，逐字段比较对话、记忆、提醒、任务和设置。再走一次搬家导入，两个 Bot 都要暂停，路径都要改对。

## 6. 几项新能力怎么做

**权限**。每个 Bot 一档，新 Bot 默认 Supervised。三个能当 Bot 的工具里，Claude Code 和 Droid 每一步都会问 DROIDEX；Codex 在前两档时，除它认定只读的命令外都先问；在 Auto 时，自己文件夹内的命令不问，这和文案“Runs any command”一致（`codexApprovals.ts:36-66`）。同时堵上四条绕路：

- 它派出去的子会话不能高过它，超出的步骤问你，不问 Bot（现成的 `autonomyLimit`，`decisions.ts:127`）。
- 你交给它代管的会话，按它的档位放行。
- 它给你的聊天发消息、建自动化这类工具，现在不问就放行。低于 Full access 时，会改动东西的都先出一张审批卡。
- 向别的 Bot 求助时，取两者中较低的一档。

**可用文件夹**。沿用现有名单。名单为空时先问你，包括侧边栏里已有的文件夹。第一个 Bot 显示为 “Any folder”，和今天一样。

**固定加载的 skill**。DROIDEX 读出 `SKILL.md` 的文字，放进这个 Bot 的提示词，附上文件夹位置。不让各工具自己去加载，因为那会连同钩子和插件一起放进来，破坏现有的防护。只列你个人目录里的 skill，不列某个仓库里的。总量设上限，超出时在设置里直接说明。文件不见了就在那一行标出来，Bot 照常工作。改动在下一轮生效（现成的 `settingsKey`，`botGuidance.ts:246`）。

**整理记忆**。到时间后给 Bot 一条内部待办，让它用现有的记忆工具合并、改短、删除。规则由 DROIDEX 把关：

- 上次整理后没有变化，或不到 4 条，就不花额度，直接记为已整理。
- 一次最多动五分之一。
- 你亲手写的不动。旧条目没有记是谁写的，按 Bot 写的处理。
- 整理途中你改了记忆，这次作废（现成的 `userRevision` 检查）。
- 整理前的内容留底，可以撤销最近一次。
- 失败后隔 15 分钟、1 小时、4 小时、12 小时再试。
- 暂停或额度到线时不跑。`Tidy up now` 走同一条路。

**定时任务**。现有提醒加“用户新建”“编辑”和“开关”。关掉再打开时从现在算下一次，不补跑。到点后在该 Bot 自己的对话里执行。

**求助**。新增一个 Bot 工具。只传过去这次的请求和对方最后的答复，不传对话、记忆和文件夹权限。对方忙就排队，暂停或已删除就立刻告诉求助方。只转一手，被求助的 Bot 不能再转给第三个。别的 Bot 说的话不算你的同意。两边的对话里都能看到这次求助。

**通知**。沿用全局开关，每个 Bot 再有一个自己的。点通知会打开对应的 Bot。

**删除**。先记下“正在删除”，新命令一律拒绝；停计时器、停子会话和对话；关掉它建的自动化；等写入结束；最后删存档。它做的文件、分支和工作树留在原处，没合并的改动不会丢。各工具自己保存的原始聊天记录不动。

## 7. 参考项目

| | DS Bot（`22a99ffa`） | OpenBot（`c5527c09`） |
| --- | --- | --- |
| 许可 | Apache-2.0，亲自核对 LICENSE 和 NOTICE | PolyForm Noncommercial 1.0.0，亲自核对 LICENSE |
| 能否拷代码 | 可以，要附许可、保留声明、标明改动，并在根目录 `NOTICE` 写上 “DS Bot, Copyright 2026 Fei2411 and the DS Bot contributors, Apache-2.0”。不能用它的名字和图标 | **不可以**，也不能照着改写代码或文档 |
| 建议 | 一行都不拷。它是另一套存储，拷来要重写，`NOTICE` 也就不用动 | 只学思路，用自己的写法 |
| 取什么 | 置顶顺序；删除的先后；整理的五分之一上限、没变化不跑、可撤销、失败延后（`memory-tidy.js:34`、`:275`）；错过只补一次 | 一个角色一个以 id 命名的文件夹；求助是排队而不是当场等；答复回来不再触发新请求；目标忙就等，失败要告诉对方 |
| 不取什么 | 按名字读别的 Bot 的记忆；全队共享的记忆；默认共用的文件夹 | 求助时用帮手自己的权限，低权限 Bot 可以借它越权 |

DS Bot 没有“每几天整理一次”的设置，也没有整理按钮，这两点按你的设计自己做。

## 8. 分块

**决定：分成 6 块，不做成一个大改动。** 理由：第一块改的是“谁是谁”的地基，权限那块改的是安全判断，还和 Project 重构共用代码；分开后，出问题能立刻知道是哪一块。

协议和所有使用方必须同一个提交，所以第一块不能再切小。

```mermaid
flowchart LR
  A[1 多个 Bot] --> B[2 权限和文件夹]
  A --> C[3 自己排定时任务]
  A --> D[4 定期整理记忆]
  A --> E[5 固定加载 skill]
  B --> F[6 向其他 Bot 求助]
```

第 2 到 5 块互不依赖，可以并行。它们都会在 `botStore.ts`、`wire/bot.ts` 和 `CustomizeTab.tsx` 各加几行，后合的那个要重新对一次。建议两条线：一条做 2 再做 6，另一条依次做 3、4、5。

### 第 1 块 · 多个 Bot，各有各的对话、记忆和任务

- **做完得到**：Bot 列、新建、置顶、暂停、删除、每个 Bot 的通知开关。旧 Bot 原样成为第一个。现有设置都能逐个 Bot 用，Instructions 改名为 Role。
- **单独合入的意义**：到这里已经是能用的多 Bot。新 Bot 的权限暂时和今天的 Bot 一样，是 Full access，但新文件夹先问。所以第 2 块也合入后再打包给你，免得你手里的新 Bot 权限过高。
- **依赖**：无。
- **sidecar**：新增 `bot/Bots.ts`；改 `botStore.ts`、`BotService.ts`、`BotRuntime.ts`、`bridge.ts`、`childFolder.ts`、`childSteps.ts`、`childLaunch.ts`、`reminders.ts`、`keepAwake.ts`、`index.ts`；`automations/` 的 `automationCatalog.ts`、`automationMcpTools.ts`、`automationStoreParsing.ts`。
- **协议和 electron**：`packages/protocol/src/bot.ts`、`wire/bot.ts`、`wire/automations.ts`；`profileImport.cjs`、`appQuit.cjs`。
- **界面**：`src/features/bot/bot.ts`、`client.ts`；`src/components/bots/` 的 `BotHost`、`BotNewsTeller`、`botNews`、`botStatus`、`lastKnown`、`botChatOpen`、`SidebarBotRow`；`chat/` 的 `BotChat`、`BotHeader`、`botUi`、`draft`、`act` 以及直接引用全局 `bot` 的组件（约 30 个文件引用它）；新增 Bot 列、置顶区、行、菜单、新建框、删除确认；`useFinishNotifications.ts`。
- **文档**：`bot-architecture.md`、`bot-ui-handoff.md`、`bot-kit.md`。
- **验收**：第 4 节的隔离表逐行通过；第 5 节的升级和搬家通过；浅色、深色、键盘、减少动效、四种宽度可用；手机端类型检查和构建通过；首屏不超预算。
- **提交的测试**只留会出大事的：会话归属查错、删除后迟到的写入、旧存档加载、搬家处理每个 Bot、跨 Bot 写手冲突、删除后自动化不再运行。

### 第 2 块 · 每个 Bot 的权限和可用文件夹

- **做完得到**：Customize 里的 Permissions 和 Folders。新 Bot 默认 Supervised。
- **依赖**：第 1 块。
- **文件**：`botRoles.ts`、`decisions.ts`、`homeSwitch.ts`、`userApprovals.ts`、`childLaunch.ts`、`childSettings.ts`、`childSteps.ts`、`botMcpServer.ts`、`SessionInteractions.ts`、`botStore.ts`、`BotService.ts`、`wire/bot.ts`、`CustomizeTab.tsx`、`bot-architecture.md` 4.3。
- **验收**：四档 × Claude Code、Codex、Droid，各试一次改自己的文件、改外面的文件、跑命令、合并到主分支，该问的都问；第 6 节的前三条绕路都堵住；第一个 Bot 的行为不变。
- **提交的测试**：子会话不能高过 Bot；低档时工具不再一律放行。

### 第 3 块 · 自己排定时任务

- **做完得到**：Customize 里的 Scheduled，可以新增、编辑、开关、删除。Bot 自己设的提醒也在里面。
- **依赖**：第 1 块。
- **文件**：`reminders.ts`、`BotService.ts`（`fireDue`、`setTimeWatch`）、`botTimers.ts`、`bridge.ts`、`wire/bot.ts`、`Reminders.tsx`。
- **验收**：到点执行一次；关掉不响；打开后从现在算；电脑睡过去只补一次；暂停不跑；Bot 知道是你新建或改的。
- **提交的测试**：关掉的任务不触发、重新打开不补跑。

### 第 4 块 · 定期整理记忆

- **做完得到**：Customize 里的 Memory，有开关、1 到 14 天、`Tidy up now`、上次和下次时间、撤销。
- **依赖**：第 1 块。
- **文件**：`botMemory.ts`、`BotService.ts`、`BotRuntime.ts`、`botTimers.ts`、`botTools.ts`、`botStore.ts`、`wire/bot.ts`、`Notes.tsx`。
- **验收**：没变化不花额度；超过五分之一的改动被拒；你写的不动；整理途中你改了则作废；撤销能还原；失败后延后重试。
- **提交的测试**：你写的条目不会被改掉、撤销能还原。

### 第 5 块 · 固定加载的 skill

- **做完得到**：Customize 里的 Always loads，可选 skill。
- **依赖**：第 1 块。
- **文件**：`skills/readSkills.ts`（复用）、`botGuidance.ts`、`BotRuntime.ts`、`botStore.ts`、`wire/bot.ts`、新增一个设置组。
- **验收**：三个工具上各选一个合成 skill，下一轮就按它做；A 选的 B 看不到；文件删掉后有提示、对话不断；skill 自带的钩子不会运行。
- **提交的测试**：不需要。

### 第 6 块 · 向其他 Bot 求助

- **做完得到**：Customize 里的开关，打开后这个 Bot 能把一件事交给另一个 Bot，再拿回答复。
- **依赖**：第 1 块；第 2 块（要取两者较低的权限）。
- **文件**：`botMcpServer.ts`、`botTools.ts`、`botGuidance.ts`、`Bots.ts`、`BotService.ts`、`BotRuntime.ts`、`botStore.ts`、`wire/bot.ts`、对话里的求助显示。
- **验收**：答复回到提问的 Bot；对方忙、暂停、被删都有结果；只传请求和答复，搜暗号为 0；低权限 Bot 借不到高权限；不能转第二手；重启后不重发。
- **提交的测试**：只传请求和答复；权限取低；重启不重发。

### 收尾 · 整个功能走一遍

6 块都合入后，用 Playwright 在隔离实例里完整走一次。用合成资料和临时目录，隐藏运行，禁用真实钥匙串。包括升级、搬家、隔离暗号、各项设置、求助、删除、深浅色和手机宽度。通过后再打包给你试用，换新版前先告诉你。

### 和 Project 重构共用的部分

| 共用处 | 哪一块会碰 | 怎么避开 |
| --- | --- | --- |
| `src/components/Sidebar.tsx`、`src/App.tsx` | 第 1 块 | 新界面都放进已有的懒加载组件，侧边栏只改一行的文字和角标 |
| 首屏体积 | 第 1 块 | 先合的先用。后合的要按最新基线重量 |
| `SessionInteractions.ts` | 第 2 块 | 只改 Bot 分支，不动 Project 的判断 |
| `projects/gateApproval.ts`、`gateNet.ts` | 第 2 块只读取 | 规则由 Project 那边改，改动后重跑 Bot 的权限验收 |
| `src/lib/autonomy.ts` 的四档名称 | 第 2 块只读取 | 两边共用，不各写一份 |
| `useFinishNotifications.ts` | 第 1 块 | 改动很小，后合的重新对一次 |
| `electron/profileImport.cjs` | 第 1 块 | 只改 Bot 那一段 |

最可能撞上的是第 2 块和 Project 的权限改动。建议两边不要同时改 `SessionInteractions.ts`。

### 体积和手机端

- **首屏脚本**：上限 1,592,000 字节（`tools/check-bundle-budgets.mjs:11`），负责人给的余量约 51 字节。我没有重新构建测量。`botChatOpen.ts` 和 `useFinishNotifications.ts` 在首屏里，要能指出是哪个 Bot，只能加几十字节。不够时，先把 `botChatOpen.ts` 里欢迎页的部分移到懒加载。
- **首屏样式**：上限 128,000，脚本注释里 12 月 25 日测得 126,442。Tailwind 会把懒加载界面的新样式也放进首屏，所以头像尺寸用行内样式，动效写进懒加载的 `bots.css`。
- **手机端**：渲染同样的界面，窄于 768px 时列表和对话轮流显示。`bot.*` 命令是严格校验的，手机网页和桌面版本不一致时，Bot 页会用不了，其他功能不受影响。建议不升 `REMOTE_PROTOCOL_VERSION`，因为升了会让手机整个连不上，直到两边都更新。第 1 块要看一眼旧网页在这种情况下的提示。

## 9. 要你定的 3 件事

三件互不相关，现在就能答。没有因为等别的答案而押后的问题。

**1. Bot 能不能往“共享记忆”里写？**
DROIDEX 有两份记忆：每个 Bot 自己记的，以及 Library 里所有聊天共用的。现在的 Bot 两份都能写（`SessionToolServers.ts:266-303`，工具在 `libraryMcpServer.ts:364-456`）。“记忆不能互相串”可以有两种理解。
例子：你跟 Release Bot 说“记住，发版都在周四”。

- **A. 只能读，不能写（建议）**。这句话只有 Release Bot 知道。得到的是一个 Bot 记住的事不会经共享记忆传给别的 Bot。代价是现在这个 Bot 也会失去写共享记忆的能力，想让所有聊天都知道的事，要在普通聊天或 Library 里记。
- **B. 可以写**。得到的是跟任意一个 Bot 说一次，所有聊天和 Bot 都能知道。代价是 Release Bot 若把它写进共享记忆，Triage Bot 也会读到。

**2. “可用文件夹”管不管“看”？**
例子：一个 Bot 只选了 `droidex`，你让它参考 `droidex-site` 的写法。

- **A. 只管动手，不管看（建议）**。它直接去看，要在那里开工时才问你。得到的是少打扰，三个工具都能用。代价是它能看到名单以外的文件。
- **B. 看也要先问**。得到的是没经你同意不读名单外的文件。代价是问得多；这样的 Bot 不能用 Codex 当大脑，因为 Codex 读文件不会问；而且只在 Supervised 和 Auto-accept edits 两档有效，再往上它能用命令行去读。

**3. 可用账号和额度停止线，每个 Bot 各一份，还是共用一份？**
就是现在 Customize 里的 Works with 和 Share of your plans，设计稿没画。
例子：你想让 Triage Bot 在额度用到 50% 时停下，把剩下的留给主 Bot。

- **A. 各一份，新建时照抄第一个 Bot（建议）**。得到的是能这样分别限制。代价是想停用某个账号时，要逐个 Bot 关。
- **B. 共用一份**。得到的是改一次全部生效。代价是不能分别限制。

## 10. 我自己定的，和我的假设

已经由代码、你的话或项目规则定下的：

- 现有 Customize 里设计稿没有的项（形象、性格、颜色、派工偏好等）都保留，放在新分组下面。
- 主动留意你所有会话、给建议任务，只留给第一个 Bot，否则同一件事会被每个 Bot 各说一遍。
- 新 Bot 照抄第一个 Bot 的账号和派工偏好，但“允许付费超额”默认关。
- Bot 数量不设上限。名字可以重复，靠 id 区分。
- 新建时的职责就是 Role，不走第一个 Bot 的欢迎流程。

假设，如果不对请指出：

1. 合入只到 fork 的 `integration/droiedx`，不碰 `main`，不发布。
2. 新 Bot 的其他默认值照设计稿：Claude Sonnet、Medium、Supervised、每 3 天整理、通知开、不置顶。没有登录 Claude 时，用第一个可用的工具。
3. 以前关过“新文件夹不用先问”的人，升级后侧边栏里的文件夹也会各问一次。
4. 增加 Bot 工具后，每个 Bot 的底层对话会换一段新的，界面上的对话不变。这是现有机制，只有第 6 块会触发。
5. Project 重构的方案还没在项目笔记里出现，共用部分是按现有代码列的，等它出来要再对一次。

**不变的**：侧边栏其他部分、Workspaces 下的会话、聊天气泡和输入框、普通聊天、Project、Library 的数据、各工具自己的设置。

**不做的**：给 Bot 分组或共享记忆、拖动排序、把 Bot 导出或分享给别人、每个 Bot 单独的磁盘沙箱、群聊。

## 11. 没有验证的

- 权限在三个工具上的表现是读代码得出的，没有实际跑过。
- 首屏余量没有重新测量。
- 所有 Bot 共用一个 Codex 专用目录（`botCodexHome.ts`）。Codex 会不会在里面留下跨会话的记忆没有查过，第 1 块要用暗号试一次。
- 设计稿的头像飞行动效没有逐帧看。
- 两个参考项目只读了代码，没有运行。

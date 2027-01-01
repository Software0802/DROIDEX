# Bot 专属目录实装方案

2027-01-02 · 只读调研 · 基线 `Software0802/DROIDEX` 的 `integration/droiedx`，远端取回并快进核对到 `55b97ce8b6c53a56f2694fd5d96ede2232beb149`。参考项目库《Bot 基础权限方案》《Bot 创建 Bot 和发消息 · 验收与合并回读》《Bot 删除 Bot 前让用户确认 · 隔离验收》《DROIDEX Dev preview.11 验收与换装交接》，以及「Bot 项目访问」「Bot 权限」「Bot 派工」「跨模型记忆」决策。[集成源码](https://github.com/Software0802/DROIDEX/tree/55b97ce8b6c53a56f2694fd5d96ede2232beb149)

正式版的每个 Bot 默认在 `~/.droidex/bot/<名字>/` 运行。这个目录随 Bot 生命周期管理。Bot 在任何模型上用同一份私有记忆、固定技能选择和定时状态。产出默认落在 `output/`。目录属于稳定的 `botId`。用户授权一个项目目录后，Bot 可在其中交付工作，Project 主会话的记忆继续由 Project 管理。下文以最后三题的推荐答案给出一条可直接实施的路线。

## 现在实际在哪里

用 `profile` 代表 Electron 给 sidecar 的 `DROIDEX_USER_DATA_DIR`。正式版在 macOS 通常是 `~/Library/Application Support/DROIDEX`。用 `history` 代表 `DROIDEX_HISTORY_DIR`，通常是 `~/.factory/droidex`。显式指定应用 profile 时，Electron 将 history 分到该 profile 下。打包的 DROIDEX Dev 设置独立的 Application Support 目录，同时保留登录用户的 HOME 让 CLI 找到登录和会话。仅修改 HOME 下的默认值，会重新引入两个版本写同一路径的问题。见 `electron/main.cjs:132,351`、`electron/sidecar.cjs:206`、`tools/preview/preview.cjs:10`、`sidecar/src/droidexPaths.ts:11,55`。

| 项目 | 当前正本及运行行为 | 源码 |
| --- | --- | --- |
| Home 与互发消息 | Home 首次需要工作时使用 `<profile>/bot/home/<sanitizeSegment(name)>`，非内置 Bot 加 UUID 前八位。纯中文名会落成 `bot` 或 `bot-<短 ID>`。存档的 `homeFolder` 传给启动器。名称变化时，在合适的空闲点尝试移动、更新部分路径并更新 Home 段。问答由目标 Bot 在目标 Home 目录启动独立会话。 | `bot/childFolder.ts:12`、`bot/BotRuntime.ts:303`、`bot/homeSwitch.ts:94,332`、`bot/helpRun.ts:170`、`gitWorktrees.ts:82` |
| Bot 记忆 | `<history>/bot/bot.json` 是内置 Bot 的记录，其他为 `<history>/bot/<botId>.json`。同一记录内有 `memory`、revision 和整理、撤销状态。用户的 Customize 与 Home 的 `memory_save/list/forget` 走 BotService。Home 把自己的 Notes、Role 和连续性检查点作为启动或续接上下文。独立答复有目标 Role 与技能。Project 有自己的 `<profile>/projects/<projectId>/` 文件，Library 共享记忆另存 `<profile>/library/library.db`。有权限的 Home 可以查询 Library 中开放的共享内容。 | `bot/botStore.ts:546,559,671`、`bot/BotService.ts:1233`、`bot/botGuidance.ts:224`、`bot/helpRun.ts:222`、`projects/projectFolder.ts:24`、`SessionToolServers.ts:312`、`library/LibraryService.ts:805` |
| Skill | `BotRecord.skills[]` 存用户显式固定的名称和原文件夹路径。Customize 从全局技能目录里选一份，`skillsGuidance` 读取原处的 `SKILL.md` 并带长度限制注入 Home 和独立答复。技能正文和资源归原安装目录。这条加载路径由 sidecar 执行。provider 自己的扫描是另一条路径。 | `bot/botSkills.ts:15,32,59,82,102`、`skills/readSkills.ts` |
| 定时 | Bot Reminders 和 `watch_time` 是 `BotRecord.watches` 中的 time watch，和唤醒、投递状态一起存档。Bot 记忆整理也有内部到期时间。通用 Automations 是 `<profile>/automations.json`，包含定义、执行记录、提案和会话来源，Bot 创建的定义带 `botId`。附件快照在 `<profile>/automation-attachments/`。无 `botId` 的旧项或用户项，内置 Bot 当前能操作符合条件的项。这是历史授权规则。新会话自动化目前走普通 `session.create`，不会仅因定义带 `botId` 就取得 Bot 私有上下文。 | `bot/botStore.ts:366,394`、`bot/reminders.ts`、`bot/botTimers.ts`、`automations/AutomationManager.ts:111,188,430`、`automations/automationCatalog.ts:189,216`、`automations/automationAttachments.ts:147`、`automations/automationRunRecord.ts:73` |
| 产出 | Home 或子会话可以把工作文件留在自己的目录、授权项目目录或 Git worktree。Bot Files 的清单在 `BotRecord.outputs`，工作区条目保存引用及校验值，Library 条目保存 artifact ID 和版本。明确保存的 Library 正本由 `library.db` 和 `library/objects/` 管理。走通用 Library capture 的会话还可能有 `<profile>/library/outputs/<appSessionId>/` 作为 `DROIDEX_OUTPUTS`。这些文件和引用分散在多个所有者下。 | `bot/childTools.ts:252,258,311`、`bot/views.ts:313`、`bot/outputs.ts`、`library/LibraryService.ts:807,842,1148` |
| 项目目录与派工 | Customize 的 Folders 给 Bot 权限。Home 启动仍用自己的目录。子会话按任务和 Who does what 选 harness，在授权目录运行，Git 实装用该仓库的 worktree，接续和证据读取复核已登记的 worktree。Bot 创建 Project 仍走 Project 的启动和访问策略。 | `bot/childLaunch.ts:460,788`、`bot/childFolder.ts`、`bot/projectTools.ts:114`、`gitWorktrees.ts:69` |

## 目录和唯一正本

```text
~/.droidex/
  bot/
    发布核对员/                       # Home 默认 cwd
      .state/                          # sidecar 持有，工具与 native 进程隔离
        bot.json                      # 身份、设置、私有记忆、Reminders、投递与产出引用
        automations.json              # 本 Bot 所有的 Automations，按需创建
        automation-attachments/       # 本 Bot 的定时任务附件快照，按需创建
      skills/
        release-check/SKILL.md        # Bot 私有安装，可有同目录资源
      output/                         # 本 Bot 可交付的本地文件
      work/                           # 临时工作及迁入的散落工作文件，按需创建
  project/
    产品发布/                         # Project 记忆方案负责此树
  profiles/dev/
    bot/                              # 相同目录规则
    project/
```

| 内容 | 唯一正本及读写边界 |
| --- | --- |
| Bot 身份、记忆、提醒 | `.state/bot.json` 延用 BotService 的单条原子存档。身份、Notes、Role、memory revision、整理状态和 Reminders 同事务保存，便于在同一次提交里消费提醒和生成投递。用户在 Customize、Bot 从经认证的 Home 工具读写。保留现有预算、整理预览和撤销。启动提示是临时派生文本。每次读取用已验证的 `botId` 解析，禁止扫描全局记忆文件、生成第二份 `AGENTS.md` 或让 provider 自动记忆写入同一语义。 |
| Skill | 专属技能只有 `skills/<skill>/` 的一份安装，和按 ID 保存的固定选择。用户在现有 Skills 设置下安装、审阅和取消固定。sidecar 验证边界、限长，按角色注入已固定技能的正文，将辅助文件限制在该技能目录内。既有明确固定的全局技能保持原文件引用，仍可随全局版本更新。只有用户选择私有安装或导入明确属于此 Bot 的资源才在专属目录创建正本。检测目标改变和失效，显示路径及原因。引用目录位于其他 Bot 或 Project 私有树时拒绝。技能中的工具权限声明、hook 和脚本均由既有执行权限处理，自动加载只解释文本。 |
| 通用定时任务 | `.state/automations.json` 保存所有权明确的定义、run、proposal、origin 和投递状态。AutomationManager 继续是唯一写入和调度者，按 owner 分片聚合到现有 Automations 与 Remote。关联附件由其管理，路径使用本分片的相对 ID。全局 `<profile>/automations.json` 保留无 Bot 归属的项与关联历史。按自动化 ID、源会话身份、附件引用做迁移，旧无归属数据保持全局，归属不明的旧孤儿留在原处。面向 Bot 的工具入口继续执行现有授权。 |
| 本地产出 | `output/` 的文件字节是默认正本，Files 记录相对引用、校验值与来源。sidecar 把无项目的 Bot 会话输出指向此处，子会话在其工作目录构建，可用已有交付入口把选中的文件原子发布进来。发布按本地文件与 Library 资产两类确定一次归属。明确 `artifact_save` 仍以 Library 的版本为正本，Files 在这里保存版本引用，停掉对同一交付的自动二次 capture。明确交付为仓库文件或 Git 结果时，原项目路径和提交是正本，Files 保存引用，保持现有打开权限和证据语义。目录内被替换或缺失的文件在 Files 中标记。删除 Bot 后用户仍能取回已经交付的文件。 |
| 可重建数据与其他正本 | 名册只索引 `botId → 目录名`、首 Bot ID、版本和迁移事务状态。它不持有 profile、记忆、技能正文、定时定义或文件内容。运行所需的 provider 专用配置和可重建状态落在现有应用 profile 内，按 `bot/runtime/<botId>/<provider>/<loginKey>/` 分区，独立于 Bot 的工作目录和自动发现范围。账号凭据留给当前登录客户端。provider 的聊天记录和 DROIDEX History 继续有自己的所有者，Project 的 TEAM/LEAD 和用户已发布的 Library 内容亦然。备份、迁移暂存和损坏文件在隔离目录，不能参与加载和调度。 |

**正式版、Dev、测试。** Electron 按打包时的稳定渠道传入 sidecar 根，使用 `node:os.homedir()` 和 `node:path`。正式版为 `~/.droidex`，打包 Dev 为 `~/.droidex/profiles/dev`。显式启动另一个 profile 时，默认选该 profile 内的独立数据根，可以由受控启动配置传入绝对临时路径。一个根只有一个写入租约，包含固定的渠道和 profile 归属。拒绝不同 profile 指向同一真实根、同名根替换或者通过 symlink、junction、reparse point 重定向。验证现有 profile、history 的写所有权，防止 migration 从另一版本的源数据偷读。禁止 renderer、Remote 或模型通过请求改根。Windows 使用 OS home、原生分隔符和平台文件 API，持久化相对路径为验证过的段数组或统一协议格式，运行时组装。原子写以同卷临时文件、文件同步与平台可用的目录同步封口，跨卷用先复制校验后切换的迁移流程。[Windows 命名与路径规范](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)

**与 Project 的共用实现。** 「Bot 专属目录」实装负责第一处共用根解析、目录名分配、身份标记、真实路径检查、独占写租约和可恢复移动原语。「Project 记忆单独存放」实装接同一模块并拥有 Project 数据映射和迁移，运行顺序可独立，第一处共用实现先合入即可。频道、命名键、碰撞后缀、Windows 规则、事务停点保持一致。Bot 与 Project 分别解析记录、权限和生命周期。已将建议交到团队笔记《Bot 与 Project 专属目录的共用约定》，此时未见另一份已入库的最终方案。

## agent 自动加载及隔离

入口取 sidecar 已登记的 `appSessionId`、角色、`botId` 和 generation。模型不能传身份或请求其他 Bot 的根。创建、恢复、续接、新段、派工和定时回调都过同一个归属检查。在每次异步等待后复核代数。发现身份、上下文或权限不再匹配时，丢弃返回结果并停止该次打开。

| 入口 | 自动得到的内容 |
| --- | --- |
| Home 的首次启动、续接、换模型 | 本 Bot Role、Notes、固定 Skills、允许的连续性检查点和该 session 的消息。DROIDEX Library 中用户明确共享的库维持原授权，Project 私有主会话记忆不进入默认提示，项目上下文只经授权后的入口显式查询。 |
| Bot 对 Bot 的独立答复 | 目标 Role、目标固定 Skills、单条问题。没有任何 Bot Notes、两方历史、Project 主会话记忆或可执行的 Home 工具。目标仍照现有较低档位处理，需批准的动作在答复会话拒绝。 |
| 子会话 | 本次任务 brief、附带证据及该组现有工具，工作目录按任务。Home 私有 Notes 和全部技能不自动传给子会话。Who does what 的选择、用途和会话归属沿用现状。Project 的 Lead/Worker 保留 Project 自己的简报规则，派工从 Bot 发起也不会把 Bot 记忆注入 Project。 |
| 定时任务 | 送往 Home 的提醒沿用 Home 上下文。用户授权的既有会话投递遵守该会话归属和现有 Project 限制。Bot 所有的独立新会话按当前 Bot 授权、批准过的 prompt 和文件启动为受限的 Bot 任务会话，避免以普通新聊天的身份读取宽范围 Library、CLI 用户记忆或 Project 私有内容。显式授权工作目录复用原设置并在每次开跑时重验。 |

两道边界同时成立。第一道在启动之前屏蔽 provider 自动发现的全局/祖先/项目记忆、会话续接、插件和未经授权的技能。允许的仓库规则须来自已经授权的 checkout、受验证的文件和明确的任务上下文。共享 Notes、项目角色和身份信息只由 sidecar 注入。第二道把其他 Bot、Project 私有树、全局存档和本 Bot 的 `.state/` 从 agent 读写权限中排除。用户的 Folders、Any folder、单次批准和 Full access 继续用于获授权的工作路径，私有存档排除规则在这些选项之前生效。botId 分区用于 bridge、MCP、Library 查询、文件预览及定时任务。文件工具复查规范化实际路径，禁止相对路径逃逸、父目录递归、指向保护域的链接与重解析点，状态读写由服务代办。

已有 `reachesAnotherBot` 注释明确说明单靠命令文本判断看不到运行时拼出来的路径。涉及任意子进程的读取边界，使用已验证的 provider 读/写 profile、平台隔离或受控文件/命令工具。只会提示或仅在写操作前询问的组合，必须经无任意终端的受控模式或显示具体不可用原因后停止打开。带受限工作目录的任务可以重新批准正常工作路径，受保护资料的授权仍由所有者的专门入口处理。应用权限不声称约束用户亲自在系统终端、编辑器或同一 OS 身份运行的任意程序。验收分别测试自动上下文和工具实际可读范围。[现有应用边界](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/bot/anotherBots.ts#L26)

| 当前 Bot harness | 现有控制与实装验证点 |
| --- | --- |
| Codex，Home 和子会话 | 已用 profile 内的专用 `CODEX_HOME`，只链接原登录的 `auth.json/auth.lock`，关闭多项 native 扩展，通过版本探测使用权限 profile，旧版可能走 coarse sandbox。Codex 还按 cwd 发现 AGENTS 和 Skills。将生成的无规则配置与可写 native 会话态按 Bot/登录分区，凭据仍由原登录单一管理。新段显式关闭 native memory，验证生效才送 Prompt。核对祖先 AGENTS、全局 Skills、线程列表与拒读域。旧版在实际读边界无法证明时禁止以宽读配置启动。Windows 验证登录和文件链接能力，失败给出可操作错误。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/codex/codexSession.ts#L378) · [Codex 指令发现](https://learn.chatgpt.com/docs/agent-configuration/agents-md) |
| Claude Code，Home 和子会话 | Bot SDK 用 `settingSources: []`、`strictMcpConfig`、角色工具清单与 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`。维持登录原拥有者，测试用户、祖先和项目的 CLAUDE.md、managed 配置与老会话恢复。启用扩展与硬文件保护仍逐平台确认。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/claude/claudeOptions.ts#L145) · [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts) |
| Droid，Home 和子会话 | Bot 使用专用 Factory 配置 home，daemon 要求目录 trust 且不授予 trust、禁云配置同步并限定工具。历史现存于登录 home。沿用原登录，把可写配置和运行态按 Bot 分区，保持历史索引的显式身份核对。测同一登录、不同 Bot 及不同 Droid profile，检查目录 trust 不加载祖先或 checkout 的技能、hooks 和 AGENTS。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/droid/droidBotContainment.ts) · [Factory Skills](https://docs.factory.com/harness/skills) |
| GitHub Copilot CLI，Home 和子会话 | 已用 DROIDEX 强制询问 hook、限制 plugin、排除 task/lsp 并有内建 memory 工具禁用配置。这个配置没有证明读取和注入被关闭。测账号记忆、用户/仓库指令、Skills 与恢复，再据版本选隔离配置或受控工具。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/copilot/copilotApprovals.ts#L28) · [Copilot CLI 参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) |
| Grok Build，Home 和子会话 | 已有 `GROK_MEMORY=0` 的 opt-out、独立 ACP 进程和 Bot 的兼容 hooks/agents/MCP 限制。加路径及版本验证，特别测 Grok、Claude、Cursor 指令、各自 Skills 扫描与 native resume。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/grok/grokApprovals.ts) · [Grok Build 功能说明](https://x.ai/build) |
| Antigravity，Home 和子会话 | 当前走独立 ACP 进程、DROIDEX agent 和 force-ask。harness 定义没有已声明的 memory-off。验证 global/workspace rules、Skills、共享 MCP 指引和恢复。只使用官方 CLI 支持的进程配置，隔离不可验证时遵循上述受控入口。 [源码](https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/providers/antigravity/antigravityApprovals.ts#L56) · [Antigravity 配置发现](https://antigravity.google/docs/customization-discovery/?tab=cli) |
| OpenCode 与 Devin，仅子会话 | OpenCode 已关 project config，官方仍描述全局 AGENTS、CLAUDE fallback 和技能发现，需要显式隔离这些层。Devin 有 checkout 可执行配置检查和 reader 的 Ask 模式，还需测全局、兼容目录与 native resume。保持现有子任务范围。 [OpenCode 指令](https://opencode.ai/docs/instructions/) · [Devin 配置优先级](https://docs.devin.ai/cli/reference/configuration/global-vs-local) |

角色范围以 `packages/protocol/src/harnesses.ts` 和 `harnessLists.ts` 为准。上表的源码控制已核对，表中的 provider 进程行为测试是实装验收项。参考 OpenClaw 的 workspace 与 agent 私有态各有归属、私有插件存储还需显式配置的做法。DROIDEX 沿用现有多 harness、账号及定时调度，数据搬家不转交给各 agent 自己维护。[OpenClaw 多 agent 路由和隔离](https://docs.openclaw.ai/multi-agent)

## 项目目录、派工、手机与权限

- 推荐 Home 始终在专属目录。用户在 Folders 选授权目录，任务选择具体项目后在授权的普通目录或仓库 worktree 工作。用户只临时点名一个项目时，沿用现有按次授权和 Project 读/留言规则。外部项目消失、改指向或授权撤销，受影响的任务停在修正入口。已打开普通用户聊天继续归原用户会话。Who does what、Bot 自做的判定、三个独立权限开关、逐次删除确认和审批范围均保持。
- 手机上的选择、消息、提醒、产出预览和删除审批都落到配对主机上的同一 Bot。设备断开不另开调度。手机用文件引用预览或下载，不处理主机绝对路径。桌面若增加「打开 Bot 目录」入口，只接受 botId 并由主机解析。无效、等待迁移、修复和只读状态用现有错误或状态组件呈现。改版或增加新屏幕先出浅深两套稿并通过确认。
- Bot 目录的存在只授予程序定义的本 Bot 工作根。授权其他项目需要现有选择与确认。创建 Bot 时保持角色和账号范围继承逻辑，新目录从空私有记忆和空产出开始。发送仍是一问一答。项目可打开给其他 Bot 读和留言时，经 Project API 校验，Project 主会话消息、未共享资料和私有存档继续隔离。权限撤销先使已发出的工作凭证失效，再异步关会话，晚到结果不能改变替代会话。

## 重名、改名、删除和特殊字符

- **重名。** 名册、消息、深链、定时目标和审批一直用完整 `botId`。显示名可重复，路径正常用合法的名字。第二个「发布核对员」用 `发布核对员--<短 ID>`，短 ID 冲突则确定性延长。已分配的另一个 Bot 保留原名，删除也不触发重排。现有重名工具查询继续要求确定 ID。已有手建同名空目录、另一 Bot 的目录或错误身份标记都不接管，分配另一合法后缀并显示实际路径。
- **特殊字符。** 保留中文、有意义的空格和 Unicode。规范化安全段为 NFC，比较时使用统一大小写折叠键并预检平台实际可建目录。路径分隔符、控制字符、冒号和 Windows 禁用字符转换为安全分隔符，清除尾点与尾空格，拒绝 `.`、`..`、设备名（含扩展名）和保留内部目录名。空结果用 `bot--<ID>`，过长截断时保留 ID 尾缀。显示名保留原意，如「发布/核对」在界面保持，实盘为 `发布-核对`。碰撞键见实际目标租约内的 `mkdir` 独占检查。验证大小写、分解 Unicode、前缀相同的文件夹、Windows ADS、UNC 和 junction。无需用户处理路径转义。
- **改名。** 推荐在任务和投递安全停点更新物理名称，新消息可排队。先持久化移动意图并用独占建目录保留目标，移动有日志和校验，旧段保持可读历史，切换时封闭旧 generation，然后在新 cwd 开新 Home 段。路径引用按相对 ID 重新解析。旧会话 IDs、自动化 IDs、深链和批准状态保持原 ID。仅大小写变化用可恢复的中转路径。暂时占用或失败时显式告知，旧目录仍为正本，重试与回退可执行。禁止覆盖目标，禁止以旧路径的符号链接让模型重入。
- **删除。** 沿用用户手动确认、Bot 申请逐次确认、内置 Bot 保护和忙态复核。记录 `removing` 后拒绝新工作，停止运行和队列、撤销审批、停用并移出调度，最后把完成的产出和用户文件放进主机可取回的归档位置。项目文件、分支、正式 Library 版本保持原所有者。推荐删除私有记忆和定时定义，保留现有用户可读的历史政策。清理只处理有归属标记的实盘目录，留最小 ID 墓碑避免崩溃复活或同名串档。启动恢复未完成清理。若选可恢复归档，备份区在活跃根之外且不对 agent 或调度开放。

## 定时任务关机、手改和损坏

- 主机 sidecar 仍在运行时，延用现有后台调度和账号准入。全退出、主机关闭或休眠期间没有实际执行。重新可运行时沿用现在的合并策略，一次性的未消费 occurrence 追一次，重复任务补一次后算下一次，关闭后再打开的任务从重新开启时计时。以自动化或 reminder ID 加计划触发时间及原有投递 ID 去重。记录 claim 后再派发，凭原会话或投递回执结算。旧运行找不到确定回执时标记中断/待核对，不重放可能已有副作用的调用。保留时区、周期和 DST 语义。停用 Bot 与删除 Bot 遵守各自既有生命周期。
- `.state/automations.json` 是应用托管文件。UI、Remote 和工具只提交结构化变更。保存前按 revision 和已读文件身份核对，调度前验证来源未变。检测外部编辑即停止该分片、保留原字节并显示冲突。语法有效的外来改动也先由用户用现有编辑表单检查并重新保存，特别复核目标、文件、提示、启停及授权。离线手改在下次启动时同样处理，以受服务保护的已提交 revision/摘要区分正常写入与外部变更。在存档和校验收据之间崩溃时，按已持久化的写入意图恢复完整提交。摘要是校验信息，运行内容仍只有一份正本。
- 文件丢失、截断、schema/owner 不符，隔离损坏版本并持久标记暂停，提醒从经验证的备份恢复或由用户显式重置。避免重启后因文件被移走就创建空正本并悄悄重新启用计划。若损坏的是同一 Bot 的 `bot.json`，暂停整个 Bot 及其提醒，保留输出和只读诊断。其他 Bot 与全局任务继续调度。写盘错误保留最近提交，清晰区分暂不可写和永久损坏。

## 迁移、失败恢复和退回

1. **预演并取得唯一写入权。** 在选定 profile 下枚举当前名册、明确归属的记录、旧 Home、已知 Skills、定时定义与关联投递/附件、产出引用。应用启动前取得该 profile、history 和目标根的写租约，暂停相关的 Home、派工与 scheduler，等待写队列刷盘。保持 App 和历史的快照一致，独立备份标明数据版本与来源。重复 ID、旧 Home 共享或串链、同源再写、不可识别的历史、磁盘不足时，列出该 Bot 的原因并停在旧版本可读状态。
2. **暂存并核对。** 保留所有稳定 IDs、权限、固定 Skill 原引用、记忆 revision、提醒时间、已有投递去重状态、工作与 Library 产出引用。按明确 `botId` 分配自动化及关联行和附件。旧 Home 的已登记本地产出按引用搬到 `output/`，其余可验证的 Bot 私有普通文件按原相对结构留在 `work/legacy-home/`。含注册 worktree、疑似共用仓库或无法核实所有权的目录留在原位，沿用经过重验的已有引用。检查所有结构化路径，改写仅应用拥有且确认迁移的部分。历史消息、任意脚本或 prompt 中的旧绝对路径属于用户内容，发现依赖则在预演标记需复查，停用该项直到用户确认或原路径可安全继续。隔离暂存须在同一卷发布。逐项验 owner、文件校验、ID、权限、队列和下次运行时间。
3. **提交并恢复。** 在根下持久化阶段日志，记录来源、目标和预期版本。目标校验完成后原子发布新的根名册/迁移标记。源归档并完成全局 automations 的剥离后才解除暂停。全局 Store 与 Bot Store 作为一次逻辑事务出现，中间阶段两边 scheduler 均无权领取同一任务。迁移过程中断电、重复启动或发生权限错误时，按标记继续或回到上一个完整阶段。源未退休时按源运行，已经提交时只读取新正本，绝不默认各加载一次。发布前后分别做注入故障测试。旧 cwd 的聊天保留历史和现有 ID，新工作通过现有的 Home checkpoint 开新段。正常应用启动不把旧 profile 扫描当常规回退。
4. **退回。** 新版运行前发生失败，可以用保留的升级前资料和旧应用复原。新版已写入时，先停 sidecar 和队列，隔离保存当前版本完整资料，再由工具将可表达的当前 Bot 记录、定时分片、附件和路径导出至旧布局的暂存 profile。重新合成旧全局定时存档，以相同 ID 保持启停和投递状态，已发 occurrence 不补发。验证目标旧版本的严格 schema 和读回，再切 profile 或恢复旧布局并启动旧版。旧版无法表示的新增语义、历史或交付保留在可恢复的新版快照并给出清单；需要完全回到升级前，则旧备份为权威，升级后的资料留给用户取回。计划只承诺演练过的目标旧版。任意手动启动的旧二进制不认识新标记，发布/退回工具必须阻止同一 profile 并行打开，两代都停妥以后才允许切换。Dev 和正式版各自备份各自的数据。

## 交付切分和改动位置

**两个可独立合入的结果。** 先在已有目录复用代码强化跨入口的私有上下文隔离，合入即减少当前误读取面并可在原布局运行。随后一次切换目录与四类资料，用户获得完整目录，切换由一个事务负责。拆成四次迁移会引入更多常驻兼容写入和中断点。每块包括自己的验证。

| 可合入结果 | 用户可体验及通过条件 | 真正依赖与主要文件 |
| --- | --- | --- |
| Bot 私有上下文和会话归属隔离 | 现有目录下，Home、问答、子会话、定时独立会话和恢复按所属 Bot 取得上下文。所有已支持角色有版本/平台的通过证据，失败显示原因。原三个 Bot 操作、Who does what、用户授予的项目操作和共享库访问走隔离验收。 | 沿用现有权限决策。主要改 `sidecar/src/bot/{BotRuntime,helpRun,childLaunch,anotherBots,botMcpServer}.ts`、`sidecar/src/{SessionLifecycle,SessionInteractions,SessionToolServers}.ts`、适用 `sidecar/src/providers/` 入口、`sidecar/src/automations/automationRunRecord.ts`。跨进程字段若需调整，与 `packages/protocol/src/{bot,wire/bot}.ts` 及客户端在同次提交完成。 |
| 具名 Bot 目录与一次性搬迁 | 两个 Bot 默认在各自可见的目录启动，可用 Notes、私有技能、Reminder、Automation 与 Files。现有 Bot 升级、改名、重名、回退、删除和 Dev 并行均需通过验收。这一块把四类资料的 canonical 路径与应用读写一起切换。 | 依赖前一块与用户确认的目录行为。主要改 `sidecar/src/droidexPaths.ts` 与共用目录模块、`electron/{main,sidecar}.cjs`、`tools/preview/preview.cjs`、`sidecar/src/bot/{Bots,botStore,BotService,childFolder,homeSwitch,botSkills,reminders,outputs,views}.ts`、`sidecar/src/automations/{AutomationManager,automationStore,automationCatalog,automationAttachments}.ts`、`sidecar/src/library/{LibraryService,libraryCapture}.ts`、`sidecar/src/{index,SessionManager}.ts`。如需显示目录或迁移结果，复用 `src/components/bots/chat/{CustomizeTab,SkillSettings,FilesTab,Reminders}.tsx`、`src/components/bots/list/RemoveBotDialog.tsx` 和 Remote bridge。Project 记忆实装随后接共用模块及其 Project 存储入口。 |

### 验收清单

- **隔离环境。** Node 22，读锁定依赖后按仓库脚本开隐藏 Electron，用临时 HOME、profile、history、专属目录根及 provider 配置，不接真实钥匙串或阅读真实聊天。合成 A、B 两 Bot、一个开放和一个封闭 Project，各有不同标记。运行本机 4130–4139 内的测试通道，使用已安装 Playwright Chromium，准备依赖时设置 `PLAYWRIGHT_SKIP_BROWSER_GC=1`。Windows 使用本机或 CI 上的 Windows 文件系统验证 Win32 行为。本次只读以 Node probe 验证路径，未启应用。实际验收不访问禁查目录。
- **启动与负面断言。** 比对替身 provider 的实际 cwd、环境、首轮消息、恢复消息和工具调用。检查 A 的上下文、文件读取、目录枚举、外链、记忆搜索、定时投递和输出入口均读不到 B 或封闭 Project 标记。B、项目 Lead 以及独立问答互测。通过替身确定请求形状，再对每个实际支持的 provider/平台用隔离配置走版本级验收，记录 native 指令发现、记忆关闭、可见路径、恢复与运行权限。只有接入和约束都经验证才启用该组合。
- **桌面与配对手机。** 两种主题复用 Playwright 的隐藏桌面和 390 × 844 配对 Remote。桌面创建 A、B，改名并做中文、同名和特殊字符测试。手机编辑 Notes，固定私有 Skill，新增 Reminder，查看运行状态并打开或下载输出。交叉核对主机回读、断线后的身份、用户确认删除是否来自同一目标。回归 Bot 创建、信息答复、三个权限开关、逐次删除确认及 Who does what。
- **真实落盘与权限。** 默认 cwd 的规范路径等于当前 Bot 目录，落盘每类数据只有一个活跃所有者，打开 Library 版本和授权 worktree 对应原归属。尝试撤销项目授权、授权根被替换、重名文件夹已有内容、竞态新建、链接/重解析点及归属标记错误。正式与 Dev 同 HOME、同名字、同合成 botId，互相开停和迁移后哨兵内容与计数无变化。明确 profile override 带指向同一真实根的情况须拒绝第二个 writer。
- **时钟与恢复。** 注入时钟模拟休眠、应用退出、过期、DST、暂停重开、过期或撤销的批准。模拟写一半、写满、外部改动、删除文件、rename 失败、跨盘、迁移各阶段崩溃和旧应用回退。比较每一条合成提醒与 automation 的最终回执，保证该补的只有一次，无法确认的保留原状并报中断。整个生命周期验证删除后本地产出仍可取、已确认副作用不会再次执行。

本次实测使用空环境启动 Node 22，HOME、profile 和 history 都指向临时资料。产品的 `droidexPaths.ts` override 和默认回读通过，示例的正式/Dev 中文路径各自读回原字节，`path.win32` 路径组装通过。在本机 macOS，`rename` 成功替换了已经存在的空目标目录，因此发布目录需独占占位，不能依赖原 `rename` 注释。尚未验证实际 provider 的 native 加载，也未在 Windows 上运行真实文件系统操作。

## 只有用户能定的选项

1. **“给 Bot 指定项目目录”是授权工作位置，还是让这个 Bot 的 Home 常驻到项目？推荐 A。**
   - **A · 专属目录常驻。** 例如为「发版」选择 ~/work/app 后，Home 继续在 `~/.droidex/bot/发版`，接到发布任务时用 app 的授权 worktree。得到稳定的会话 cwd、方便回退和较小的自动加载面。代价是 Home 自己临时执行项目命令时需要指定目标位置。
   - **B · 允许用户额外指定 Home 的常驻 cwd。** 例如为「发版」设置 app 后，Home 每次在 app 打开，重回默认可清除设置。得到开箱即用的相对项目路径及终端体验。代价是换目录、断盘或撤销允许时需要切 Home 段或暂停，原生仓库规则需逐 agent 验证，增加授权交互。四类 Bot 状态仍在专属目录。选 B 后再定入口和迁移已有 Folders 的提示。
2. **改显示名时，文件夹也跟着更新吗？推荐 A。**
   - **A · 跟随当前名。** 「发版」改成「发布核对」，安全停点后 Finder 也显示「发布核对」。得到按当前名字找目录的体验。代价是外部脚本要更新手写路径，打开的 Home 需新开一段。
   - **B · 目录保留第一次分配的名字。** 「发布核对」在 Customize 显示路径仍是 `~/.droidex/bot/发版`。得到对外部脚本及旧 cwd 的稳定路径。代价是改名多次后 Finder 名称与界面可能不同。选择 B 时可省去常规 rename 事务与换段。
3. **删除确认后，私有资料立即删除还是留恢复期？推荐 A。**
   - **A · 删除私有记忆、私有技能与定时定义，保留已交付文件。** 得到明确的私有资料处理结果，机器上不再保留活跃 Bot 的资料副本。代价是确认后无法在应用中找回该 Bot 的私有设置，备份恢复另行处理。
   - **B · 留一个只对用户开放的恢复期。** 得到误删后的恢复能力，恢复前调度保持关闭。代价是含私有记忆和技能的资料在本机保留更久并占空间。选择 B 后再定保留期及立即清空入口。

由代码与已有决策决定的事包括按 ID 查找、重名不覆盖、正式/Dev 隔离、权限确认、调度补跑及格式。共用一个可写目录会让两个版本竞争同一名册和定时状态。迁移双写会产生两份可调度的正本。把目录权限当作 Project 记忆访问会消解现有 Project 的封闭规则。这些都从实现候选中排除。

## 假设与范围

- `～` 表示系统 home，`botA` 是显示名示例。正式默认路径对合法且未碰撞的名字逐字可见。Dev 和显式隔离 profile 使用同一结构的专属根。当前验收机只有 macOS，Windows 要求面向实现和后续真机验收。
- “记忆”指 Bot Notes 与其整理状态。用户显式共享的 Library、Project 主会话历史、provider 聊天、账号和权限有既存所有者。私有技能指已安装给该 Bot 的内容。共享技能引用继续读原处。“Output”指 Bot 交付的文件，明确发布到 Library 或 Git 的资产保持原所有者。临时工作允许落在现有项目工作区。
- 沿用用户已经决定的 Bot 创建、互发消息、删除确认、Who does what、App 后台行为、Project 访问规则和共享记忆开关。项目 worktree、用户原始仓库、Library 版本与登录凭据沿用原来的管理入口。主机完全退出后的外部系统调度、跨设备文件同步、通用插件沙箱、逐 provider 历史搬家，以及 Project 私有记忆自身的数据迁移均在本次范围外。
- 假设正式与 Dev 能从现有各自 profile 验证资料来源。若历史确实被旧版共享且无法确定归属，只给用户预演清单与修复选择。目录规则已共享给并行的 Project 方案，待两份方案会合时对照。本文只提交方案文档。

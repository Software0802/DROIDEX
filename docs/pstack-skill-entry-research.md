# DROIDEX 能统一技能和全局记忆入口吗？

## 摘要

**本机安装了适配 DROIDEX 的 pstack。当前分支与官方主线均未发现产品内置或自动调用 pstack 的证据。** 共享目录里的入口能被支持该目录的 harness 发现，本次 Codex 会话的可用技能清单也确实列出它。清单出现一个名字不能证明已加载正文、运行剧本或向所有模型注入。

- **产品版本**。调查基线为集成分支 `fddebd574`（package.json 1.8.3）和只读核对的[官方 main 快照](https://github.com/droidex-anas/DROIDEX/tree/56aeb2f79f3262a0b22cf2f2d6639915c02687cc) `56aeb2f79`（1.8.4）。两棵树的可查跟踪文件均未匹配 `pstack|poteto-mode|t3-pstack`。本文行号以集成分支为准，排除仓库禁止查看的回归目录。
- **本机来源**。`~/agent-home/pstack/INSTALL.json:2–12` 标注安装器 `pstack-droidex`，`UPSTREAM.json:2–12` 指向 [chhoumann/t3-pstack 的 d7d759e](https://github.com/chhoumann/t3-pstack/tree/d7d759ed8144de5f3245e6ae76f22e6df16186ae/plugins/pstack)。`CHANGES-DROIDEX.md:8–30` 说明改了派工、审批等，未带入上游 hooks 和插件清单。记录的安装来源提交 `a36efc6d` 不在本仓库本地对象中。以上是包内来源声明，未独立验证完整供应链。
- **实际入口**。`~/.agents/skills` 在本机是指向 `~/agent-home/skills` 的符号链接。`pstack/SKILL.md:2–15` 是按名称或方法选用的路由说明，再按路径读 `~/agent-home/pstack/skills/…`。仅共享目录内的入口在这条发现路径上，不能推断整包已注册。DROIDEX 的设置页对 Codex、agy 计入共享目录，对 Claude Code 只查 Claude 目录（见下表各端的目录定义）。
- **产品提供的技能模板**。`droidex-memory/SKILL.md:2–15` 讲如何使用 Library 工具，本机文件与 `sidecar/src/library/libraryImport.ts:515–530` 模板解转义后逐字节相同。界面主动安装经 `src/features/library/MemoryHeaderHarnesses.tsx:272–275`、`libraryClient.ts:570–573`、`sidecar/src/library/libraryBridge.ts:338–346` 写入共享目录并覆盖同路径文件（`libraryImport.ts:536–542`）。仅凭内容无法确定谁安装了它。它本身不含记忆数据，也不负责启动 MCP 服务。

**建议先统一选择和可见性，保留各端的原生执行。** 设想中的 `prompt → DROIDEX → skill 库 + global memory → ACP harness` 可以作为用户操作模型。底层需要分开处理技能发现、显式调用、记忆摘要和项目指令，按接入能力选择唯一的发送方。Codex 与 Claude Code 在这里各用专用接口。是否采用 pstack、是否让 DROIDEX 接管正文，均待选择。

**链接关系**。仅对两个技能的默认路径做文件身份比较，`~/.claude/skills`、`~/.gemini/config/skills` 也链接到同一个 `~/agent-home/skills`。因此本机的默认 Claude 目录也有入口，agy 还可能通过两条路径遇到同一文件。不能据此声称 Claude 普遍扫描 `~/.agents`，或 agy 已经执行了两遍。替换配置根目录、项目同名覆盖、插件、权限及版本都可能改变结果。

## 从输入到模型，谁负责什么

以下以普通聊天为主。未注明根目录的后端路径相对 `sidecar/src/`，表中 `harnesses.ts` 指 `packages/protocol/src/harnesses.ts`，适配器路径相对 `sidecar/src/providers/`。行号说明 DROIDEX 能看见和发出的内容。模型最终上下文还取决于外部程序。

```text
设置页 → 按 cwd 读磁盘并预测各端可见性 → 显示副本、配置开关
会话创建或恢复 → 选择角色和工具 → 生成适用的 Library 摘要 → 适配器决定能否放入系统提示
                              ↘ harness 按自身规则加载项目指令、原生记忆和技能索引
用户输入 → 输入框查该端目录 → 文本或结构化技能引用 → harness 决定是否读正文和引用文件
                                                  ↘ 有权限时按需查询 Library
```

### 1. 设置页、输入框和正文是三条路径

1. **设置页预测可用性**。`src/features/skills/client.ts:7–27` 用 `mcp.list` 的 `skills: true` 分支，以及 `mcp.toggle`、`mcp.add`。`skills/SkillSettings.ts:13–55` 调用 `readSkills(cwd)`，按 `providers/skillHarnesses.ts:9–20` 建立八套目录规则。`providers/skillListing.ts:39–73` 从当前目录上溯到仓库根，找不到根时只用起点；共享目录另扫。`skills/readSkills.ts:56–118,152–224` 读取文件算摘要、取名称和描述，目录按组确定同名优先级。磁盘读到全文的目的是建清单与比对，没有在此把正文发给模型。插件和内置项可能只出现在运行时。
2. **输入框从当前端取得目录**。`SessionManager.ts:3281–3352` 取现有会话目录或探测结果，Droid 走 `listSkills/listCommands`，必要时开临时会话。`src/components/composer/composerCatalog.ts:15–43` 先用与当前端及会话匹配的结果，等待期间可能先显示不同工作目录的探测值。正式目录即使为空也优先。`useComposerCatalog.ts:23–41` 排除禁用或不可手动调用的技能。缺项不能证明本地不存在，也不能证明原生模型看不到。
3. **显式选择只传引用**。`src/components/PromptInput.tsx:871–881,1188–1210` 合并已选行和句中提及，同名且支持精确引用时保留所选路径。`composerCatalog.ts:45–74` 仅为 Codex 的绝对路径技能生成结构化引用。`submitComposerPrompt.ts:302–345` 从待加前缀的列表排除结构化项，`useQueuedPromptDelivery.ts:181–200` 对排队消息做同一处理。`src/lib/composePrompt.ts:68–103,136–154` 将单项写为 `/name`、多项写为 `Use these skills…`，句中行内代码保留原位，不再添加同名前缀。直接键入斜杠与选中目录行有区别，原生命令优先，只有输入文本时不凭空产生路径。`SessionManager.ts:1888–1922,2272–2296` 将文字、mentions 等交给创建或发送流程。
4. **正文由端内机制或读文件动作取得**。例如选择 Codex 的 pstack 行会发送名称和路径。仅写「用 pstack 评审」则依赖原生识别。即使成功读到入口，继续读方法、剧本、引用文件仍是不同动作。多选文本或行内提示无跨端强制执行保证。不能把读取入口后再读取剧本算作重复。

### 2. 全局记忆至少有三种来源

| 来源 | 进入上下文的条件 | 能控制的边界 |
| --- | --- | --- |
| DROIDEX Library | 普通会话启动或恢复时按范围生成短摘要。可用工具另行检索 | DROIDEX 可决定摘要内容、传输位置与工具访问，能独立于技能安装工作 |
| 各端自己的记忆 | 由各 CLI 的配置、会话状态与版本决定。例如 [Codex 本地记忆](https://learn.chatgpt.com/docs/customization/memories) 和 [Claude auto memory](https://code.claude.com/docs/en/memory) | 开关可能仅限制生成或写入。不能据此推断原有内容、历史记录、缓存一并消失 |
| 用户和仓库指令 | 全局及项目 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md` 等由各端解析，可能分目录、分作用域生效 | 导入 Library 只产生副本。不能因此删除原文件、降低项目约束或将局部规则推广到其他仓库 |

- **建库与读取**。`index.ts:63`、`droidexPaths.ts:11–16`、`library/LibraryService.ts:778–784,1160–1206,2970–2981` 指向 `<DROIDEX_USER_DATA_DIR>/library/library.db`，默认数据根为 `~/Library/Application Support/DROIDEX`。`SessionManager.ts:1199–1200` 连接 `prepareLaunch/restoreLaunch`，按 `appSessionId` 绑定或恢复原范围并重建摘要。`library/LibraryMemory.ts:193–197` 把子目录和 worktree 归到所属仓库。这里没有每条 prompt 都先对全库做相关性查询的步骤。
- **摘要预算**。`library/memoryHeader.ts:8–23,33–125,132–194` 对 active、非 personal 条目按范围筛选。全局偏好通用，工作区和团队需分别匹配仓库与项目。规则按团队、工作区、偏好排序，空间不足时缩短或省略，最多带 5 条供核实的事实，末尾硬截到 2,000 个 JavaScript 字符单元。空库也有工具使用提示。独立的称呼、名字及时区字段可能进入摘要，不能笼统称为无个人信息。`library/LibraryMemory.ts:553–575,613–632,860–877` 对个人条目另设访问理由与记录。
- **角色与开关**。`SessionToolServers.ts:107–142,171–188,245–272,300–319` 区分普通聊天、Project 和 Bot。`SessionLifecycle.ts:650–662,816–840,1198–1201,1362–1386` 在普通路径组合摘要、工具说明和其他提示，并单独标出 `memoryHeader`。Project 角色和 Bot 跳过这条 Library 启动路径，Bot 主会话仍可能有 Library 工具。当前 Project 中出现原生记忆或技能清单不能用来证明普通聊天摘要已发送。`chatMcpServers.ts:136–150` 在 Library MCP 被关时去掉摘要，仍保留原生记忆关闭请求。这种组合可能两边都没有自动记忆。
- **工具调用**。`library/libraryMcpServer.ts:278–342` 的 `memory_search` 带会话范围查库，`memory_get` 按 ID 或前缀取详情，个人读取仍需理由。`memory_note`、`memory_remember`、`memory_update`、`memory_retire`（344、371、410、432 行）是独立写入动作。安装技能不会自动触发这些调用。
- **导入与去重**。`library/libraryImport.ts:52–59,133–219,447–510` 及 `library/LibraryService.ts:2984–3026` 从用户选择的来源提取条目，包括 Claude 全局指令及项目记忆、Codex 全局指令及 `memories_v2` / `memories`、Droid 与 OpenCode 的全局指令、Copilot 指令、Grok 指令及 agy 的 `~/.gemini/GEMINI.md`。直接导入的全局指令标 `sourceHarness`。`library/LibraryMemory.ts:260–282,793–828` 先查路径和规范化文本生成的来源散列，导入时也认已退役记录；再比同作用域、个人标记、仓库和项目内的活动文本。这个判断不比较原生上下文，文本分支也未以条件和类型区分条目。应保留来源与条件。
- **已有过滤的盲区**。`memoryHeader.ts:80–92` 只跳过 `rule + preference + sourceHarness 等于当前端`。它假设该端仍会加载原文件，没有核实路径、版本或有效设置。换了配置目录、原文失效或条目被修订，可能漏发。相同内容由另一个端导入、手写或归入事实时仍可能重复。`library/memoryLearning.ts:161–197,247–270` 的学习流程也可写入 Library，和每次发送时的去重是不同阶段。

### 3. 八种接入逐一核对

`packages/protocol/src/harnesses.ts:220–223,284–287,346–349,407–410,471–474,543–546,634–637,723–726` 定义启动方式。`providers/harnessProviders.ts:23–42,74–92` 中，Devin、OpenCode 虽有专属适配器，传输仍是 ACP。只有 Copilot、Grok、agy 复用通用 ACP 适配器。`sidecar/package-lock.json:47–49,74–76,650–652` 锁定 ACP SDK 2.8.0、Claude Agent SDK 0.3.270、Droid SDK 0.12.0，这些版本不代表本机 CLI 版本。

下表的目录为 DROIDEX 设置页在默认配置下的预测。点目录默认指其 `skills/` 子目录。禁用列说的是 DROIDEX 现有能力，不能推出其他发行版或独立 CLI 永远没有开关。

| 端与传输 | 技能目录、显式调用、开关 | 普通会话的 Library 摘要与原生记忆 |
| --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/build-skills) · `codex app-server` | 项目和个人 `.agents`、`.codex`，用户根可随 `CODEX_HOME` 改变，同名可并存。`skills/list` 及 `skills/changed` 维护目录。可按路径传 `type: skill`，`skills.config` 则按名关闭（`codex/codexSkills.ts:6–19`、`codexCatalog.ts:125–138`、`appServer.ts:429–433`、`codexTurn.ts:55–89`） | `thread/start` 和 `thread/resume` 的 `developerInstructions` 保留已有指令再追加。Library-only 在线程创建后异步调用 `thread/memoryMode/set` 并忽略错误，不能保证首轮前生效，更不能保证关闭 `AGENTS.md` 或技能。见 `codex/codexSession.ts:374–446,563,773–777,976`，另见[上游实验接口](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/common.rs) |
| [Claude Code](https://code.claude.com/docs/en/skills) · Agent SDK `query` | `CLAUDE_CONFIG_DIR` 或 `~/.claude`，再查项目 `.claude`。`supportedCommands()` 与初始化元数据识别技能，用户消息走文本。`skillOverrides` 按目录名关闭，官方说明市场插件技能不受这一项控制（`claude/claudeSkills.ts:6–15`、`claudeCatalog.ts:76–79,113–128,178`、`claudeSession.ts:178–181,297–314`） | `claude_code` 预设的 `systemPrompt.append`。普通会话保留 user/project/local 设置。`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 只针对自动记忆，仍要保留 `CLAUDE.md`（`claude/claudeOptions.ts:54–87,223–234`、`library/LibraryService.ts:1197–1205`） |
| [Factory Droid](https://docs.factory.com/harness/skills) · SDK daemon | 项目优先，再看个人 `.factory`、`.agents`、`.agent` 各自目录。原生清单与文本调用，单会话 `disabledSkills`（`droid/droidSkills.ts:5–21`、`droidOff.ts:31–46`、`DroidRuntime.ts:1395–1414`） | 创建时 `preset: droid` 的 append，恢复时若没有交互句柄则尝试合并持久设置。`DroidRuntime.ts:1013–1015,1377–1381,1481–1519,1597–1619`、`toolGuide.ts:106–122` 会替换旧的 DROIDEX 标记段。`droid/DroidProvider.ts:55–102,138–177` 未消费 `disableNativeMemory`，只能确认有引导，未见关闭原生记忆的命令 |
| [Devin](https://docs.devin.ai/cli/extensibility/skills/overview) · `devin acp` | `.devin`、`.cognition`、`.agents` 与 `read_config_from` 导入目录，按来源分组。`_meta['cognition.ai/category']` 为 Skills 时识别成技能，按文本调用，无逐会话关闭（`devin/devinSkills.ts:9–45`、`devinSession.ts:46–59`） | `harnesses.ts:447` 明确 `library: null`，无自动摘要，只有工具可用时按需读。恢复有专用 `session/load`（`devin/devinSession.ts:282`） |
| [OpenCode](https://opencode.ai/docs/cli/acp/) · `opencode acp` | 自有目录优先，兼看 `.agents`、`.claude`。按命令文本传递。[权限 deny 会隐藏并拒绝技能](https://opencode.ai/docs/skills/)，见 `opencode/opencodeSkills.ts:6–29`、`opencodePermissionConfig.ts:164–167` | **配置与投递有差异**。`harnesses.ts:520` 允许生成摘要，普通 `opencode/OpenCodeProvider.ts:60–81`、`opencodeSession.ts:36–40,89–126` 没有提供 `placeGuidance`，也没有传入一次性问答所用的 instructions。共用 ACP 路径移除摘要。未见该端消费原生记忆关闭标记 |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills) · `copilot --acp --stdio` | 项目 `.github`、`.agents`、`.claude` 各自目录，个人 `.copilot`、`.agents`。文本命令，读取 `disabledSkills`，全局关闭由 CLI 自管（`copilot/copilotSkills.ts:9–22`） | 将指导写入临时 `.github/instructions/droidex.instructions.md`，经 `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` 加入，保留用户原目录。Library-only 排除 `store_memory,vote_memory`，不能推断不读原记忆（`harnesses.ts:590–601`、`acp/acpHarness.ts:173–184`） |
| [Grok Build](https://grok.com/help/customization/skills) · `grok agent stdio` | `.grok` 及 `.agents`、`.claude`、`.cursor` 各自目录。文本命令，读取全局 `[skills].disabled`（`grok/grokSkills.ts:10–28`）。[上游变更记录](https://grok.com/product/build/changelog) 也提到共享目录和链接 | 新建走 `_meta.rules`，恢复不重发该槽，不能保证收到新摘要。Library-only 设置 `GROK_MEMORY=0`（`harnesses.ts:689–697`）。效果随 CLI 版本，未在真实会话确认 |
| [Antigravity CLI](https://antigravity.google/docs/customization-discovery/?tab=cli) · `agy acp` | 项目 `.agents`，个人 `.gemini/antigravity-cli`、`.gemini`、`.gemini/config`、`.agents`。文本命令。[官方说明](https://antigravity.google/docs/skills/?tab=cli) 描述按名称、描述发现，任务匹配或显式调用再读正文。DROIDEX 未提供逐项关闭（`antigravity/antigravitySkills.ts:5–15`） | 最低版本要求 1.5.30。仅当 `agentCapabilities._meta.antigravity.systemPrompt.append === true` 时于创建和恢复的相同 `_meta` 路径发送，否则不放入用户消息。`memoryOff: null`，`library.note: null`，无 Library-only 开关（`harnesses.ts:764,781–794`） |

**如何理解索引成本**。例如 [OpenAI 技能说明](https://learn.chatgpt.com/docs/build-skills) 记录 Codex CLI 0.176.0 起默认初始列表可只含名称和位置，描述及列表预算受配置影响。[OpenCode](https://opencode.ai/docs/skills/) 对可自动调用项列出简要元数据。目录项、上下文中的索引和加载后的 Markdown 是三个量。没有实测依据把每个目录项折算成整篇正文的 token，也不能从菜单中有描述推断模型一定看到了描述。

### 4. ACP 的能力与此处实际用法

- [ACP v1 会话建立](https://agentclientprotocol.com/protocol/v1/session-setup) 和[标准化公告](https://agentclientprotocol.com/announcements/client-system-prompt-stabilized) 已定义需协商的 `sessionCapabilities.systemPrompt`。`append` 与 `override` 均受能力限制，即使替换默认系统指令，端仍可带上工作区指令和技能列表。不能用覆盖系统提示保证唯一来源。[ACP v2 Agent Skills 草案](https://agentclientprotocol.com/rfds/agent-skills) 提到结构化引用，不能假定这里的 v1 已支持。
- `acp/acpClient.ts:113–122` 发起 v1 初始化。`acp/acpSession.ts:217–256,486–518,543–565` 获取能力、接入 MCP，再以 cwd、mcpServers 和可选 [`_meta` 扩展](https://agentclientprotocol.com/protocol/v1/extensibility) 请求 `session/new` 或 `session/resume` / `session/load`。这里没有发标准顶层 `systemPrompt`。`acp/AcpHarnessProvider.ts:196–216`、`acp/acpHarnessSession.ts:123–139,328–351` 落实表中通用三端的关闭参数、文件和扩展分支。
- `acp/acpSession.ts:458–461` 收到 `available_commands_update` 后交给 `acp/acpCatalog.ts:29–58`。没有 `isSkill` 时一律归为 command，路径是合成 URI。这里的 `deduplicate` 比的是两次目录更新是否一样，不处理正文。表中三个通用端和 OpenCode 均未提供该分类器，Devin 有。协议目录为空仍可能存在自动发现。
- [每轮请求](https://agentclientprotocol.com/protocol/v1/prompt-turn) 走 `session/prompt`。`acp/acpSession.ts:202–211,247–256,620–685`、`acp/acpPrompt.ts:39–49` 的无系统槽分支先剔除独立标记的记忆摘要，其他待补充指导可作为 `audience: assistant` 的文本块随非斜杠请求发送。Project 角色指导另有按轮逻辑。切勿把该文本块当系统提示或借它补发隐私数据。


## 什么时候真的会重复，在哪一层处理

| 场景和触发条件 | 判断与最小处理位置 |
| --- | --- |
| 三个路径指向同一目录，设置页和会话菜单又各展示一次 | 属于发现路径重叠。`skills/readSkills.ts:71–80,152–175,196–224` 在同名组内按 realpath 折叠链接，以目录身份和 `SKILL.md` 哈希标记副本。保留每个来源及作用域，不能将 UI 行数当作模型读取次数 |
| 项目与全局同名，或入口内容相同但脚本、相对引用不同 | 属于版本或作用域冲突。显示来源，能精确传路径时保留所选路径。只能按名调用时沿用该端优先级并提示歧义。`skills/readSkills.ts:135–148`、`skills/skillSwitches.ts:33–58,75–84` 按端、名称和可选项目记录，含全局副本时可能影响所有项目，不能当作逐副本关闭 |
| 同轮既点技能又在句中写它 | 输入框已过滤部分重复前缀。行内文字可与 Codex 结构化引用共存，分别表达位置和文件身份，不能据此推断正文两份。应按同一轮、同一目标合并重复的结构化选择，保留原话、参数和有意的再次调用 |
| DROIDEX 将来发全文，同时端按目录自动匹配、按命令调用或插件 hook 又读同一版本 | **真实双重投递的充分场景**是两侧正文同时进入同一上下文。当前未找到通用全文注入。发送前由适配器选一条路径，不能靠删用户文字或事后压缩补救。`droidVisuals.ts:6–14`、`DroidRuntimeSession.ts:387` 对已知的 `/visualize` 名称冲突有专门转义，不能推广到所有斜杠命令 |
| 摘要与原生记忆、项目指令、手动粘贴或按需检索命中同一规则 | 已可能重复。库内去重、摘要过滤和端内记忆是三件事。用来源、适用范围、条件和内容版本核对 DROIDEX 自有段落，保留用户原文和项目规则。`droidex-memory` 正文与摘要都介绍工具，说明重叠并不等于重复读取了记忆库 |
| 恢复、压缩、重试、切换账号或端 | 重建上下文可能需要重发。按目标会话、运行代次、角色、工作目录、端和内容版本判断。只在确认目标仍持有同一内容时跳过。无回执或请求失败不能标为已加载，也不要自动再塞一份正文 |

**恢复时的现有边界**。`providers/acp/acpToldGuidance.ts:14–64` 按端及原生会话记录目录与段落哈希，`acpSession.ts:247–256,445–455,671–685` 区分保留、重发和差量补充，压缩后可失效，失败时保留待发内容。它只了解 DROIDEX 自己说过的指导。原生 fork 可复制这份记录，缺少能力时用会话种子（`acpProvider.ts:40–53`）。跨端分支或流式中分支会开新会话，把近期对话拼入首条请求（`SessionForks.ts:80–87,263–297`、`branchPrompt.ts:8–30`，取最后 2,000 个事件，正文尾部预算 60,000 字符）。历史中出现过技能名称不代表目标有同一路径、权限或正文。切换时应重新解析目标目录，不能跨端沿用关闭结果，不能把旧项目指令提升为新端的全局规则。

**禁止因去重而误删的具体例子**。普通复制 `skills/shareSkill.ts:10–40,56–82` 拒绝共享根为链接且不覆盖既有目录。本机正是这种链接布局。`libraryImport.ts:536–542` 的专用安装却会沿共享路径写入同名文件。两者不能互换。发现重复只折叠展示或省略本次由 DROIDEX 生成的冗余内容，不改共享文件、链接、全局配置或历史。原生禁用原因未知时，不通过读取文件绕过禁用。

## 方案取舍与建议

| 选择 | 能承诺的结果 | 兼容性与代价 |
| --- | --- | --- |
| A．保留原生，统一展示来源 | 对齐设置页预测、会话目录和实际发出的引用，单列未知状态 | 兼容性最高，开发成本低，几乎无新增上下文开销。不同端仍可能做出不同选择，不能统一自动匹配 |
| B．统一显式选择，按端分配投递责任 | 优先精确原生引用，其次可靠的原生命令。原生缺失且用户明确允许时，才提供受限、按需的补充读取。Library 独立按作用域处理 | 中等成本。需维护支持矩阵、路径身份、恢复和权限测试。按需工具增加一次往返且未必被调用。端不可观测时只能承诺 DROIDEX 自己不重复发送 |
| C．DROIDEX 接管匹配、正文与记忆，关闭原生 | 在能隔离和验证的端可统一选择及预算 | 成本最高。需复现插件、相对路径、脚本、权限与更新语义。每轮全文增加输入和缓存失效风险。擅改 HOME、覆盖系统提示还可能影响登录和项目指令。当前八端无法统一保证原生关闭 |
| D．只共享文件或通过 MCP 提供检索 | 链接可减少磁盘副本，按需检索可减少常驻正文 | 文件方案简单但有同名优先级、更新与路径迁移成本。MCP 需要权限、版本及客户端支持。两者都无法保证被发现、被调用或屏蔽已有副本 |

**建议选择 B 的原生优先部分，以 A 作为第一步**。若目标只是“看清本机哪些端可以用”，A 已够。若目标是“我点的版本可靠地到达”，先验证 Codex 路径引用、Claude 文本调用、agy 能力缺失三种不同情况。只有确实缺失且可确认授权的端再讨论补充正文。若目标是“所有端绝对只加载一次”，目前缺乏观测和控制条件，应明确标为不保证。pstack 可以作为一个包含外部引用的验证样本，采用它与否不影响上述架构选择。

**控制点**。设置层只解释副本和开关，输入框只保留选择意图。sidecar 在创建、恢复和实际发送前按当前会话重新检查能力，避免把供应商差异扩散到渲染端。若原生禁用未确认，维持原生路径并显示“未确认”，不推送第二份。`providers/codex/codexQuestion.ts:5–28,68–78` 的 `skills.include_instructions: false` 属于一次性临时问答，同组还关闭项目文档与多项工具，不能整体照搬到普通聊天。

## 证据等级与验证方法

### 已确认

- 2026-12-30 以 `git ls-remote origin refs/heads/main` 核实官方指针。对上述两版做不区分大小写的 `git grep`、路径核对及差异检查，排除受限目录。技能、Library、ACP 主路径一致。官方 `PromptInput.tsx` 在输入框技能逻辑之前增加 9 行错误处理，`SessionLifecycle.ts` 在恢复路径之前增加 1 行错误码，`codex/appServer.ts` 在技能配置之前净增 3 行诊断。官方 `codexExecutable.ts:16–30` 和 `claudeExecutable.ts:15–21` 调整可执行文件判断，残缺安装时探测结果可能不同。
- 只读核对本机入口、包来源声明、符号链接及模板内容。当前会话清单出现两个名称。没有使用个人会话、真实 Library 数据库或登录凭据验证。
- 已阅读现有测试断言，`skills/skills.test.ts:89,140,215,232,268` 覆盖副本、开关和复制，`library/LibraryService.test.ts:362` 覆盖摘要上限、隐私和来源过滤，`providers/acp/AcpHarnessProvider.test.ts:451–496` 覆盖模拟系统槽、恢复和开关。本次未执行这些测试。

### 根据代码推断

- 默认目录和能力匹配时，三个本机入口有机会到达同一文件。按当前源码，OpenCode 普通聊天和未声明扩展的 agy 不会通过上述路径收到自动摘要。CLI 自行补充的内容仍未知。
- 同名异版、跨端重复导入、重放历史或未来新增的全文注入可能造成重复或漏发。未据此判定用户已遇到重复计费。方案成本为相对工程量和上下文风险，未作性能实测。

### 无法从本轮观测确认

- 各实际 CLI 的版本与有效配置、插件和 hooks、未上报技能、原生开关读写范围、模型内部提示、缓存及最终 token 数。当前没有同一份 pstack 正文被发送两次或每次自动运行的实测证据。未启动应用、安装技能、调用外部 harness 或运行注入实验。

### 若后续决定验证

1. 在全临时 HOME、数据根、配置根和仓库中，用无副作用的假技能模拟同文件多链接、同名不同内容、同入口不同引用。为描述、正文、引用、全局偏好和项目指令分别加不同标记，不使用真实用户文本。
2. 先用记录请求的假 app-server、SDK 和 ACP 端，覆盖自然语言、点选、手打斜杠、多选、排队与追加。分别记录目录、请求类型、引用、系统槽、工具调用和错误。验证一个选择最多产生一次 DROIDEX 正文，原生引用路径产生零份额外正文，禁用或无权限时不绕行。
3. 对照能力有无、关闭失败、MCP 关闭、普通和 Project 会话、冷启动、恢复、压缩、失败重试及跨端分支。检查缺系统槽时用户消息无摘要，个人条目不进入自动上下文，旧会话结果不污染新会话，原文件和链接保持不变。
4. 只有获准进行真实端验证后，再以隔离账号对照原生清单、读文件事件和可用的最终请求追踪。假端只能证明 DROIDEX 发了什么。真实端若不提供最终上下文，报告“无法确认”，模型自述或总 token 变化均不能单独证明正文次数。

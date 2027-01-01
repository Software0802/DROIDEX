# Project 记忆单独存放方案

## 实装目标

正式版每个 Project 的负责人长期记忆默认放在 `~/.droidex/project/项目名/FirstMateMemory.md`。只有这个 Project 的当前主会话自动收到正文。成员从任务简报和仓库约定开工，安全约束由权限管理执行。程序校验 2,000 字上限，在主会话满 72 小时或 15 次已确认完成的压缩后，复用安全交接点整理和换新。

分两项独立交付。先使成员权限和仓库规则独立生效，再一次切换私有存储、迁移和投递。第一项可先合入并改善当前项目的安全，第二项可逐项目切换。

## 一、现有数据和实际加载入口

基线是已向 fork 回读的 `integration/droiedx`，提交 `55b97ce8b6c53a56f2694fd5d96ede2232beb149`。本工作树已在该提交。

`<DROIDEX userData>` 由 Electron 决定，以 `DROIDEX_USER_DATA_DIR` 交给 sidecar。macOS 正式版通常为 `~/Library/Application Support/DROIDEX`，Dev 为同级 `DROIDEX Dev`；授权的独立实例可指定另一绝对目录。以下路径指源码默认和数据结构。

| 资料 | 现在存放的位置 | 谁从哪里加载 |
| --- | --- | --- |
| Project 持久规则、决定、派工路由 | `<DROIDEX userData>/projects/<projectId>/TEAM.md`。负责人规则是其中的 `Lead instructions` 段。记录是同目录 `record.json`，外层另有 `index.json` 和旧版兼容 `records.json`。 | `ProjectMemoryStore.forStart` 取得 TEAM 和获准的全局片段。`leadTools.start_agent → readProjectStart(worker)` 给成员的 brief 拼上通用规则、决定标题、获准全局片段及查询入口。`ProjectRuntime.wakeLead → readProjectStart(lead)` 在新建/接任时多放负责人规则。`ProjectLeadContinuity.beforeLeadTurn` 在轮换与紧急换新里重读负责人投影。唤醒活会话通常复用原上下文。 |
| 运行状态、计划和交接 | 项目目录的 `LEAD.md`、`PLAN.md`、`tasks/…/BRIEF.md`、`HANDOFF.md` 和 `notes/`。LEAD 由程序从记录派生。轮换保存 `notes/lead-handoff-*.md`，给新负责人带有界近期历史。 | 负责人可查完整项目状态；成员走 `read_team`、任务交接和受授权的项目资料。旧轮换交接走普通 notes 路径，`read_team(history, tidied)` 会给成员返回旧 `notes/from-memory.md`，这两处需要处理来源和受众。 |
| Library 全局、工作区、团队记忆 | `<DROIDEX userData>/library/library.db` 保存作用域和版本。 | 普通聊天通过 `SessionLifecycle → LibraryService.prepareLaunch/restoreLaunch` 按设置装入适用的 Library 记忆头。Project/Bot 在这个入口跳过 Library 记忆头；Project 另在启动包投影获准全局规则。成员的 Project Library MCP 只有受授权的产物查询/读取。恢复普通聊天需核对旧 Library context 的 `projectId`。 |
| 清理草稿、历史、快照 | 项目记录 `memoryProposal`、`tidy`，内部 `memory-cleanup-*.json` 有写前快照，`notes/from-memory.md` 存移出条目；DROIDEX 和 Provider 历史可能已保留旧文本。 | 管理界面和角色工具按既有授权读。团队历史、交接、分享资料均需避免带出新私有正文。 |

现行预算是全局 1,500、单项目 4,500、合计 6,000 UTF-8 字节。负责人规则层另有 1,400 字节/10 条。PR #95 保留旧超限数据，按有界投影继续派工并提供清理预览。PR #94 在轮换时做受限交接和负责人临时记忆失效，延用聊天身份、审批和队列。现有 TEAM 定时整理还会按默认 7 天及至少 20 条新增候选触发。已读项目库《Project 记忆精简成稿 · 6,000 字节预算》《Project 记忆精简方案 · 定稿》《主会话定期整理并换新 · 隔离验收记录》《Project 主会话定期整理与无感续接》《Infin First Mate 的记忆：源码调查》和合入记录。采用 Infin 对长期方向、任务状态和历史的分层，计量和权限复用本产品。 [启动投影][start]、[负责人恢复][continuity]、[历史读取][store]、[Library 启动][lifecycle]、[PR #92][pr92]、[PR #95][pr95]、[PR #94][pr94]。

## 二、新位置与角色边界

| 位置 | 内容与受众 |
| --- | --- |
| `FirstMateMemory.md` | 负责人需要跨会话记住的项目方向、派工取舍、经确认的协调决定和可回查的简短依据。迁入仍有效的旧负责人规则。标明可信来源和用户保护状态。任务实时状态、审批、秘密、整段历史及全局偏好留在各自入口。 |
| `TEAM.md` | 继续保存共享功能决定、派工路由，旧共享规则在迁移前过渡保留。成员仍可按需查询有权读的共享决定、项目资料与自己的 brief/handoff。 |
| `LEAD.md` 和 `PLAN.md` | 保留现有运行状态和计划。轮换的临时私有交接另存负责人私有存档，由续接包按需引用。 |
| 全局 Library 与仓库 | 主会话按现有设置取得获准的全局片段，普通聊天保持原 Library 入口。成员切换后不再收到 Project 的 TEAM、决定标题、全局片段等自动拼包；仓库通用约定由 `AGENTS.md` 承载。 |

只提供一个受限存储入口，以服务端认证的 Project ID、资料实例身份、当前 `appSessionId` 和 generation 检查读取者。沿用 `ProjectRuntime.serve` 的可信派工绑定与成员关系；每次 await 之后和提交前重验。先撤销旧授权再清理。负责人用现有 `read_team`/`remember` 的负责人私有分支，用户通过已授权的 Project Memory 界面管理。Bot、普通聊天、成员、救援和跨项目工具的 API 继续只获现有范围；不接受客户端角色、自填文件名或相同 cwd 作为凭据。文件不加入通用 ProjectFolder 白名单。统一审计 `read_team(history)`、notes、跨项目 read/copy、Library 按路径存取/自动捕获、附件、备份与日志。缓存、撤销、迁移材料按同一私有权限处理。

新建、接任、定期和紧急换新由同一主会话投影读有效版本。运行中的主会话在安全边界收到已验证的变动版本，正常唤醒沿用已打开的上下文。归档和删除后的负责人历史仍供用户查看；若旧会话转普通聊天，应根据持久的原角色记录重开 Provider 段，避免续接把负责人原生历史重新装入普通上下文。换新不得把私有内容写进团队 notes 或共享状态包。

切换后移除活跃的旧 `TEAM.md → Lead instructions` 读写、成员 `readProjectStart(worker)` 的启动拼包及对应的 Context 预览、负责人向普通 notes 的交接写入、共享历史中负责人私有部分的访问。旧格式只为迁入和经确认的版本退回保留解析。共享历史和既有可授权资料继续按需读取。未知来源的混合旧资料私有留档后再审阅。 [创建与接任][runtime]、[派工][leadtools]、[旧历史][store]。

## 三、逐 Agent 的加载和权限接点

| Agent | DROIDEX 实际通道 | 仓库规则发现与权限 |
| --- | --- | --- |
| Claude Code | Agent SDK `systemPrompt.append` 和首条/续聊输入。Project 保留 `user/project/local` 设置源。 | 当前文档说明 Claude 可以使用仓库的 `AGENTS.md`。用所支持 CLI 的 `/memory` 或 `/context all` 检查。如果旧版只认 `CLAUDE.md`，在确需并通过验证的仓库使用一行 `@AGENTS.md` 引用，按版本验证只出现一份。现有 `claudeOptions.ts`/`claudePermissions.ts` 提供工具权限；硬禁区接原生 deny、沙箱或已验证的前置拒绝，成员不得采用让此入口失效的权限模式。 [Claude 记忆][claudedoc]、[Claude 工作方式][claudework] |
| Codex | App Server `thread/start`、`thread/resume` 的 `developerInstructions` 与 `turn/start`／steer。保留原工作区配置。 | 发现 `CODEX_HOME` 与仓库根至 cwd 的 `AGENTS.md`，核对 `AGENTS.override.md` 覆盖。保留 worker 沙箱及 `approvalsReviewer: user`；已有 workspace edit/native read 可能不走审批，硬禁区依真实文件访问约束，workspace-write 本身只限定写入。 [Codex AGENTS.md][codexdoc]、[App Server][codexapp] |
| Droid | `DroidProvider` 向 SDK daemon 传 create/load 选项与 stream prompt。 | 仓库各层可读 `AGENTS.md`，私有文件不进 `~/.factory/AGENTS.md` 及兼容指引。成员原生审批档位收敛到 `off`，经回调进入 Project 分类；原生隐式读和子进程权限仍需宿主隔离。 [Droid AGENTS.md][droiddoc] |
| OpenCode | 专用 Provider 走 ACP，以助手可见的提示块传 Project 指导。 | 同层 `AGENTS.md` 优先于 `CLAUDE.md`。对 `opencodePermissionConfig.ts`／`opencodePermissions.ts` 的原生读、写、命令分别验收。 [OpenCode instructions][opendoc] |
| Devin | 专用 Provider 走 ACP `session/new/load/prompt`。 | 原生支持 `AGENTS.md`，核对 config import。通过 `devinPermissions.ts` 和宿主 `DevinTerminals` 管住受控工具和命令，其他本地或云工具按实际能力限权。 [Devin rules][devindoc] |
| GitHub Copilot CLI | 共享 ACP，可附 session 的 custom-instructions 目录。 | 原生支持 `AGENTS.md`，检查 `.github/copilot-instructions.md` 和生成目录没有重复内容。经 Copilot approvals 和 ACP 受控配置核对文件与命令。 [Copilot CLI][copilotdoc] |
| Grok Build | 共享 ACP，`session/new` 的 `_meta.rules` 或回退提示块。 | 原生支持 `AGENTS.md`，用 `grok inspect` 核对兼容导入。经 Grok approvals 接 Project 权限，确认原生自动批准和直接路径是否受控。 [Grok rules][grokdoc] |
| Antigravity | 共享 ACP，支持时用 `_meta.antigravity.systemPrompt.append`，否则走提示块。 | 原生累加 `AGENTS.md` 和 `GEMINI.md` 等，仓库仅保留一份相同规则。经 Antigravity approvals 核对终端沙箱、普通工具和远程执行覆盖。 [Antigravity rules][agydoc] |

以上区分应用投递和底层文件访问。新文件不成为任何 Provider 的原生指引、记忆、写入目录或路径提示。若外部设置显式挂载私有文件，拒绝把该配置用于受管理会话。对于持有同一 OS 用户完整权限的外部 CLI 或已授予全盘权限的插件，应用层的角色判断不足以隔离直接读取。受管理的执行入口必须用路径权限和实际可执行范围保护私有目录，无法验证的能力按下一节停用或降级。

## 四、把成员的九条现行规则交给权限或仓库

权限入口沿用 `SessionInteractions → ProjectRuntime.standingGate → gateApproval/gateNet/MemberFolders`，并保留 `ProjectRestrictionCoordinator` 已有的用户停止条件。审批绑定会话、动作、真实目标与范围。该由用户批准的卡不由负责人或无人值守代批。通用规则只写到公开仓库的 `AGENTS.md` 或其现有文档入口。 [审批链][approvals]、[动作分类][gatenet]、[目录边界][folders]。

| 精简成稿的现行规则 | 承接与缺口 |
| --- | --- |
| 1. 用户资料 | **权限。** 复用 `ComputerUse.refusal` 的 App 等级和确认机制，增加 Project 受控测试实例归属。执行前重查目标与当前窗口状态。用户正在用、归属未知或正在展示真实资料的 App 禁止操作；验收只授权隐藏的隔离 App、浏览器及合成数据，关闭绕开的 GUI/进程控制通道。跨已有授权资料的读写按用户权限卡。 |
| 2. 本机验证 | **AGENTS.md + 测试入口。** 通用短句“用临时 HOME、独立资料目录和合成资料运行验证。”锁文件和 Playwright 复用留现有脚本/文档。真实 HOME、profile 和钥匙串排除由实际隔离配置执行。 |
| 3. 禁查目录 | **权限 + 已有 AGENTS.md。** 延用仓库现有 `sidecar/regression/` 条款；仓库公开读者可见。对 DROIDEX 受管执行把经批准的仓库相对路径设为禁止读、枚举和写，目录扫描先排除。真实路径、原生读和 shell 需要实际范围限制。没有能力排除时，禁止接触该子树的运行方式。 |
| 4. 用户审批 | **权限。** 工作树外删除、越权写、合入 main/默认分支、对外发布/消息、付款及登录，在已有 `gateApproval`、`gateNet`、`MemberFolders` 与 `request_gate` 上收口。补齐可验证的删除目标、GUI、connector 和直接远端入口；未知目标拒绝按通用许可通过，给具体的一次性用户卡或停用该动作。 |
| 5. 提交身份 | **权限与 Git 检查。** 复用 `configureMemberGit`、独立工作树 hook、pre-push 和托管合并拒绝。对获准公开推送核对每个新提交及合并提交的作者、提交者、签署；拦成员改可信 hook；未配置的仓库没有这项保证，要先配置或暂停相应推送。通用仓库约定可指向检查脚本，实际身份和凭据留配置。 [Git 身份][gitidentity] |
| 6. 工作树 | **程序 + AGENTS.md。** 启动/续接验证根、工作树和分支，沿用集成检查与回读。公开只留通用工作方式。个人 fork、机器和私有复建路径若不能用现有 Project 设置表达，见问题 1。 |
| 7. 界面设计 | **程序 + AGENTS.md。** 沿用设计依赖、设计稿批准、改稿撤销及仓库现有设计系统说明。需要确认的决策在现有任务与卡上。 |
| 8. 程序保障 | **AGENTS.md 现有小改动和代码规范。** 对已落实的约束删重复提示。执行逻辑留在原所有者。 |
| 9. 功能验收 | **任务验收与 AGENTS.md。** 沿用 done-when 和证据记录。通用短句“界面改动在隔离环境走完完整流程，记录结果和边界。”现有设计、项目和测试文档给出命令。 |

Claude 的 SDK 审批/沙箱、Codex 的沙箱与审批、Droid 的 daemon 审批各有覆盖范围；OpenCode、Devin 和共享 ACP 的其余三个后端只会转送 Agent 实际发出的审批。每个支持版本均要验证默认允许的原生读、shell、第三方工具的适用路径。无法观察时用受控文件或命令入口；无法可靠权限隔离时暂停相应动作或派工，提示具体平台/版本。权限闸和公开仓库规则先验证，再移除旧成员投递。

其他 Project 不批量改仓库。迁移预览逐项目确认所需权限、AGENTS 版本与原生发现。缺少适用条款就提出仓库改动，授权后合入，或用已有权限设置落实。某条规则与该项目无关时，由有权用户在预览确认。未完成验证的项目留在过渡状态，旧活跃任务保持可用的已验证保护，敏感动作遇到缺口立即停住。完成切换的成员在安全点用原任务重新开 Provider 段；旧消息只供授权用户查看。新 Project 直接使用权限和仓库约定。


## 五、2,000 字与定期清理

- **统一计量。** 先严格解码 UTF-8 并换成 LF，再计 Unicode 码点，Markdown、标题、空格和换行均计入。补充平面汉字或独立 emoji 计一，组合符逐码点计。输入读取另设字节硬上界，防异常大文件。共享保存入口同时覆盖用户编辑、工具写入、迁移、恢复、手改后重读和换新预览；超限不保存、不发送，也不截断用户保护条目。用最近一次经验证的已提交正文继续工作；没有合法提交时不注入并显示修复入口。
- **两种预算各司其职。** 新文件单独显示 `n/2,000 字`，复用 PR #92/#95 的校验、用户预览、串行 `baseVersion`、来源保护和撤销动作。迁出后只从原 Project 字节预算移除这份负责人内容。原 1,500/4,500/6,000 UTF-8 字节预算继续约束其他内容；2,000 个常见汉字已可能占 6,000 字节，所以需要独立计量，轮换包仍遵守本身的上限。完整的有效私有块和必要状态优先，近期可选摘记随余量裁减。
- **触发与整理。** 复用 PR #94 的 `leadSegmentDue`。72 小时或 15 次去重的成功压缩先到，等下一安全交接点后整理。忙、审批未结或暂停时沿用现有调度；不能可靠计压缩的 Agent 走时间阈值。完全闲置的 Project 在下次唤醒处理。用现有“整理现在”入口主动申请；既有 TEAM 的 7 天整理仅管理仍适用的共享层。私有文件使用现有轮换条件，无新增轮询定时器。
- **保留与失败。** 程序先筛已经失效、且准许自动整理的条目，复用 `stowLeadWork` 有界问答做去重与缩句。用户确认及来源未知的记录受保护，未授权丢弃的改动出预览，历史和撤销版本留私有。用同一权限、版本和字数校验原子应用。空结果、并发改动、权限失效、整理超时保留已提交版本，状态记一次。轮换仍可携带有效版本，在原交接机制的重试机会复核。候选起不来保留旧绑定及待处理消息。 [轮换判定][segment]、[轮换实现][continuity]、[原子写][atomic]。

## 六、目录、重名、改名和删除

两个方案共用《Bot 与 Project 专属目录的共用约定》。正式版用 `join(os.homedir(), '.droidex', 'project', segment, 'FirstMateMemory.md')`。Dev 常共用 HOME，固定在 `~/.droidex/profiles/dev/project/<段>/FirstMateMemory.md`。显式隔离实例走其 profile 下的独立根。现有 Dev 启动器会清空继承的 `DROIDEX_*`，因此需从受信任渠道标识和 profile `instance-id` 解析并由 Electron 传 sidecar，不能凭环境碰巧同名认领。测试可注入 HOME、profile、资料根和时钟，在同一临时 HOME 同时启正式、Dev 和自定义配置。 [Dev 入口][devpreview]、[实例身份][identity]。

- Project ID 与资料实例 ID 验证归属，展示名保持原样。目录段保留合法中文和空格。统一 NFC、大小写无关碰撞检测，处理 Windows 设备名、尾点/尾空格、控制字符、驱动器、分隔符、点段和路径长度。无法形成合法段时用 `project-<id>`；同名或标准化碰撞以稳定 ID 作后缀，冲突加长到唯一。例如 `演示` 与 `演示--a1b2c3d4`。出现未标所有权的目录，分配备用名称。
- 平台路径 API 与真实路径检查共同约束写入，拒绝 symlink、junction/reparse 越到其他根或归属不明。持写租约时使用同目录临时文件和原子改名，验证父目录身份与提交凭据。Windows 使用平台 API，不自行拼接斜杠，实际 Windows 测 junction 与改名。适用平台的资料目录仅用户可访问，Provider 的工作目录和环境变量不包含私有根。
- 改名时沿用 ID，申请新段并事务移动。大小写改名用同根中转；重名展示仍用用户输入。失败保留旧地址，用户看到可恢复状态。归档留文件但停止加载和清理。删除用现有确认卡，明确这次会删除的私有文件和版本。记录只有 ID 的删除凭据实现重启重试；以归属判断目标，绝不删除复用名称的新 Project。工作树、分支和公开仓库不因迁移改变。
- **共同代码的所有者。** Bot 专属目录实装先落根解析、名称分配、真实路径和所有权检查、写租约与迁移日志原语，承担自己的产品迁移。Project 记忆实装复用，独自负责 TEAM/LEAD/历史映射、角色投递和 Project 数据生命周期。两者各保留自己的实体存储、审批和命名空间。

## 七、旧资料迁移、恢复及退回

1. 逐项目从可信旧记录及已知文件名生成只读预览。明确的 `Lead instructions`、有可信来源的负责人草稿和交接迁入私有范围。保留共享决定、路由、任务。旧 `notes/from-memory.md` 和快照内无法确认受众的原文先私有留档。通过来源或用户确认再恢复共享部分。保留作者及审批语义，不将旧自动整理的可改标记当用户授权。范围仅限支持的旧项目资料和明确选定条目。
2. 在同一 Project 更新队列及写租约中核对权限替代已验证、源版本和目标路径。保存私有回退快照，按事务日志写目标并读回校验，登记映射后一起切换投递。记录 Project/实例 ID、源目标版本和阶段。切换以前旧路径继续受原权限约束，生效后只从新文件读写。目标已有未知数据、文件坏格式、超限、权限不足、并发改动时保留预览及原件，显示具体原因，修复后幂等重试。
3. 切换提交后撤掉旧活跃负责人段及其共享索引。旧原件经可信收据在私有恢复存档保留，旧聊天仍供有权用户查看。迁移不能撤回已经发到各 Agent 原生历史的内容，受影响的成员以新段继续。重启根据事务日志判断写入、提交或清理，覆盖写满磁盘、改名中断、目标写好但映射没保存、删除和同时换任。新文件不可读时使用上一个有效私有版本或停发并显示修复入口。
4. 退回复用 `ProjectService.prepareDowngrade`。新版先停止受影响会话，按旧格式和预算出预览。默认只导出负责人文件到私有位置，旧版本继续读取原 Project 状态及共享内容。用户批准兼容映射时，把适合的最新内容恢复到旧 `Lead instructions`，前提是目标版本已验证会按角色过滤；更旧或无法证明的版本仅提供私有导出。第一项交付的权限和仓库规则继续生效。禁止两版同时写。重升按源、目标版本和哈希提示合并退回期间的修改，保护最近一次编辑。

## 八、两项实装与验收

| 变更标题 | 可合入结果 | 文件与验收 |
| --- | --- | --- |
| **成员权限与仓库开工规则** | 权限和公开仓库已能独立承接成员必须知道的要求。现有流程继续工作，能先交付已证实的保护。 | `ProjectRuntime.ts`、`SessionInteractions.ts`、`gateApproval.ts`、`gateNet.ts`、`projectEnvironment.ts`、`ComputerUse.ts`、`SessionToolServers.ts`、相关 Provider 权限文件、Git 身份检查及仓库 `AGENTS.md`。用合成前台 App、禁区、工作树外删除、普通编辑、main、发布和身份分别测阻断或按次卡。覆盖未配置及容器/ACP 能力不足的降级。实际 CLI 的规则来源含量逐个核对。 |
| **负责人私有记忆与迁移切换** | 主会话有界加载、按期整理及连续换新。工作项目按已验证覆盖迁移并停止成员旧拼包。依赖前一项保护及 Bot 专属目录的公共原语。 | `ProjectMemoryStore.ts`、`projectMemory.ts`、`projectStartPack.ts`、`leadTools.ts`、成员工具投影、`ProjectLeadContinuity.ts`、`ProjectLeadStore.ts`、`ProjectService.ts`、`SessionLifecycle.ts`、Project/Library 路径授权和恢复入口、`memoryBudget.ts`、`wire/projects.ts`、Memory 页。共同协议的读写在同一提交更新。复用现有预览、批准、撤销；界面超出单页小改先按原流程确认设计。 |

**隔离基线实测。** Node.js 22.23.4，锁定依赖，合成 Project 和临时 HOME。现有 83 项启动、Project 隔离、轮换和适配器用例通过。额外探针调用真实派工工具与 Provider 适配器，用替身 CLI、SDK daemon 或 App Server client 记录载荷。八种 Agent 各测主会话、成员、普通聊天的新建和恢复，48 个载荷场景，含外层检查共 57 个测试通过。旧负责人标记只到主会话，旧共享规则仍到成员。放在合成 HOME 的新文件标记三种角色均未收到，因为基线没有实现新读取功能。未使用厂商账号，未实测其原生文件发现。复跑命令见项目库《负责人记忆现有投递 · 隔离验证》。

**实装验收须补齐的证据**

- 用隐藏 Playwright 验证从设置写入、超限预览、整理批准与撤销、正常换新，再用 Provider 载荷记录检查八种 Agent。分别种入负责人、仓库公开规则、获准全局及另一项目的独特标记。当前负责人新建、接任和轮换收到自己的合法版本一次。成员、普通聊天、Bot、救援、另一项目及旧会话转普通均无私有正文、标题或路径。再从共享查询、历史、Library、文件选择与捕获检查。对普通聊天确认合法全局加载仍可用。
- 基线替身只验证 DROIDEX 发出的载荷。实装逐个受支持的真实 CLI 版本用隔离仓库查原生规则加载和实际权限，优先用免登录的诊断回执、离线模拟服务或本机回环模型端点。用一个公开规则标记确定实际只加载一份；禁止以模型自述代替证据。不能获得合规的实测手段时将相应适配器标为待验证，其对应的受影响权限组合不启用。
- 对 1,999/2,000/2,001 个码点、组合字符、非 UTF-8、CRLF、超大文件和所有写入口做同一口径验证。假钟跨 72 小时、第 15 个压缩、重复信号、忙时、重启和换负责人。校验旧绑定、原聊天位置、输入草稿、未结审批留存及恰好一次结算。权限和程序约束各用一次允许及拒绝样例执行。
- 双实例同一临时 HOME 验证同名、Unicode 碰撞、Windows 特殊字符、改名、归档和删除，新项目不能复用旧私有内容。验证链接、并发迁移、每个提交阶段故障，以及版本退回期间再编辑和重升。各平台使用合成资料与隐藏实例。当前工作未修改、测试或列出禁查目录，实装验收也先排除它。

既有 Project 聊天身份、任务状态、工作树与分支、用户侧历史浏览继续沿现有接口。范围外包括重做 Memory 页面、Bot 自有资料迁移、全局或厂商记忆搬迁、跨电脑同步、修改现有账号和追回历史已经发送的资料。常规审批和部署权限照现有产品执行。

## 九、只有用户能定的选择

1. **两种入口都不适合的旧要求还要允许成员使用多少？建议 A。** 例如用户个人使用的 fork、设备、验收路径，无法转成结构化权限，也不宜公开。
   - **A．负责人保留，用户在确需时授权写入当次任务。** 仍可沿原方式由成员完成该任务，成员只得知本次必要信息。代价是多一次范围确认。
   - **B．仅留负责人或私有历史。** 成员无需接触个人偏好及位置。代价是负责人需安排替代流程，或由用户亲自执行相关步骤。
2. **旧项目的资料超限或归属混合、等待人工审阅期间，是否暂停其成员启动？建议 A。**
   - **A．继续经已验证权限保护的项目工作，逐项目切换。** 正在做的工作可继续，未迁移项目的现有开工包会在过渡期继续出现。
   - **B．暂停该项目的新派工与成员恢复，审完后直接切换。** 立即停止该项目产生旧开工包，待审期间会延后依赖成员的工作。

已定的位置、受众、字数、定期整理及权限／仓库替代按要求执行。目录以稳定 ID 区分同名。永久保留旧成员拼包与已定受众冲突，故无该开关。无法验证硬禁止动作的组合应停用该动作或降级，审批保护不因选项改变。

**方案假设。** “主会话”指 Project 当前负责人及其已核实的接任和换新。正式版路径按字面保留，Dev 与临时实例按约定共用目录原语、各有命名空间。2,000 采用 Unicode 码点口径。整理借已有安全点，闲置项目到下次唤醒再做。旧资料只从明确可信的文件和作用域迁移，来源未知先私有留档。其他项目是否有相应仓库规则由迁移预览和真实 Agent 检查确认。当前替身验证覆盖八个已支持的 Project Agent 的应用载荷，底层原生规则和权限留实装验收。默认在本机持久化，无跨机复制。

[start]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/projectStartPack.ts#L45-L100
[runtime]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/ProjectRuntime.ts#L2193-L2269
[leadtools]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/leadTools.ts#L2069
[store]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/ProjectMemoryStore.ts#L514-L566
[continuity]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/ProjectLeadContinuity.ts#L121-L273
[lifecycle]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/SessionLifecycle.ts#L665-L683
[pr92]: https://github.com/Software0802/DROIDEX/pull/92
[pr95]: https://github.com/Software0802/DROIDEX/pull/95
[pr94]: https://github.com/Software0802/DROIDEX/pull/94
[claudedoc]: https://code.claude.com/docs/en/memory
[claudework]: https://code.claude.com/docs/en/how-claude-code-works
[codexdoc]: https://developers.openai.com/codex/guides/agents-md
[codexapp]: https://developers.openai.com/codex/app-server
[droiddoc]: https://docs.factory.com/harness/agents-md
[opendoc]: https://opencode.ai/docs/instructions/
[devindoc]: https://cognitionai-enterprise.mintlify.app/cli/extensibility/rules
[copilotdoc]: https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/overview
[grokdoc]: https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/12-project-rules.md
[agydoc]: https://antigravity.google/docs/rules/
[approvals]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/SessionInteractions.ts#L470-L508
[folders]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/projectEnvironment.ts#L251-L276
[gatenet]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/gateNet.ts#L75-L109
[gitidentity]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/memberGitIdentity.ts#L94-L172
[segment]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/leadSegment.ts#L55-L62
[atomic]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/sidecar/src/projects/atomicWrite.ts
[devpreview]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/tools/preview/preview.cjs
[identity]: https://github.com/Software0802/DROIDEX/blob/55b97ce8b6c53a56f2694fd5d96ede2232beb149/electron/instanceIdentity.cjs

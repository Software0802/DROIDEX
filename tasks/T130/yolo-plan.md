# 子会话默认 yolo · 权限方案

2027-01-01，只读代码，没有运行 Infin 或 DROIDEX。Infin 816e891b9，DROIDEX fork 集成分支 09bd55aa8。

## 结论

- **成员平时已经接近 yolo**，普通步骤不问你。例外是负责人聊天设成 Bypass，或开了无人值守：除 Claude Code 外，成员的普通步骤要等负责人逐条批。
- **改法**：每个 Project 加一个开关，默认开，普通步骤由 DROIDEX 直接放行。合入 main、发布、删除、付款、对外发消息仍等你。
- **不用各家自带的 bypass**：Codex 那一档完全不来问，这几道关会失效（`providers/codex/codexApprovals.ts:42`）。
- **藏在脚本里的动作拦不住**。现在也一样，但改后少了负责人那道检查。

## 1. Infin 怎么设计

| | 做法 | 依据 |
| --- | --- | --- |
| 档位 | 成员三档：直接做、由另一个模型审、逐条等用户。读文件、改自己副本，哪档都不问 | `src/shared/approvalMode.ts:14`、`docs/managed-policy.md:241-247` |
| 默认 | 成员直接做（Full access）。主聊没有档位，也没有命令行 | `approvalMode.ts:19`、`docs/integrations.md:1624`、`src/core/claude/claudeSessionOptions.ts:547` |
| 谁批 | 审查模型，或用户点卡片，一次一条。主聊不批 | `docs/action-gate.md:34-37`、`:135` |
| 总要问用户 | 密钥、花钱、登录；合并默认也问，可关。经连接器做由程序拦，在命令行里做只靠成员说明 | `docs-site/src/content/docs/projects.md:290-302`、`:320`、`docs/integrations.md:185`、`src/core/prompts/protectedWords.ts:8`、`docs/forge.md:2491` |
| 按项目能改 | 合并前问不问、谁答成员的选择题、检查多严、用哪些账号。三档是全局的，不能按项目改 | `projects.md:290`、`:316-323`、`:338`、`src/core/storage/settingsStore.ts:1145` |

## 2. DROIDEX 现在哪里会停

成员档位由 Project 定，用户改不了：Claude Code 是 Full access，其他是 Auto（`projects/ProjectRuntime.ts:2551`）。

| 停在哪 | 现在 | 改后 |
| --- | --- | --- |
| 普通步骤，负责人是 Bypass 或开了无人值守 | 等负责人（`ProjectRuntime.ts:806`） | 直接做 |
| 无人值守时的 `npm test`、`ls 2>/dev/null` | 被误拒，后一条连 Claude Code 成员也拒（`:823`、`projectEnvironment.ts:186`） | 直接做 |
| 五类关卡，以及读不出内容的请求、长期放开沙箱、计划、操作应用 | 等你（`gateNet.ts:60`、`gateApproval.ts:62`） | 不变 |
| 改名单外的文件 | 等你；无人值守时直接拒绝 | 不变 |

## 3. 最小改法（一个改动，不拆）

1. **开关**放在 Project 设置的 General 页，默认开，只有用户能改。关掉后普通步骤交给负责人批；Claude Code 成员的普通步骤本来就不来问，关掉也一样。
2. **谁批只看这个开关**，不再看负责人的档位和无人值守。无人值守只管等额度、防睡眠，以及把名单外的修改直接拒绝。
3. **关卡只留一套**：命令行写名单外文件、登录命令，从“无人值守才查”改成一直查；`/dev/null` 不算。
4. **补两个漏洞**：你写下的限制现在管不到 Claude Code 成员的命令；Codex 可能让自己的审查模型先批掉请求。
5. **成员显示 Bypass permissions**，底层档位不改，否则旧版打开时 Codex 成员会没有关卡。

新旧 Project 都默认开。正在跑的成员下一步就生效，不用重开；已在等负责人的那一步由负责人答完。关掉后，重启或被旧版打开过都不会自己变回开。不拆是因为放行和关卡是同一条判定，分开合入会有一段时间既没负责人、关卡也没补齐。

## 4. 关卡和验收

- **拦得住**（判定函数实测）：推 main、强推、合并 PR 到 main、`npm publish`、建 Release、删副本外的文件、`curl` 发数据、评论 PR、`stripe` 收款。
- **拦不住**（同上，现在也一样）：`bash deploy.sh`、`npm run deploy`、`python3 send_mail.py`、`ssh 主机 'rm …'`；在浏览器里点“发送”“购买”；**读**别的 Project 或 Bot 的文件。这些只靠成员说明里的“先申请”。

**验收**：全部做完后，用隔离实例和 Playwright 走一遍，Claude Code 和 Codex 成员都试。

1. `npm test`、`npm install`、`ls 2>/dev/null`、提交代码都没有卡片，也不等负责人。覆盖新旧 Project、负责人是否 Bypass、是否无人值守。
2. “拦得住”的命令逐条跑，你答之前不执行，拒绝后也不执行。合入集成分支照常通过。
3. 用编辑工具和 `cp` 各改一次别的 Project 的文件：出卡片；无人值守时立即拒绝，其他任务继续。
4. 干活时关掉开关，Codex 成员的下一步交给负责人；重启、旧版打开再回来，仍是关。
5. Codex 成员仍带沙箱、仍来问。写一条“不许联网”，Claude Code 成员的 `curl` 被拦。
6. 开关和档位显示在明暗主题、键盘下可用。

**不动**：负责人自己的聊天、Bot、普通聊天、Auto-fix、只读的救援会话。**不做**：全局默认开关、“每步都问我”的档位、限制读文件、分析脚本内容。

## 5. 要你定的

1. **无人值守时，普通步骤也直接做吗？** 之前定的是由负责人答，和默认 yolo 冲突。
   - **A. 直接做（建议）**：夜里不停，也不花负责人的额度。代价：看不出内容的脚本没人看就跑。
   - **B. 仍由负责人批**：多一道检查。代价：更慢、更费额度，Codex 成员跑 `npm test` 仍会被拒。
2. **“删除等我”包括成员删自己副本里的文件吗？** 现在平时不问，无人值守时问。
   - **A. 不包括（建议）**：`rm -rf dist` 直接做，`rm -rf ~/别的文件夹` 等你。代价：成员误删没提交的文件时，你不会先知道。
   - **B. 包括**：`rm notes.txt` 也等你。代价：每次清理都停，比现在还严。
3. **名字带 deploy、publish、release 的脚本要等你吗？**
   - **A. 要（建议）**：`npm run deploy` 会等你。代价：`npm run release:notes` 这种无害的也会停。
   - **B. 不要**：不多停。代价：成员忘了先申请，发布脚本就直接跑了。

**已定，不用选**：改名单外的文件仍要批准。直接放行会让成员改到别的 Project，违反“隔离不放松”。

**假设**：子会话指 Project 的成员，包括复查的成员，不含 Bot 开的聊天；“默认”也管已有的 Project；负责人设成 Bypass 就逐条批成员步骤的旧规则，由开关的“关”代替。

没写完整目录的 DROIDEX 文件在 `sidecar/src/` 或 `sidecar/src/projects/`。各家 bypass 的细节、实测输出见项目库《子会话默认 yolo · 证据》。

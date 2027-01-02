unattended mode: partial。Infin 没有叫“无人值守”的模式，也没有总开关，只有几项各自独立的自动处理（`docs-site/src/content/docs/from-firstmate.md:36`、`:51`）。

# 查 Infin 的无人值守模式

- Infin 源码：`infinitary-labs/infinitary-apps`，MIT，提交 `a8187d155ae099ccb5d5056767414f00cee1955e`（2026-12-31 公开最新）。下文没写仓库名的路径都指它。
- DROIDEX：fork 的 `integration/droiedx`，提交 `56ffb3efd`。
- 只读了源码和文档，没有运行 Infin。

## 结论

按约定，只有一部分就停在报告，等用户决定。产品代码没有改。

- Infin 自己写明没有离开模式：
  - `from-firstmate.md:36`：旧产品的 away modes 没有对应物，由它自己的监督、工作副本和手机 app 代替。
  - `from-firstmate.md:51`：旧命令 `/afk` “Not needed: work goes on while you are away, and cards reach the phone app”。
  - `resources/runbooks/from-firstmate/skills/from-firstmate/mapping.md:98`、`:151`：同样的说法。
- 它的做法是平时就少问用户，真要问就出卡片，用户在手机上答。用户不答，卡片一直等。
- 没有一个开关能改变“谁来回答问题和批准”，所以不能算 yes。

**建议**：先补 DROIDEX 夜里真正会停住的两处（额度重置超过一小时、电脑睡眠），再加一个每个 Project 自己的“无人值守”开关。开关是我们自己的设计，不是照搬 Infin。

## Infin 有的几项

### 只是自动批准

| 项目 | 怎么开关 | 范围和默认 | 依据 |
| --- | --- | --- | --- |
| 成员动作（Crew actions） | Settings → General，三选一：Full access、Automatic review、Ask first | 负责人那台电脑上的全部成员，默认 Full access，直接执行 | `src/shared/approvalMode.ts:14-19`、`docs/action-gate.md:34-37`、`docs/managed-policy.md:239-250` |
| 自己合并 | Settings → Projects 的 Ask before merging | 每个项目一个，默认先问用户 | `docs-site/src/content/docs/projects.md:289-301`、`src/core/storage/projectMigrations.ts:20` |

关掉 Ask before merging，就等于同意任何风险的合并（`docs/delivery-rigor.md:16`）。用户的长期指示也能放行或拦住某些合并（`projects.md:291-298`）。

### 只是定时唤醒

- **Heartbeat**：默认关闭（`resources/runbooks/heartbeat/runbook.json:7`）。
  - 最短每 55 分钟一次，有停住的任务到了该看的时候才发；对部分账号，也会为保住提示缓存而发（`docs/automation.md:137-143`）。
  - 连续 12 次没事就休息（`docs/automation.md:144`）。
  - 它不给新权限：不能开始用户搁置的工作、不能推翻用户的选择、不能花 credits、不能合并（`resources/runbooks/heartbeat/guide.md:21`）。
- **停滞提醒**：一直开着。10 分钟提醒成员，20 分钟叫醒负责人，再过 30 分钟算没理会（`src/core/orchestrator/idleRungs.ts:28-30`）。

### 逐条回答

| 问题 | Infin 的做法 |
| --- | --- |
| 谁回答成员的问题 | 先由负责人（first mate）处理。只有选择、同意、登录、付钱、设备这五类才交给用户（`docs/orchestrator-contract.md:792-799`）。没人管的等待，负责人两次没理会才出卡片给用户。 |
| 谁批准 | 看上面两个开关。没有查到超时后自动替用户回答的机制。 |
| 额度用完 | 成员在安全点停下，重置后继续（`docs/quota.md:628-657`）。任务启动不了时出卡片：换模型，或等重置（`docs/routing.md:208-209`）。 |
| 花 credits、用掉重置券 | 两项默认都关，只有用户能打开（`docs/quota.md:577-587`、`:745-749`）。 |
| 出错 | 走停滞提醒，最后出卡片（`docs/report-sort.md:709-714`）。 |
| 何时停下 | 没有“无人值守时段”，所以也没有结束条件。用户可以停任务、暂停自动化或账号。 |
| 回来看到什么 | 离开时来的卡片保持“新”（更新记录 `cards-stay-new-while-away`）；没经用户点击就结束的工作留一张说明（`docs/card-authoring.md:1908-1911`）。没有找到“你不在时发生了什么”的汇总。 |
| 电脑睡眠 | 成员工作时阻止自动睡眠，合盖仍会睡（`docs/helper.md:436-440`）。 |

## Infin 会放行、DROIDEX 必须等用户的事

以下都**不默认放开**。

| 事情 | Infin | DROIDEX 现在 |
| --- | --- | --- |
| 合入 main | 默认等点击；关掉 Ask before merging，或有长期指示时自动合 | 一律等用户 |
| 公开发布 | 没找到专门的关卡。推断：在 Full access 下，发布命令和普通命令一样直接执行 | 归入 deploy，等用户（`gateNet.ts:61`、`:782`、`:1023-1027`） |
| 删除工作目录外的文件 | Full access 直接执行（`docs/managed-policy.md:241-243`） | 等用户 |
| 付款 | credits 和重置券默认关。其他付款命令没有单独查到规则 | 等用户 |
| 对外发消息 | 经集成发送要有用户给过的同意；任务写自己的项目（推送、PR）不问（`docs/managed-policy.md:248`、`docs/integrations.md:1597-1615`）。推断：用 shell 直接发则按 Full access 执行 | 等用户 |

Infin 只是告诉成员不要自己在 shell 里合并，并没有强制拦住（`docs/forge.md:2457-2459`）。DROIDEX 的关卡更严，不应照搬这一点。

## DROIDEX 现在夜里会停在哪

以下文件都在 `sidecar/src/projects/`。

| 情况 | 现在的行为 | 依据 |
| --- | --- | --- |
| 额度一小时内重置 | 自动等，自动继续 | `harnessFailures.ts:94-98`、`ProjectRuntime.ts:2827-2842`、`:3066-3079` |
| **额度超过一小时才重置** | **出卡片等用户点；停的是负责人时，成员的汇报全部排队** | `ProjectRuntime.ts:2869-2881`、`:3081-3095` |
| 任务因额度启动不了 | 出卡片，但重置后不点也会叫醒负责人 | `DispatchDesk.ts:152-167`、`dispatchStops.ts:285-307` |
| 负责人用 `ask_user` 提问 | 一直等 | `ProjectService.ts:2234-2273` |
| 成员提问 | 交给负责人 | `ProjectService.ts:2592-2612` |
| 成员的普通权限 | 负责人的聊天设为 Bypass 时由负责人决定，否则过了关卡检查就放行一次 | `ProjectRuntime.ts:799-858`、`docs/projects.md:261-269` |
| **电脑空闲睡眠** | **只有 Bot 和 Remote 会阻止睡眠，Project 不会** | `electron/main.cjs:219-232`、`electron/remoteAccess.cjs:11` |

也就是说，成员提问和普通权限这两块 DROIDEX 已经有了，不用照搬。

## 实装方案（等用户决定）

### 第一步：夜里不停工

1. 无人值守时，额度卡片上有“等重置”就自动选它。复用现有的 `carryOut`，不新写等待逻辑。只等 24 小时内的重置；更久的、要重新登录的、崩溃两次的，仍等用户。不会自动换到别的工具或模型。
2. 开关打开期间阻止电脑空闲睡眠。在 `electron/main.cjs` 照 Bot 的做法再建一个 `createKeepAwake`，加一条 `project.keepAwake` 消息。合盖仍会睡。

### 第二步：无人值守开关

- **开关**：每个 Project 一个，默认关，只由用户开关。
- **问题**：`ask_user` 要写明需要用户给什么。属于“选择”的，负责人自己选最容易撤回的做法并记下来；同意、登录、付钱、设备仍出卡片。
- **关卡**：一条都不改。上表五类事和改目标照旧等用户，用户写下的限制照旧优先。
- **结束**：用户关掉开关。负责人随即发一条汇总：完成了什么、替用户选了什么和怎么撤回、什么在等用户。

### 可选：Heartbeat

可以照搬 Infin 的说明文字（MIT，`NOTICE` 已有 Infinitary 条目，要补新的来源文件和提交）。每次都花额度，建议先不做。

### 文件和代码

草稿在同目录的 `unattended-draft.patch`，对 `56ffb3efd` 改 9 个文件，加 70 行、减 4 行。

| 文件 | 改什么 |
| --- | --- |
| `types.ts`、`projectStore.ts`、`projectStateHelpers.ts` | 记录和界面数据加可选的 `unattended: true` |
| `ProjectService.ts` | `setUnattended`，开和关时各给负责人一条说明 |
| `ProjectRuntime.ts` | `waitWhileAway`，自动选“等重置” |
| `leadTools.ts` | `ask_user` 加 `only_user_for` |
| `bridge.ts`、`packages/protocol/src/projects.ts`、`wire/projects.ts` | `project.unattended.set` 命令 |

核心一段：

```ts
private async waitWhileAway(projectId: string, waitingId: string): Promise<void> {
  const record = this.projects.find(projectId);
  const item = record?.unattended && record.waiting.find(({ id }) => id === waitingId);
  if (!item || item.kind !== 'failure' || this.tapping.has(waitingId)) return;
  const wait = item.choices?.find(({ kind }) => kind === 'wait');
  if (!wait) return;
  this.tapping.add(waitingId);
  try {
    await this.carryOut(projectId, item, wait, 'DROIDEX, with the user away,');
  } finally {
    this.tapping.delete(waitingId);
  }
}
```

**草稿还不能直接合入**，还差这些：

- 防睡眠和界面开关没有写。
- `only_user_for` 是必填，现有几处 `ask_user` 测试要跟着改；工具定义变了，`projectSessionTools.ts:14` 的 `lead-9` 可能要升版本，没有验证。
- `sessionGuidance.ts` 的负责人说明要补一句，否则负责人可能把开关说明当成普通汇报。

**草稿验证到哪**：

- 在临时副本里，sidecar 和界面两边的类型检查都通过。
- 写了 3 条临时测试，跑过一次，**3 条都没通过**，报错都出在测试写法：两条在同一测试里开了两个测试环境，一条在负责人的回合结束后调用工具。
- 第三条在报错之前，已走过这些断言：成员等三小时后的重置、“选择”被拒、“同意”照常出卡片、关掉后负责人收到汇总要求。
- 负责人自己额度用完后的自动等待**还没有测到**。改好的测试没能运行，见下面“卡在哪条命令”。

### 旧资料兼容

- 旧 Project 没有这个字段，等于关。
- 旧版 DROIDEX 遇到不认识的顶层字段会原样保留，照常打开（`projectStore.ts:882-906`）。所以字段放在顶层，不放进 `waiting` 或 `workers`，那里多一个字段旧版就打不开。
- 推断：旧版改过 Project 后，开关可能变回关。这个方向是安全的，所以没有把它加进 `RECORD_FIELDS_LEGACY_DROPS`（`projectStore.ts:1038`）。

### 开关放哪

新设计稿里没有无人值守的位置。最接近的是 `source/settings/GeneralPage.tsx:40-43` 的 “Carry on when a usage limit resets”（设计稿的示例数据里是开）。建议放在它旁边，位置由用户定。设置页要保持按需加载，首屏只余约 51 字节。

### 验收步骤

1. 开关关着：额度三小时后重置，仍出卡片。
2. 开关开着：同样情况不出卡片，到点后负责人和成员在原来的工具上继续。
3. 开关开着：重置在 24 小时以后、需要重新登录，都仍出卡片。
4. 开关开着：合入 main、发布、删除、付款、对外发消息，逐条确认仍等用户，等待时其他任务继续。
5. 开关开着：负责人遇到“选择”自己决定；关掉后汇总里列出这一条和撤回办法。
6. 开着时重启应用，开关和等待都还在。
7. 用旧资料打开新版，再用旧版打开新资料，Project 都在。
8. 用真实模型过一夜，看负责人是否照说明做。假模型测不出这一点。

## 要用户决定的

1. 做不做：建议两步都做，先第一步。只做第一步也有用，但问题仍会等用户。
2. 开关放在哪。

## 没查清的

- Infin 文档有一处冲突：`manage-in-your-organization.md:671` 说每次合并都要人点，`projects.md:301` 说可以关掉。本报告按后者和代码。
- 更新记录共 726 条，按关键词筛标题，没有逐条读全文。
- “没有回来后的汇总”是在公开的 docs、src、resources 和英文文档站里没搜到，不代表一定没有。
- 公开发布没有找到 Infin 的专门说明，表里是推断。

## 卡在哪条命令

卡住的是一条合并在一起的 Bash 命令，全在我的临时副本 `/private/tmp/t85-draft.W6EjgR/tree` 里：

1. `git checkout -q sidecar/src/projects/ProjectRuntime.failures.test.ts`，丢掉我自己写错的那版临时测试；
2. 用 `python3 -I` 写入改好的测试；
3. `env -u DROIDEX_PORT_RANGE … node tools/run-tests.mjs … --test-name-pattern=T85` 运行。

它被中断，没有执行。系统没有说明是哪一段触发了批准；推断是第 1 段，因为它会丢弃改动。它不涉及产品代码和用户资料。之后没有再提交它。

## 临时文件（都留着，没有删）

| 路径 | 大小 | 说明 |
| --- | --- | --- |
| `/private/tmp/infin-t85.DjS2QD` | 556 MB | Infin 源码，可重新下载 |
| `/private/tmp/t85-draft.W6EjgR` | 82 MB | DROIDEX 副本和草稿，不含禁查目录，可重建。两个 `node_modules` 是指向 `/private/tmp/t78-w254` 的软链接，清理时不要跟随 |
| `/tmp/t85_titles.py`、`/tmp/t85_titles.out` | 约 247 KB | 更新记录标题，可重建 |

共用副本 `/private/tmp/infin-src.0eHzDM` 只读过，没有改动。

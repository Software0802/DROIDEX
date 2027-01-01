reproduced: yes

# Project 权限测试偶发失败

2027-01-01 · fork `integration/droiedx` 基线 `07c5055eb54a` · Node.js 22.23.4 · macOS

两次 CI 是同一个测试、同一条断言，分类为**测试同步错误**。权限请求成功消费一次性授权时，独立的补报流程可以把一条正常的漏报通知写进负责人收件箱。测试把两次收件箱快照之间发生的所有变化都归给权限请求。

## 线上证据

| PR | 第一次运行 | 第二次运行 |
| --- | --- | --- |
| #86，`dc7d29fe0a61` | [Sidecar tests (3/3) 失败](https://github.com/Software0802/DROIDEX/actions/runs/53148074034/job/164580825153) | [同一提交重跑通过](https://github.com/Software0802/DROIDEX/actions/runs/53148074034/attempts/2) |
| #88，`a24238eaf9bf` | [Sidecar tests (3/3) 失败](https://github.com/Software0802/DROIDEX/actions/runs/53148847590/job/164583231005) | [同一提交重跑通过](https://github.com/Software0802/DROIDEX/actions/runs/53148847590/attempts/2) |

两个日志各只有这一个失败测试。用例名为 `a gate approves one exact command before any card or wake and never an entire bundle`，定义在 `ProjectRuntime.gates.test.ts:269`。两次调用栈均指向 `:281:10` 的 `assert.deepEqual(record().inbox, beforeCommand)`。期望 `[]`，实际是一个 `kind: 'report'` 条目，正文包含 `Report still needed. The worker ended the follow-up without reporting.` 和起始 checkout 的证据。前面的 `proceed_once`、无审批卡两条断言均已通过。PR #83 引入了补报通知。PR #86 的改动不涉及该测试与执行路径，PR #88 在相关服务文件中的差异只涉及详情读取。 [失败断言](https://github.com/Software0802/DROIDEX/blob/dc7d29fe0a61aae67e18257a4328247026a5e344/sidecar/src/projects/ProjectRuntime.gates.test.ts#L269-L298) · [PR #83](https://github.com/Software0802/DROIDEX/pull/83)

## 触发顺序与代码位置

1. 权限夹具的成员使用 `FakeFactorySession`。其默认流结束时不调用 `report`。测试用 `waitForPrompts` 等输入到达，再用 `waitForIdle` 让出一轮 `setImmediate`。第 277 行的 `flush()` 是排入 Project 服务队列的 `TEAM.md` 读取。它能等此前已经排队的服务操作，后台补报完成取证后才会排入写操作。 [权限夹具第 58–64 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/ProjectRuntime.gates.test.ts#L58-L64) · [假成员流第 141–160 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/testing/fakeFactoryRuntime.ts#L141-L160) · [夹具第 129–148 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/testing/projectRuntimeFixture.ts#L129-L148) · [服务读取第 1453–1455 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/ProjectService.ts#L1453-L1455)
2. 成员空闲事件启动后台补报。上一轮催报仍为 `requested` 时，恢复流程读取交接与 checkout，复验当前派工，然后在一次更新中保存 `failed` 状态及漏报通知。负责人随后通过唤醒队列接收通知。 [回合结束第 628–686 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/ProjectRuntime.ts#L628-L686) · [补报恢复第 70–96 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/workerReportFollowUp.ts#L70-L96) · [状态与通知写入第 3014–3037 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/ProjectService.ts#L3014-L3037)
3. 第 278 行读取空收件箱。第 279 行发起权限回调并等待授权消费持久化。若补报写入在下一次读取之前完成、且负责人尚未取走消息，第 281 行会读到一条合法的 `report`。授权分支在成功消费后直接返回 `proceed_once`，不会进入权限路由和开卡。 [授权消费第 2555–2567 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/projects/ProjectService.ts#L2555-L2567) · [权限回调第 592–613 行](https://github.com/Software0802/DROIDEX/blob/07c5055eb54a46b1015bfdfb59401ec155ec375a/sidecar/src/SessionInteractions.ts#L592-L613)

CI 日志证实了断言读取时的状态。本机对照证实上述顺序足以触发同一个结果，以及通知可以独立于权限请求出现。CI 日志没有记录当时的取证耗时或事件调度顺序，无法确定哪一步在两次线上运行间变快或变慢。

## 隔离复验

比对根目录和 sidecar 两份 lockfile 后，从指定工作树用 `cp -cR` 克隆依赖。复现脚本只向临时源码副本注入测试钩子。钩子在服务写入补报通知前暂停，使用 Promise 选择放行点，通知仍由原来的服务保存和投递。测试入口为 `node tools/run-tests.mjs`，使用临时 HOME、假成员和本机 loopback。

| 顺序 | 五次结果 |
| --- | --- |
| `race` 在第一次授权已消费、权限回调尚未返回时放行通知保存 | 5/5 命中原断言。授权从 1 变为 0，审批卡和等待项均为 0，收件箱从空变为 1 条漏报通知。 |
| `without-command` 保留批准，但省略第一次命令回调，再放行通知保存 | 5/5 负责人收到 1 条同样的通知。授权仍为 1，审批卡和等待项均为 0。 |
| `settled` 先完成补报写入、投递和清空收件箱，再开始权限验证 | 5/5 原用例全部通过。首次放行、第二次重新审批、组合命令拦截及取消后保留授权均保留原断言。 |

原始集成基线还运行了 `ProjectRuntime.gates.test.ts`、`ProjectRuntime.permissions.test.ts`、`ProjectRuntime.failures.test.ts`，共 60/60 通过，覆盖报告保存与回合结束重叠、原成员正常补交、沉默后只通知一次及授权并发消费。已控制的失败时序里，新增条目是一条应有的漏报通知，授权和审批状态与预期一致。

## 最小改法

仅改该权限用例。在 `:270` 取得夹具后、第一次 `requestGate('Approve')` 之前，等假成员的漏报状态已持久化且通知已从负责人收件箱确认移除。可通过 `t.waitFor` 同时断言成员的 `missingReport` 匹配 `ended the follow-up` 和 `record().inbox` 为空。保留第 279–281 行的命令结果、审批卡和完整收件箱断言。补报状态排除了初始收件箱也为空的情况。收到通知并清空收件箱是可观察的完成条件。

## 复验命令

在报告所在工作树准备临时副本，进入脚本打印的目录后，分别运行以下三行。第一行预期报告原收件箱断言失败，后两行预期通过。

```sh
node tasks/T221/prepare-repro.mjs
```

```sh
PROJECT_FLAKE_ORDER=race node tools/run-tests.mjs sidecar/src/projects/ProjectRuntime.gates.test.ts --test-name-pattern='a gate approves one exact command'
PROJECT_FLAKE_ORDER=without-command node tools/run-tests.mjs sidecar/src/projects/ProjectRuntime.gates.test.ts --test-name-pattern='a gate approves one exact command'
PROJECT_FLAKE_ORDER=settled node tools/run-tests.mjs sidecar/src/projects/ProjectRuntime.gates.test.ts --test-name-pattern='a gate approves one exact command'
```

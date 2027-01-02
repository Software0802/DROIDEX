reproduced: yes

# 复现负责人启动失败后叫不醒

2027-01-01，在 `Software0802/DROIDEX` 的 `integration/droiedx` 最新提交 `6378f525b32d8a89d0d02bbad0c653b5b717db63` 上复现。负责人第一次开会话失败后，服务商恢复可用，补发消息、成员报告和普通定时唤醒均未触发第二次启动。重新选择同一服务商的明确模型后，负责人启动，四条积压内容一起送达。 [复现基线](https://github.com/Software0802/DROIDEX/commit/6378f525b32d8a89d0d02bbad0c653b5b717db63)

## 已证实

1. 在临时资料中通过 `project.create` 创建合成 Project，负责人选 Codex 默认模型。真实 `ProjectRuntime`、`ProjectService`、`SessionLifecycle` 和 `CodexProvider` 运行于 Node 测试进程。Codex CLI 由本机 JSON-RPC 替身提供，仅拒绝第一次 `thread/start`，此时还没有负责人 `appSessionId`。捕获一次 `session.create_failed` 和一次释放启动名额的通知。
2. 让真实 `CodexProvider.probe()` 检查替身，得到 `ready` 和默认模型 `probe-model`，将结果提供给测试会话目录。后续依次执行下表操作。每步观察 1250 ms，超过一次失败后队列的 1000 ms 合并等待。另用新 Project 单独执行补发消息的预期断言。
3. 通过 `project.lead.set` 将负责人选为 `Codex / probe-model`。第二次 `thread/start` 成功，恰有一次 `turn/start`，其输入包含最初目标和以下三条积压，收件箱清空。

| 后续入口 | 实际结果 | 累计启动尝试 / 负责人回合 |
| --- | --- | --- |
| 用户补发消息 | `project.result.ok: true`。补发消息与最初目标都留在收件箱 | 1 / 0 |
| 成员调用 `report` | 返回 `sent: true`，保存 `HANDOFF.md`，报告进入收件箱 | 1 / 0 |
| 普通定时唤醒到期 | 真实定时器触发，条目从定时列表移到收件箱 | 1 / 0 |

成员由合成身份走真实 `report` 工具处理程序。定时条目由探针通过 `ProjectService.setWake` 预置，测试从到期派发开始覆盖。测试期间负责人保持未绑定，`heldLead` 为空，`waiting` 为 0。两次独立复验中的 5 个 Codex 替身进程均正常退出。

**失败检查** `a fresh message starts the recovered provider after one rejected launch`，补发消息 1500 ms 后启动尝试预期 `2`，实测 `1`，退出码 `1`。同文件的复现及显式恢复检查通过。前次发现的 Codex 默认模型报错已由 fork PR #42 修复，替身注入的是一次 `thread/start` 拒绝，落在同一类绑定前启动失败路径。 [默认模型修复](https://github.com/Software0802/DROIDEX/commit/552d6dc23)

## 根因

- 负责人还没绑定时，`ProjectRuntime.wakeLead()` 通过 `ProjectSessions.open()` 开新会话。创建报错由 `ProjectSessions.createTracked()` 抛回队列，`ProjectWakeQueue.deliver()` 将其转成 `unavailable`。队列只对 `busy` 接受在途 `kick` 且重试，`unavailable` 则将 `watch.stalled` 设为 `true`。失败释放名额触发的 `kick` 发生在结果返回前，因此也会被这个赋值覆盖。 [ProjectRuntime.ts:2208](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectRuntime.ts#L2208-L2232) · [sessions.ts:212](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/sessions.ts#L212-L227) · [SessionLifecycle.ts:489](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/SessionLifecycle.ts#L489-L508) · [ProjectWakeQueue.ts:255–274](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectWakeQueue.ts#L255-L274)
- 后续消息、报告和到点的定时唤醒保存成功后都触发 `react()`。负责人会话 ID 仍是 `undefined`，会话更换分支没有执行。第 141 行的 `!watch.stalled` 便一直阻止安排派发。失败的批次按 `sent=false` 结算，消息得以保留。显式选模型绕过僵局，因为 `setLead()` 主动调用 `queue.kick()`。 [ProjectWakeQueue.ts:98–151](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectWakeQueue.ts#L98-L151) · [ProjectWakeQueue.ts:286](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectWakeQueue.ts#L286-L293) · [ProjectRuntime.ts:389–397](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectRuntime.ts#L389-L397)

## 影响范围和用户体验

**按源码推断。** Codex 是已测入口。其他服务商若在绑定负责人会话前返回同类 `unavailable`，也会经过这个共享队列。后续独立 `kick` 可解停滞，队列重建后也会从持久收件箱重新调度。此次实际确认了选模型恢复，未运行其他服务商、重启和额度重置场景。有会话后因额度或认证中止的 `heldLead` 是单独的路径。 [ProjectWakeQueue.ts:98–119](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectWakeQueue.ts#L98-L119) · [ProjectRuntime.ts:2996](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectRuntime.ts#L2996-L3046)

**按界面源码推断，未启动 Electron。** 首次 `session.create_failed` 会进入错误 Toast。新 Project 随后停在 “The lead is getting ready”。补发消息的成功回执只代表已入队，输入框清空，聊天里没有负责人回复，也没有新的错误提示或可点击的 Project 待处理项。成员可以看到报告保存成功，定时条目会离开计划列表。 [storeEvents.ts:14–25](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/src/hooks/storeEvents.ts#L14-L25) · [LeadChat.tsx:235–257](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/src/features/projects/LeadChat.tsx#L235-L257) · [LeadChat.tsx:341–355](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/src/features/projects/LeadChat.tsx#L341-L355)

## 最小改法

在 `ProjectWakeQueue.ts:130–152` 和 `:263–293` 处理这一种情况。负责人未绑定且启动返回 `unavailable` 时，记住本次尝试的 wake ID。收件箱出现本次未尝试的 wake 时，解除这次停滞，沿用已有合并和退避机制尝试一次。失败结算后基于同一条件重新检查，以接住启动在途时入队的事件。保留 `busy` 的现有处理，失败自己释放名额也不能再次触发同一批空转。现有 `ProjectWakeQueue.test.ts:316` 明确断言追加报告也不会重试，实施时需更新该断言，并保留“没有新条目时只报一次”的覆盖。建议尚未实施。 [既有测试](https://github.com/Software0802/DROIDEX/blob/6378f525b32d8a89d0d02bbad0c653b5b717db63/sidecar/src/projects/ProjectWakeQueue.test.ts#L316-L331)

## 复验资料

`ProjectLeadWakeProbe.test.ts` 和 `probe-results.txt` 随报告交接。把探针复制到上述提交的独立源码副本 `sidecar/src/projects/ProjectLeadWakeProbe.test.ts`，用允许的依赖副本和清空过的环境运行。确认用独立的 `HOME`、`DROIDEX_USER_DATA_DIR`、`DROIDEX_HISTORY_DIR`、`TMPDIR`，且下列文件非空。

```sh
test -s sidecar/src/projects/ProjectLeadWakeProbe.test.ts &&
  node tools/run-tests.mjs sidecar/src/projects/ProjectLeadWakeProbe.test.ts
```

不启动桌面实例。替身使用标准输入输出，Project MCP 调用在进程内完成，不发网络请求。为兼容本机沙箱，探针隔离系统进程表，并只在 `uv_uptime` 被拒绝时替换探针进程的系统 uptime 读数。运行时未使用真实账号、钥匙串或用户资料。产品源码保持基线版本，交接仅包含报告、探针和测试输出。

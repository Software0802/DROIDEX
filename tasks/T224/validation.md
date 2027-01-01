# 修好权限测试 · 验证记录

## 时序核对

- 第一次修复尝试把等待放到 `requestGate('Approve')` 之前；测试超时，因为假成员尚未结束 gate 回复，补报状态还没有触发。这个尝试假定夹具创建后漏报通知就会开始生成，实际代码不支持该假定。
- 第二次尝试把复现钩子放在 `cards` helper 前；它仍在测试里的 `waitFor` 之后。测试再次超时，因为钩子还没放行补报保存，等待就已开始。这个尝试假定 marker 在等待之前，回读源码后发现顺序相反。
- 重新检查实际顺序后，等待留在第一次 `requestGate('Approve')` 之后、`beforeCommand` 收件箱基准之前。复现钩子在这个等待之前放行补报保存，随后由测试观察漏报状态和空收件箱。
- 之后的一次复验仍超时，因为 T221 报告示例的 `missingReport` 是 `ProjectView` 字段，而当前夹具的 `record()` 返回原始 `ProjectRecord`。等待条件改为检查持久化的 `reportFollowUps` 失败状态和空收件箱；这与存储层状态对应。
- 首次可读到补报状态后，隔离钩子还保留了原 `race` 模式的命令消费拦截；它会再次查找已完成的补报写入并超时，导致用例返回 `cancel`。修复后时序本来应在基准前完成补报，移除了这条只服务于旧时序的延迟拦截。

## 结果

- 本轮确认工作树是 `fix/project-gate-notice-test-t224`，并 fetch 到 fork 的 `integration/droiedx` 最新提交 `57f6fcefd13e383c62aa48140ffc9795b1051d04`。复现脚本的夹具锚点曾因测试格式调整而失效，已同步为当前换行结构。
- 使用同一隔离 race 时序重新验证：修复前一次以 `waitFor() timed out` 失败；按 `prepare-fixed-repro.mjs` 放行补报保存后连续 5 次通过，断言保持原样。
- 当前目标测试未提取 race hook 时单次通过。首次沙箱运行因 loopback listener 权限失败，允许后在隔离临时副本和本机测试隔离环境完成复验。
- 推送后首次 PR CI 发现 `ProjectRuntime.permissions.test.ts` 在第二个 permission request 的 lead 唤醒尚未结束时就断言 `list_agents` 拒绝。保留原断言，在第二个请求 `flush()` 后等待 lead idle；该用例连续 5/5 通过，整份权限测试 14/14 通过。
- PR #93 首次 Sidecar tests 分片的唯一失败是上述权限测试。修复提交推送后，Format、Documentation、Frontend、3 组 Sidecar、4 组 Integration、Lint、Quality、typecheck、Electron、Production build、Perf regression gates、Sidecar tests、Integration tests、Quality analysis 均通过；Coverage floors 与 Strict typecheck 按 CI 配置跳过。
- 修复前：按 T221 的 `race` 时序运行一次，失败在原 `assert.deepEqual(record().inbox, beforeCommand)`；实际 inbox 中正好有一条合法的 `kind: 'report'` 漏报通知。
- 修复后：按同一补报状态先落盘、通知送达并从收件箱取走，再记录基准的顺序连续运行 5 次，5/5 通过。原命令、卡片、等待、二次审批、组合命令和取消后的授权断言均未放宽。
- 将存储状态检查收窄为 `state === 'failed'` 后，最终代码又按修复时序连续 5/5 通过。
- 完整 `sidecar/src/projects/ProjectRuntime.gates.test.ts`：30/30 通过。
- `npm run sidecar:typecheck`、`npm run lint` 和 `npm run format:check`：通过；lint 仅保留仓库已有 warning。
- `npm run quality:boundaries`：通过（2989 modules、14519 dependencies）。`git diff --check`：通过。
- PR 首轮 CI 指出类型缩窄、Node 全局导入和格式问题，均已修正。Linux `Sidecar tests`、Integration tests、Electron checks、Production build、Frontend tests、Perf regression gates 和 Quality checks 均通过。
- 第二轮 CI 发现测试文件越过 800 行限制；等待条件压成原子比较，仍同时要求补报状态为 `failed` 且收件箱为空。最新完整 lint 与 format 检查通过。

## 复验位置

复现和复验用临时源码副本，未写入用户的 DROIDEX 应用或资料。原始报告脚本保存在 `tasks/T224/prepare-repro.mjs`；`tasks/T224/prepare-fixed-repro.mjs` 只调整临时副本中的延迟钩子，让补报写入在基准读取前完成。

临时副本位于 `/var/folders/gp/l8_b42b91kd_bpn9rzmvl1480000gp/T/`，每份约 30 MiB：

- `droidex-project-gates-IFK4ZW`：修复前命中原收件箱断言的失败证据。
- `droidex-project-gates-PCQJ65`：第一次修复后 race 时序 5/5 通过的副本。
- `droidex-project-gates-w46LxA`：类型缩窄后的 race 时序 5/5 通过副本。
- `droidex-project-gates-4D07ny`：最终紧凑等待断言的 race 时序 5/5 通过副本与源码。
- `droidex-project-gates-BYYe7P`：本轮修复复现脚本锚点后，未修复时序失败、固定时序连续 5/5 通过的副本。
- `droidex-project-gates-N6ZMky`、`droidex-project-gates-ODRQz0`、`droidex-project-gates-5jftV5`、`droidex-project-gates-HQzCqr`、`droidex-project-gates-7B4Syx`：早期校正插入位置或复现钩子的失败尝试。

九份临时副本共约 270 MiB，包含可重建的最小源码、编译测试产物和依赖链接；目前保留失败与通过的复验证据。按任务清理规则，待复核与下游使用结束后再逐项申请清理。工作树依赖在 `node_modules/` 和 `sidecar/node_modules/`，使用 `cp -cR` 从 t149 克隆，lockfile 均逐字匹配；它们仍供本任务检查使用。

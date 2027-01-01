# 负责人记忆现有投递 · 隔离验证

基线为 fork 的 `integration/droiedx`，提交 `55b97ce8b6c53a56f2694fd5d96ede2232beb149`。Node.js 22.23.4，sidecar lockfile `8c78073f97385c532424c5011bcd6d0b13e11e04`（Git blob）。源码按文件范围复制到临时目录，未包含禁查目录。依赖按锁安装，使用空环境、独立 HOME、独立资料根、无登录的替身 CLI 或进程内假 daemon/client。没有启动用户正在用的应用或走读真实资料。

| Agent | 监听证据 | 已检查 |
| --- | --- | --- |
| Claude Code | Agent SDK 初始化控制帧、CLI 参数及用户消息帧 | 6 |
| Codex | App Server thread 新建/恢复与 turn 输入 | 6 |
| Droid | 适配器 SDK 选项及 daemon 的 stream | 6 |
| Devin | 专用 ACP 创建、加载、提示块 | 6 |
| OpenCode | 专用 ACP 创建、恢复、提示块 | 6 |
| Copilot CLI | 共享 ACP 创建、恢复、提示块 | 6 |
| Grok Build | 共享 ACP 创建、恢复、提示块 | 6 |
| Antigravity | 共享 ACP 创建、恢复、提示块 | 6 |

每行涵盖负责人、成员、普通聊天 × 新建/恢复。调用真实 `start_agent` 得成员 brief 和投影，再将其送到相应的真实适配器。负责人正对照使用真实 `readProjectStart(lead)`。负责人标记 `LEAD_ONLY_17E8` 只出现在负责人载荷。团队标记 `TEAM_SHARED_75EC` 仍出现在负责人和成员。合成文件标记 `FIRST_MATE_FILE_A519` 未出现在任何载荷。普通聊天使用独立合成输入。预先写入的 FirstMate 文件没有任何现有 reader，所以只证明基线的投递链没有扫到该文件；不能以此宣布新实现或厂商原生发现已经验收。Probe 为 57/57（48 个载荷、8 个 Agent 和 1 个外层测试）。既有 83 项 Project/Provider 定向用例也通过。

## 复跑

复用现有 `isolatedTestEnv.ts`。先用 `git archive HEAD package.json packages/protocol sidecar/src sidecar/package.json sidecar/package-lock.json sidecar/tsconfig.json electron tools scripts docs src` 导出到新的临时源码目录，再把同任务的 `memory-probe.mts` 复制到该临时目录的 `tasks/T232/`。在隔离的 HOME、USERPROFILE、TMPDIR 和 npm cache 下安装锁定的 sidecar 依赖，使用 `PLAYWRIGHT_SKIP_BROWSER_GC=1`。Git 环境设 `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0`。启动 Node 前排除账号、环境令牌和真实钥匙串。测试命令从临时目录的 `sidecar/` 执行。

```sh
TSX_TSCONFIG_PATH=tsconfig.json node --import tsx \
  --import ./src/testing/isolatedTestEnv.ts --test ../tasks/T232/memory-probe.mts

node --import tsx --import ./src/testing/isolatedTestEnv.ts --test --test-concurrency=2 \
  src/projects/projectStartPack.test.ts src/projects/leadRotation.test.ts \
  src/projects/projectIsolation.test.ts src/providers/droid/DroidProvider.test.ts \
  src/providers/codex/CodexProvider.test.ts src/providers/claude/claudeSession.test.ts \
  src/providers/acp/AcpHarnessProvider.test.ts
```

主会话轮换套件需要环回监听。沙箱内运行时只有依赖监听的 9 项报 `listen EPERM`，在同样的隔离目录下仅放行临时测试进程后，83 项全通过。未做隐藏 Playwright 产品走查；实装后以隐藏实例和真实适配器载荷检查第一条私有记忆的正向加载与各角色反例，并另核对真实 CLI 如何发现仓库文件。

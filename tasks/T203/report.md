reproduced: yes

# Project｜派工依据加载超时

2027-01-01。用最新 fork `integration/droiedx` 的 `7b8f999a5cdd0d7bf18acc6600e72fac4c36a241` 复现。打开 Project → Settings → General → Routing rationale，约 15 秒后显示 `Couldn't load routing rationale: DROIDEX did not answer. Check the Project before trying again.` 和 **Retry**。后台两次都返回了有效的成功结果，分别在 **24.66 秒**和 **15.91 秒**到达。派工依据被整项目的清理预览拖过了页面的等待时限。

## 隔离实测

在 macOS 上，用 Playwright 的隐藏 Chromium 加载生产 renderer 构建并连接真实 sidecar。测试以独立 HOME、历史目录、Project profile 和回环端口运行。测试入口提供隔离的 WebSocket 地址，未经过 Electron 原生窗口及其 preload。Git worktree 和分支都是真实的合成仓库。`gh api` 由本地替身立即返回空的合并 PR 列表，无需 GitHub、账号或真实 Agent。下表列出 WebSocket 请求到回包耗时。

| 合成 Project | 规模 | 首次结果 | 后台耗时 |
| --- | --- | --- | --- |
| 小项目 | 1 任务、1 成员、1 个登记 worktree | 正常显示 | 469 ms |
| 大项目容量对照 | 200 任务、371 成员、无 worktree 登记、约 65 KB `LEAD.md` | 正常显示 | 20 ms |
| 带登记的同规模大项目 | 200 任务、371 成员、120 个登记 worktree、约 65 KB `LEAD.md` | 红字和 Retry | 24.66 s |
| 同一大项目点 Retry | 相同资料、相同探测 | 红字持续显示 | 15.91 s |

大项目的两个详情请求各返回 360 条清理预览。`gh api` 计数为 241，分别来自小项目 1 次、首次大项目 120 次、Retry 120 次。第一次大项目请求仍在运行时，同一 WebSocket 上的 `project.read` 在 120 ms 成功返回。浏览器收到晚到的 `ok: true` 后，原红字仍然可见。等第一次扫描结束后才点击 Retry，第二次仍然超时。此前一次独立测量也得到相同结果，后台耗时为 27.19 秒和 34.55 秒。

另一个同规模 Project 保留了 120 个本地 worktree 和分支，但使用无派工归属字段的早期登记。当前版本对这批旧登记直接返回保留结果，耗时 357 ms，未调用 `gh api`。能进入后续探测的有效登记是本次最新版复现的重要条件。

### preview.9 时段对照

用 fork 在 2027-01-01 17:24 JST 的 `b3a93c170` 从源码重建，作为 preview.9 同时段参考。安装包的精确构建 SHA 尚未核对。这一时段的 `readDetail` 同样等待清理预览。它按登记逐个解析工作目录、检查 Git 和文件，并用 `lsof +D` 查看占用，还没有最新版的合并 PR 查询。在合成的 120 个登记 worktree 上，界面同样在约 15 秒显示原报错，首次请求和 Retry 的成功回包分别在 **73.59 秒**和 **88.87 秒**到达，各带 120 条预览。两次大项目扫描加一次小项目共调用 241 次系统 `lsof`，未调用 `gh api`。同一连接上的另一条 `project.read` 用时 40 ms。原始记录见同目录 `observed-afternoon.json`。参见 [早期详情读取](https://github.com/Software0802/DROIDEX/blob/b3a93c170/sidecar/src/projects/ProjectService.ts#L940) 和 [早期本地检查](https://github.com/Software0802/DROIDEX/blob/b3a93c170/sidecar/src/projects/projectCleanupPreview.ts#L855)。

早期第一次试跑时，默认的自动回收移除了部分合成 worktree，产生连续 Project 更新，导致详情不断重发。该轮没有作为超时证据。重新生成 profile、关闭自动回收后才取得上述结果。验证数据均由脚本生成。核对版本时的一次项目库搜索附带返回了当前项目的两条摘要，未打开对应条目，这些摘要不参与验证。

**失败检查**在同目录 `reproduce.mjs` 的 `check` 模式中。它从界面打开 General，捕获上述文案和对应请求的迟到结果，再按期望断言派工依据应按时显示。原版退出码为 1，失败断言为 `The rationale should load before the renderer deadline.`，实际值 `timeout`，期望值 `ok`。同目录 `observed-latest.json` 保存本次的请求、回包和关闭记录。

## 请求停在哪里

1. General 挂载就启动 `useProjectRead`，当前版本默认展开 Routing rationale。Project 的 `updatedAt` 变化或者 Retry 递增读取次数时，页面会再读。折叠只影响显示。
2. `readProjectDetail` 经正常 bridge 发送 `project.detail.read`。客户端给每个 `requestId` 设 15 秒计时器。计时器到点删除对应的待处理项并显示通用超时文案。后台工作可以继续，晚到结果因为对应待处理项已删除而被忽略。
3. Sidecar 的 `runCommand` 已接到请求，先执行 `refreshAcceptance`，再调用 `ProjectService.readDetail`。后者在组装详情之前 `await previewWorktreeCleanup(projectId)`。合成资料没有验收条件或合并阶段需要刷新，耗时发生在清理预览。
4. 最新基线的 `inspectProjectCleanup` 将有分支或 worktree 的成员逐个串行处理。符合条件的已完成成员会查登记、目录与本地 Git，再查合并 PR 等证据。预览允许查远端时，单次 `gh` 自己可等 30 秒。这些子步骤结束后，整个详情才经 `project.detail.result` 返回给页面。预览里的 `.catch(() => [])` 只能处理抛出的错误，页面超时不会让它提前结束。

关键源码见 [General 调用](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/src/features/projects/ProjectSettingsDialog.tsx#L142)、[客户端等待和匹配](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/src/features/projects/client.ts#L125)、[后台请求分支](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/sidecar/src/projects/bridge.ts#L562)、[详情读取](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/sidecar/src/projects/ProjectService.ts#L945) 和 [清理预览循环](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/sidecar/src/projects/projectCleanupPlan.ts#L385)。

## 出现条件、Retry 与派工

- **何时出现。** 详情读取总耗时超过 15 秒就会出现。登记 worktree 多、磁盘或 Git 检查慢，或者最新版的远端检查慢，都能把请求拖过时限。任务数、成员数和负责人文件大小相同的容量对照通过，成员全部结束的大项目也能命中故障。源码显示，频繁更新 `updatedAt` 会重发请求，已经发出去的扫描会继续，可能进一步争用资源。
- **Retry。** 每次发送新 `requestId` 并从头重做。请求路径恢复到 15 秒内时才会刷新。持续耗时会重复超时，两轮最新版复现均如此。在重试等待期间，之前的红字继续显示。
- **派工影响。** 这条读取链负责显示。`start_agent` 的路由由派工逻辑按任务类型、配置和服务商额度选择，不等待 Settings 的 Promise 或清理预览。并发 `project.read` 成功，说明复现时 sidecar 还能服务其他请求。派工算法的 8 项既有定向测试通过。隔离实验没有启用真实账号发起派工，未量化重叠扫描对启动速度的间接资源影响。参见 [派工逻辑](https://github.com/Software0802/DROIDEX/blob/7b8f999a5cdd0d7bf18acc6600e72fac4c36a241/sidecar/src/projects/dispatchStops.ts#L59)。

## 最小改法

解除 `ProjectService.readDetail` 对清理预览的等待。详情照常返回派工说明、额度时间字段与约束。清理预览由现有的 `project.cleanup.preview` 请求提供，在 Settings 里单独加载、提示失败和重试。继续复用 Cleanup 页已有的 Run preview 和原有安全检查。清理预览在加载时显示自身的状态。保留通用 15 秒时限。验收时，用相同资料确认清理预览超过 15 秒期间，Routing rationale 已显示，并验证清理请求的结果只更新清理区域。

## 复跑说明

使用 Node 22 与安装好的 Playwright Chromium。锁文件一致时可克隆两套依赖，跳过安装钩子。环境变量 `PLAYWRIGHT_SKIP_BROWSER_GC=1`，用 `ROUTING_BROWSER` 指定已安装的 headless shell。`seed.mts` 在提供的临时目录内生成 profile、仓库和 `LEAD.md`。用 Vite 构建 renderer，sidecar 使用标准 `build:main` 的 esbuild 参数和 `historyPersistenceWorker`、`usageWorker` 入口，在同一个临时目录下产出。运行 `reproduce.mjs <fixture> <renderer 目录> <sidecar 入口> check 4101`。只记录结果时可用 `observe`。早期源码因持久化字段不同，生成资料时用 `seed.mts <临时根目录> 120 legacy`。

```sh
TSX_TSCONFIG_PATH=sidecar/tsconfig.json node --import tsx tasks/T203/seed.mts "$run" 120
PLAYWRIGHT_SKIP_BROWSER_GC=1 ROUTING_BROWSER="$chromium" \
  node tasks/T203/reproduce.mjs "$fixture" "$renderer" "$sidecar_entry" check 4101
```

`run` 是专用的临时根目录，`fixture` 取生成器输出的 `root`。数据量用于复现本机的 15 秒超时，运行更快的机器可增加第三个参数生成更多登记。

既有定向测试中，Project 面板 10 项、派工路由 8 项、筛选的 Bridge 5.8 三项通过。首次跑整个 `projectBridgeV2` 文件时，最后一项 Group 6a 在 180 秒文件上限超时，前四项已通过。该整套结果仍有一项未验证。

# Project 离线资料搬迁

工具随源码提供。用近期 Node.js 22 运行，所需模块随 Node 和本仓库提供。保留打包时的源码提交、源应用版本、目标应用版本和封存校验值。真实切换在批准后使用停写且只读挂载的快照，保持源应用退出，并把原快照和原版本留作回退点。

## 打包和启用

以下路径均为操作者指定的目录。使用真实绝对路径，避免符号链接和 junction。输出目录须尚未创建，父目录须已存在。打包端可以是 Mac。启用端使用清单所列的目标平台。

```text
node --experimental-transform-types tools/project-migration/migrate.cjs pack SNAPSHOT INVENTORY.json NEW_BUNDLE
node --experimental-transform-types tools/project-migration/migrate.cjs verify BUNDLE SEAL
node --experimental-transform-types tools/project-migration/migrate.cjs apply-git BUNDLE SEAL
node --experimental-transform-types tools/project-migration/migrate.cjs enable BUNDLE SEAL
```

`pack` 返回封存文件的 SHA-256，即后续命令的 `SEAL`。通过独立的可信渠道保存和比对该值。工具生成一份私用目录包，传输由操作者在批准的渠道单独加密完成。每次启用都复验全包。含 Git 差量时，先应用并在 Git checkout 仍停写时启用。纯资料包跳过 `apply-git`。

在隔离实例的启动环境将 `DROIDEX_USER_DATA_DIR` 设为清单的 `targetProfile`，并使用独立的用户目录。先核对 Project、计划、库、Canvas、记忆和附件。迁入的 Project 有 `archivedAt` 和 `paused`，旧的调度状态和会话对应关系保存在 `migration-history/project-state.json`。原会话断开执行绑定，旧代理授权、运行时日志、Bot 状态、PR watch 状态、定时任务与配对留在源端。需要继续工作时，由本人恢复项目并用新会话恢复一名负责人和一位成员，再逐项决定是否打开自动化。

旧聊天由离线命令读取和搜索。输入保留摘要的聊天也可搜索标题。附件文件名随聊天返回，可在 `chat-attachments/objects` 下打开。项目草稿若已明确采集，可从 `migration-history/drafts.json` 读回。

```text
node --experimental-transform-types tools/project-migration/migrate.cjs search PROFILE "搜索词"
node --experimental-transform-types tools/project-migration/migrate.cjs chat PROFILE APP_SESSION_ID
```

## 冻结快照和清单

快照根目录含 `profile/`、`history/`，以及需要时的 `history-export/` 和 `git/`。路径和 SHA-256 明确写入清单。SQLite 数据库取应用退出后的已 checkpoint 副本，非空 WAL 或 rollback journal 会拒绝。清单里的源根是**记录中的原地址**，和快照临时存放位置无关。最长的完整路径组件匹配优先。未映射的结构化地址会拒绝。标题和消息正文保留原文。

下面的占位符须替换为各文件的 64 位十六进制 SHA-256。按实际资料填充 `files`、聊天和数据库条目。

```json
{
  "version": 1,
  "sourceVersion": "冻结时的应用版本或提交",
  "projectId": "9f51f844-a231-4e69-91f7-7c8caaba30e6",
  "sourceProfile": "/Volumes/Mac/Profile",
  "sourceHistory": "/Volumes/Mac/History",
  "targetProfile": "C:\\dev\\migration\\Project Profile",
  "workspaces": {
    "/Volumes/Mac/Repo": "C:\\dev\\recovered\\repo",
    "/Volumes/Mac/Worker": "C:\\dev\\recovered\\worker"
  },
  "record": { "sha256": "<record.json SHA-256>" },
  "files": {
    "projects/9f51f844-a231-4e69-91f7-7c8caaba30e6/PLAN.md": "<SHA-256>",
    "projects/9f51f844-a231-4e69-91f7-7c8caaba30e6/TEAM.md": "<SHA-256>"
  },
  "library": null,
  "history": null
}
```

- **Project。** 记录在 `profile/projects/<projectId>/record.json`。仅有旧版共享 `records.json` 时，设置 `record.legacy: true` 并填写共享文件的哈希。用冻结的旧版为回退另建保持副本时，只有旧式快照且没有降级保护的 Project 可以加 `legacyTarget: true`。保留计划、团队记忆、任务 brief、handoff 与 notes。Markdown 中直接链接的绝对文件地址会重绑。
- **库和记忆。** `library` 指定 `profile/library/library.db` 的 `sha256`、全部获准的 `artifacts` 和 `memories` ID。可选 `workspaceKeys` 只选无其他 Project 归属的工作区记忆。工具重新建立库数据库并校验条目、历史版本和引用对象，`files` 必须列出相应的 `library/objects/<hash><ext>`。 `null` 表示已确认没有需迁的库资料。
- **Canvas 和附件。** `canvases` 可以列出归属于已选聊天的画布。任务和库引用的画布也必须包含在 `files`。录入 head、每个不可变 revision、其文件和所引用资产的哈希。 `canvasLibrary` 可显式列出由已选画布保存的副本。聊天和草稿引用附件时，`attachments` 填 `profile/chat-attachments/attachments.json` 的哈希，`files` 列出对应对象。
- **聊天。** `history.index` 和可选的 `history.search` 是 `history/session-index.sqlite`、`history/session-search.sqlite` 的哈希。 `history.chats` 按 `appSessionId` 列齐当前及早期负责人、成员和关联的救援聊天。值为 `null` 时保留摘要。值为哈希时，从 `history-export/<appSessionId>.json` 读取经审阅的 `{ id, title, cwd, messages: [{ role, text, at }], attachments: [] }`。也可用 `{ segments: [{ providerId, sha256 }], attachments: [] }` 选取 `history-export/<providerId>.jsonl`，工具按索引中的 provider 绑定核对归属，从 DROIDEX、Droid 或 Codex 消息行提取可读文字。其他格式先导出为审阅过的 JSON。创建时间有摘要时取自缓存，保留缺原文的条目。
- **设置。** 模型、分支、任务安排与其他可移植 Project 设置随记录迁移。可在 `files` 加入审阅过的 `window-appearance-preferences.json`。可选 `drafts` 填 `history-export/project-drafts.json` 的哈希，文档形为 `{ projectId, entries: [{ appSessionId, cwd, text, attachments }] }`。草稿留在离线导出里。隐私模式在新资料目录启用。
- **资料边界。** 白名单按 Project、关联会话和内容哈希拣选。审阅素材本身仍是必需步骤。文本会拒绝常见的私钥和 token 样式，工具无法从任意正文、图片或 Git 对象判定全部敏感内容。冻结范围应剔除凭据、登录状态、其他 Project 私有内容、可重建产物和越界链接。Git 历史可能含旧密钥，也须单独审阅。

## 已有仓库副本上的增量

先用之前归档的恢复说明在 Windows 物化已核对的 Git 基线，把仓库与外置工作树放在同一个恢复父目录下。原始归档留在当地，补差量可以用同一批已审核的对象及文件清单。仓库的 fork/origin 配置由该恢复说明中的安全配置提供。

在清单中加 `git: { target, reviewedObjects: true, worktrees, entries }`。 `target` 是恢复父目录。 `worktrees` 列出 `{ checkout: "worker", metadata: "repo/.git/worktrees/worker" }`。各条 `entries` 使用相对恢复目录的 `{ path, before, source, executable }`。 `before` 是已恢复 Windows 文件的哈希，`source` 是冻结输入 `git/<path>` 的哈希。用 `null` 表示某一侧没有文件。将 refs、stash、reflog、批准的新增 Git 对象、各工作树的 HEAD 和索引、已改及获准的未跟踪文件列入冻结差异。工具支持已核定范围的 pack/idx 或 loose objects。它按字节生成差量，重绑 linked worktree 的双向指针，并保存覆盖或移走前的 Windows 文件。未变化的内容不随包带走。工作树中路径、大小写、执行位、链接和忽略项另据恢复清单确认。

`sidecar/regression` 在路径解析前排除。初次归档内已保留的原 Git 对象由原流程持有。对无法证明不新增受限内容的对象、批次和 git 工件单独停放，完成真实切换前再处理。工具不扫描共享 Git 对象库来生成打包清单。

停写状态下的 `apply-git` 会先核对全量差量所触及的基线文件，再逐项切换。发现不同哈希即停止。中断时保留目标根内的 `.droidex-migration-<seal>` 日志。先确认旧进程完全退出和目标仍停写，再检查并移走空的 `<Git 目标>.git-migration-claim`，重跑同一条命令。这个过程中先不要用 Git 刷新索引。已完成的同一差量允许重复执行。启动后做的新提交和改动保留在 Windows checkout。

## 回退

先退出迁入的隔离实例并停写 Windows 仓库，再执行以下命令。归档必须是原启用目录的一个尚未存在的同卷同级目录。

```text
node --experimental-transform-types tools/project-migration/migrate.cjs rollback PROFILE NEW_SIBLING SEAL
```

回退用一次目录改名封存 Windows profile，包括启用以后新写的资料，Git checkout 和差量前的版本继续留在 Windows。外置 provider HOME 若有新增会话，按切换时清单单独封存。回 Mac 时从冻结快照另做一份已核对的保持副本，用匹配的原版本打开，再由人处理接续。获准的新增 Git 工作按复核后的提交或补丁取回。Windows 新聊天作为单独的历史或交接资料留存。不要把已运行的新 profile 直接交给旧版本。

普通打包错误会清理本次生成的暂存目录。进程被强制结束可能留下 `.project-migration-*`，它不是已启用资料。包缺项、额外文件、内容被截断、错误封存值或已有目标都会拒绝安装。

## 合成演练

```text
node --experimental-transform-types --test tools/project-migration/rehearse.test.cjs
```

用例覆盖任务和计划、库版本、Canvas 及附件、记忆、设置、聊天正文和仅存摘要、Mac 到 Windows 的字段重绑、禁止跨 Project 数据和凭据、漏项、半写被终止、损坏、重复运行，以及回退后保留 Windows 新资料。Git 用例通过真实小仓库复验未推送提交、stash、工作树、暂存与未暂存差异和未跟踪文件，模拟差量已写一半后继续。临时目录由用例清理。

云端工作流在 `windows-2025` 执行同一套用例，在 Linux 启动真实 sidecar 两次，读取已保持的 Project 和计划，并监测合成的 agent 及 gh 调用。Windows 安装包首启、真实目录规模、实机登录、写保护及原版回退在获准切换时另验。

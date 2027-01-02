# DROIDEX Dev 1.8.4-preview.8 · 打包与走查记录

## 版本与包
- 源提交：fork 集成分支 `integration/droiedx` 的 `06d98ed1f`（含 Codex 不选模型修复 552d6dc23）。
- 相对 preview.7（`56ffb3efd`）共 115 个提交；主要是 Project 走查修复、图片发送到 Claude Code、Bot 权限与文件夹授权、Codex 未建线程前的模型写入修复。
- 候选包：`release/stage-06d98ed1f-OkCr9Q/mac-arm64/DROIDEX Dev.app`（工作树 `thread-project-6ae201b6-t127-w303-preview8`）。
- 标识核对：Bundle ID `app.software0802.droidex.dev`，名称 `DROIDEX Dev`，版本 `1.8.4-preview.8`，`previewSource` 为 `06d98ed1f…`，与 preview.7 相同。
- 签名：临时（ad-hoc）签名，`codesign --verify --deep --strict` 通过；未创建证书，未动钥匙串。
- 候选包不含探针（`probe.cjs` 不在 asar 内）；隔离测试副本单独打包并带探针。

## 隔离检查
- `tools/preview/check.sh` 通过：测试副本在沙箱 HOME 中正常启动、隐藏、退出；固定资料目录与其他 DROIDEX 的哨兵文件未被改动。

## 原地升级（合成 preview.7 资料）
- 资料来源：用 preview.7 对应提交 `56ffb3efd` 的隔离测试副本，在沙箱 HOME 中真实写入：1 个 Project（Seed Release，带集成分支）、1 个 Bot 及其会话、Library 文档 seed-note、完成的引导（onboarding `completed: true`）。
- 退出 preview.7 后，用同一沙箱 HOME 启动 preview.8 测试副本（原地升级）。
- 结果：Project、Bot 会话（"Hi Seed Release!" 仍为 Delivered）、Library 文档、设置均在；升级前后文件清单对比，没有文件丢失，只有应用自身状态（会话历史、Library、Project 记录等）被写入。
- 再次重启后，无人值守开关保持开启。

## 走查结果（隔离副本，Playwright 经本机调试端口）
| 项目 | 结果 |
|---|---|
| 多个 Bot | 通过：新建 Support Bot、Review Bot，Bots 列表共 3 个 |
| Project 新界面 | 通过：项目页、项目选项、设置（通用、成员、模型等分页）正常打开 |
| 无人值守开关 | 通过：关→开，保存后重新打开为开，重启后仍为开 |
| Library | 通过：升级后 seed-note 在列；上传 Markdown 文档可打开 |
| 主聊发大图 | 见已知问题 1：图片留在输入框，发送被拒绝 |

## 已知问题
1. **附件发送被拒绝（preview.7 已有，不是本次引入）**：通过"文件"或"照片和文件"选择图片后发送，`commit-attachments` 报 `Refusing to use a path outside the attachments object store`，图片留在输入框，消息不发出。preview.7 与 preview.8 在同样步骤下表现一致（A/B，新沙箱 HOME）。资料未丢失（草稿留在输入框）。本次不拦截，记入问题清单。
2. **沙箱没有可用的代理 CLI**：Claude Code、Codex、Droid 均未安装，项目 lead 启动报 `spawn droid ENOENT`，Bot 回复显示 "nothing to think with yet"。因此没有验证真实代理回复、真实派工、真实图片到达模型。
3. **Codex 不选模型修复（552d6dc23）**：只验证了代码与其自带单测（由集成分支提供），走查中未在 UI 里实际选模型验证。
4. **首次启动出现建议浮层**："Your next prompt, already written"（Tab 采用建议），升级后首次打开即出现，设置里显示 "Turn on in Settings"。需确认是否为预期的测试期行为。
5. **附件后的焦点**：选择附件后焦点离开输入框，需要先点击输入框再回车；preview.7 上同样如此，未作改动。

## 替换步骤（需用户同意并退出应用后执行）
1. 用户自己退出 `DROIDEX Dev`（菜单退出或 Cmd+Q），确认没有相关进程。
2. 将 `release/stage-06d98ed1f-OkCr9Q/mac-arm64/DROIDEX Dev.app` 覆盖到 `/Applications/DROIDEX Dev.app`（删除旧包需另行批准）。
3. 启动一次，确认版本为 `1.8.4-preview.8`，资料目录 `~/Library/Application Support/DROIDEX Dev` 不变。
4. 预计约 5 分钟（复制约 400 MB，首次启动约 30 秒）。
5. 回退：preview.8 可能写入了新状态，回退到 preview.7 未验证，需要先备份资料目录。

## 清理清单（未删除，等用户确认）
- 工作树 `thread-project-6ae201b6-t127-w303-preview8`：`release/stage-06d98ed1f-q8dnR0`（首次失败的残留，约 0.4 GB）、`release/test-06d98ed1f-Cat9UT`（测试副本，走查已完成，约 0.4 GB）；两份 `node_modules` 为 cp -c 克隆，完成后可移除。
- 工作树 `thread-project-6ae201b6-t127-w303-seed7`（preview.7 种子，走查完成，整树可删）。
- `/private/tmp`：`droidex-preview-test-8D1LeZYk`、`droidex-preview-test-ab7-2ondx6`、`droidex-preview-test-ab8-NapES1`、`droidex-preview-test-seed7-kDJnva`、`t127-fixture-0Y9tHT`（均为本任务产生，合计约 14 MB）。
- 不属于本任务、保留不动：`/private/tmp/droidex-preview-test-w256-seed-91PNjJ`（66 MB）。
- 磁盘：当前剩余约 3.1 GiB，已接近 3 GiB 门槛；后续不再打包。

## 分支
- `t127/preview-8`（工作树 preview8）：在 `06d98ed1f` 上提交了 `tools/preview`（由 preview-6 带过来，无路径需要改，工具从未引用 `~/Applications`）。未推送。

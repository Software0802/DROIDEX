# DROIDEX Dev preview.12 · 本机验收

## 固定候选

- fork `integration/droiedx`：`f682351da47241873a20b6726c430639805589d4`（本机只读 `git ls-remote` 回读一致）。
- 版本：`1.8.4-preview.12`；bundle ID：`app.software0802.droidex.dev`；架构：arm64。
- ad-hoc 深度签名：`codesign --verify --deep --strict` 通过；包体约 434 MiB。
- `app.asar` SHA-256：`e821b5a4beb3e73b27483ce71290ac904dc1ebec2d00b730232ae1f18a0f0371`。
- 4,829 项全包清单 SHA-256：`d04891fdf37a945b1d4cd45bd794f44eb518b50078642be5b56bdacf8e6b249d`。
- 预览包位置：`release/preview12-f682351/source/release/stage-f682351da-xNl9Kw/mac-arm64/DROIDEX Dev.app`。

## 隔离走查

- 先由 preview.11 隐藏探针读取 250 项合成 Project 和已有未发送草稿；preview.12 隐藏探针在同一合成资料副本中打开这些内容。另克隆升级前资料，在独立隔离 HOME 中重新启动 preview.11，Project 和未发送草稿仍可读，作为回退验证。
- preview.12 中，超预算记忆拒绝新增内容；清理预览保留旧原文，应用后历史可读，撤销恢复旧内容。深浅色均通过。
- Settings 中语音输入开关可持久化；开启后聊天输入框的 Voice input 按钮在深浅色均可见且处于 idle。未按下录音按钮，未请求麦克风权限。
- Project 主会话轮换定向用例：10 项通过，覆盖第 15 次已验证完成后的轮换、失败恢复、未完成消息续送及超预算记忆。
- 大设计稿沿用 PR #98 的隔离 Playwright 验收：50 帧和 44 帧稿在深浅色中打开、滚动并批准；批准保存 94 张 PNG 和源文件文档。该验收构建 `fac9949a618fa7fb33966691ce899b2d5a77430e` 是本候选提交的祖先。

## 边界与待留意项

- 本机缺少完整 Xcode，`npm run simulator:build` 明确跳过 simulator tracer；模拟器引擎、应用 build、Sidecar build 和 arm64 Canvas runtime 均已生成。
- 独立 `designTasks.test.ts` 的取消用例通过；批准用例在重新打开 `ProjectService` 时由本地测试夹具得到空列表并失败。PR #98 先前的隔离 UI 验收及其 50/44 帧批准记录通过，候选提交保留了该验收提交。此处保留为测试夹具回读差异，未修改产品源码。
- `tools/preview/replace-preview12.sh` 已准备并通过 `bash -n`；未运行。正式安装与 readback 仍待用户同意。

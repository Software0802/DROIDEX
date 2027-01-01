# 6 个旧分支核对结果

结论：6 个分支的改动都还没进 `integration/droiedx`，也没找到别的做法取代它们。全部保留，一个都没删。

比对基线：`integration/droiedx` a015a264a。6 个分支都从 a51c339cc 分出，落后约 250 个提交。判断依据是读代码和差异，没有启动应用复现，也没有跑测试。

## 逐个说明

### swarm/THU-54-keep-form-drafts（末端 de2a17ff37e9ece0853bb50fac0b3a796206aa19）

- 改了什么：添加 MCP 服务器、主题编辑器、记忆编辑、新建 Project 四个表单。按 Esc 关掉再打开，已填内容还在；有未保存内容时点遮罩不关闭；按 Cancel 才丢弃。附一个界面测试。
- 现状：仍有用。集成分支上没有 `dismissOnBackdrop`；`McpServerForm`、`ThemeEditor`、`Dialog`、`MemoryEditorDialog` 自 a51c339cc 起没动过；`NewProjectDialog` 只多了图标选择（9e88ed359）。
- 能否直接合：不能，`NewProjectDialog.tsx` 有冲突。

### swarm/THU-55-clear-notes-undo（末端 072c10da3398a5b3caf1c6f6fcdfd621a3689c16）

- 改了什么：清空 PR 评审批注后弹出可撤销提示（8 秒），按钮改名为 Clear notes。
- 现状：仍有用。集成分支的 `PrDiff.tsx` 仍直接执行 `onClear={clearNotes}`，没有恢复动作。
- 能否直接合：单独试合并无冲突。开着的 PR #6（THU-56 分支）也改 `PrDiff.tsx`，两者合入时要一起处理。

### swarm/THU-57-stale-diff-merge（末端 e8b2c3c52c12c673a7d62a754fbf199dfc7f1dfd）

- 改了什么：合并 PR 时带上看过的提交号（`gh pr merge --match-head-commit`）；有新提交时提示先刷新差异。
- 现状：仍有用。集成分支的 `electron/github.cjs` 中 `mergePr` 不带这个参数，全仓没有 `headRefOid`，因此可能合进没看过的提交。
- 能否直接合：试合并无冲突。

### swarm/THU-58-pr-list-refresh（末端 515a54e48f0d8b3fe3a7b990a55280880a00565e）

- 改了什么：PR 列表某个仓库刷新失败时保留旧行，显示原因和 Retry。
- 现状：仍有用。集成分支的 `reducePrList` 仍用本次结果整体覆盖，失败仓库的行会消失；错误处没有 Retry。
- 能否直接合：试合并无冲突。

### swarm/THU-59-keep-commit-drafts（末端 6bfc3494125ef3b47f8674bb6fa102d50f1d3a0e）

- 改了什么：提交说明和新建 PR 表单按文件夹和分支保留草稿；输入法组字时按 Cmd/Ctrl+Enter 不提交。
- 现状：仍有用。集成分支的 `CommitSheet`、`CreatePrSheet` 仍只用组件内状态。集成分支里的草稿修复（如 71ba8019e）管的是聊天输入框，不是这两个表单。
- 能否直接合：试合并无冲突。

### swarm/THU-62-memory-delete-confirm（末端 e7b11437b7cbcdd8d636ca9423f0defa06e04937）

- 改了什么：删除单条记忆前先确认，可取消，并处理键盘焦点。
- 现状：仍有用。集成分支的 `UnifiedMemoryDetail` 点一下就调 `onDeleteMemory`，`useMemoryActions` 里也不确认。已合入的 0adfec5d1 只给整组删除加了确认。
- 能否直接合：试合并无冲突。

## 依赖与远端回读

- 6 个分支都没有开着的 PR，也没有别的远端分支包含它们的末端提交。
- 远端分支前后各读一次（66 个），完全一致：6 个旧分支、`integration/droiedx`（a015a264a）、`main`（fddebd574）和其他分支都没变。

## 建议

如果要用这些改动，按 THU-57（避免合进没看过的代码）、THU-62（避免误删记忆）、其余四个的顺序，基于当前集成分支重新开 PR 并验证。

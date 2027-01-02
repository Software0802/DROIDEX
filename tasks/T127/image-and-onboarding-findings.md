# T127 · 图片发送被拒与首次引导 · 调查记录

范围：preview.8 隐藏测试副本（`release/test-06d98ed1f-Cat9UT`，源 `06d98ed1f`），沙箱 HOME 在 `/private/tmp/droidex-preview-test-t127w303-*`，假 Claude Code（sh 脚本，见 `scripts/launch.sh`）。没有改产品代码，没有读用户的 DROIDEX Dev 及其资料，没有退出或替换应用。

## 1. 替换审批

- 当前工具里没有撤回 gate 的工具（ToolSearch 只返回了定时和监控类工具）。
- 因此无法确认"替换"审批卡片是否仍挂着，也拿不到卡片原文。需要负责人或用户在界面上确认或撤回。

## 2. 选好的图片发送时被拒绝

**界面原文**：选择图片后发送，图片留在输入框，文字也留在输入框，消息不发出。界面 toast 的原文是 `Could not keep the attachments for this prompt. Try sending it again.`（`src/components/composer/commitOwnedAttachments.ts:18`）。本次截图中没有抓到这条 toast，界面上只看到输入框和图片卡片保留；toast 原文以代码为准。

**日志原文**（`app.log`）：
`Error occurred in handler for 'commit-attachments': Error: Refusing to use a path outside the attachments object store`

**拒绝的代码路径**（都在 preview.8 工作树的源码里核对过）：
1. `electron/attachments.cjs:322`：`pathCounts` 抛错。路径不在 `chat-attachments/objects` 目录下，就抛这条。
2. `electron/attachments.cjs:328-329`：`commitAttachments` 调用 `pathCounts`。
3. `electron/filesIpc.cjs:111-112`：IPC `commit-attachments` 转到 `commitAttachments`。
4. `src/components/composer/commitOwnedAttachments.ts:10` 调用 IPC，`:18` 弹 toast。
5. 发送点：`src/components/bots/chat/MessageField.tsx:81`，`commitOwnedAttachments([...files])`，其中 `files` 是 Bot 草稿里的全部文件。

**根因**（真问题，与有没有 agent 无关）：
- Bot 聊天的"照片和文件"菜单（`src/components/bots/chat/AddToMessage.tsx:84-86`）调用 `pickFiles()`，拿到的是磁盘上的原路径。
- `src/components/bots/chat/draft.ts:105-107` 的 `addPaths` 把原路径直接写进草稿的 `files`，没有复制进对象库。
- 发送时 `MessageField.tsx:81` 把这些原路径交给 `commit-attachments`，`pathCounts` 拒绝，发送中止，草稿恢复。
- 拒绝发生在 main 进程的 commit 阶段，早于任何 provider。假 agent 没有收到任何用户消息，所以"没有 agent"不是原因。

对照：粘贴图片走 `draft.ts:136` 的 `keep()`，图片先经 `saveImage` 复制进对象库，再提交，不被拒绝。主输入框（`PromptInput.tsx`）只提交 `readyFiles/readyImages`，选来的普通路径进 `attachedFiles`，不会被提交，所以主输入框的选文件路径本次没有遇到这个拒绝（未在主输入框里完整验证发送）。

**测试结果**（Bot 聊天，同一个已完成引导的沙箱 HOME）：

| 场景 | 图片 | 结果 |
|---|---|---|
| 选文件 | 小图 200px，8.7 KB | 被拒绝，文字和图片都留在输入框 |
| 选文件 | 大图 4000px，587 KB | 被拒绝，文字留在输入框，日志同上 |
| 粘贴 | 小图 | 发送，输入框清空 |
| 粘贴 | 大图 | 发送，输入框清空 |

**未完成的部分**：
- 粘贴的消息没有变成假 agent 的用户消息（假 agent 的接收文件里没有 `"type":"user"` 的行）。Bot 聊天显示 "Bot has nothing to think with yet"，粘贴成功的判断只依据输入框清空，没有拿到 agent 收到的内容。
- 主输入框的选文件和粘贴没有在假 agent 下完整跑通：主输入框的发送在 Droid 设置未完成时被挡住，假 Claude 的握手也只在重启后才生效，后面没有时间再做。
- 大图是 4000px、587 KB。没有测超过 40 MB 或超过插话上限的图。

## 3. 升级后首次打开的 "Your next prompt"

代码位置：
- `src/features/suggestions/SuggestionsAnnouncement.tsx:11`：标题 "Your next prompt, already written"，按钮 "Turn on in Settings"，内容是一个 `Announcement` 模态框。
- `src/features/announcements/Announcements.tsx:33`：只在 `suggestionSettings.predictions === false`（还没开过建议）时为新；`:44-45` 首次设置期间或打开设置时不弹。
- 同文件 `:46-48`：`whenYouPause` 等用户停下来才弹，弹出时立即 `rememberSeen`，所以只出现一次。
- `src/components/ui/Announcement.tsx:28`：`Dialog` 带 `onClose`；X 按钮（aria-label "Close"）见同文件末尾。

**会不会挡住操作**：是模态框，打开时挡住背后界面，直到关闭。

**能不能关掉**：能。点 X 或按 Esc 关闭（Dialog 的 onClose），或点 "Turn on in Settings" 打开设置的 Suggestions 页。不会重复出现，因为弹出时就已记录为已看过。

**本次是否实测**：没有在界面上看到它的出现。代码判断为"升级后首次出现一次"；实际出现时机（是否在已升级资料中出现）未实测。

## 4. 已保存的证据

- `scripts/`：驱动脚本（`launch.sh`、`common.cjs`、`bot-case.cjs`、`send.cjs`、`clear-draft.cjs`、`run-bot-cases.sh`）和运行记录 `bot-cases.log`。
- `scripts/bot-pick-small-sent.png`：选文件小图被拒后的界面截图。

## 5. 注意事项

- 磁盘剩余约 2.46 GiB（`df -k /` 2,575,616 KB 可用），接近 2 GiB 门槛。
- 为了重跑，我删除过一次沙箱里的假 agent 接收日志（`fake-agent-received.jsonl`）。它在沙箱 HOME 里，不是用户资料，但仍属于删除，在此说明。
- 沙箱目录和测试副本未删除：`/private/tmp/droidex-preview-test-t127w303-*`、`/private/tmp/t127-drive2`、`release/test-06d98ed1f-Cat9UT`。
- 用户的 DROIDEX Dev（`/Applications/DROIDEX Dev.app`）一直在运行，没有碰它。

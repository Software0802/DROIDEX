# DROIDEX Dev 1.8.4-preview.11 新功能和已知问题

Apple Silicon 本机预览版。源码固定为 Software0802/DROIDEX 的 `a8a6fa7e4343b68a14df30a72d4ce356c2f8b053`。发布说明以当前安装的 preview.9 为升级起点。[构建来源](https://github.com/Software0802/DROIDEX/commit/a8a6fa7e4343b68a14df30a72d4ce356c2f8b053)

**候选包与升级验收待完成。** 已回读固定提交和本机 preview.9 签名。磁盘不足，preview.11 尚未构建，双主题和合成升级待跑。以下功能来自对应合入记录。

## 从 preview.9 升级可以试什么

- **Project 任务和成员**。任务显示产出数和成员改动文件数，悬停可查看 Todo，成员对话优先显示结果。负责人对话可以展开汇报和报错。PR 检查结束后，成员可以继续任务。
- **Project Context**。Memory 支持分组、搜索、一句话新增和整理旧记忆，整理后可查看原文。笔记可以按可读标题搜索和打开。
- **推送与合入**。Project 的受管成员工作树在推送前检查作者、提交者和签署身份。受身份保护的 PR 通过本地 Git 合入，避免在新合并提交中公开私人邮箱。[身份检查](https://github.com/Software0802/DROIDEX/pull/78) · [本地合入](https://github.com/Software0802/DROIDEX/pull/82)
- **清理已合入任务**。在 Project details → Cleanup 可以预览工作树、分支和构建产物。默认只预览，删除需要授权；符合条件的已合入远端分支也可以清理。[清理预览](https://github.com/Software0802/DROIDEX/pull/77) · [远端分支](https://github.com/Software0802/DROIDEX/pull/81)
- **新成员环境和补报**。匹配固定依赖种子时可自动准备依赖。成员结束后漏交汇报，Project 会向原会话催报一次。[准备依赖](https://github.com/Software0802/DROIDEX/pull/80) · [补报](https://github.com/Software0802/DROIDEX/pull/83)
- **Codex 语音通话**。这一版补齐 Codex 聊天中的语音播放与恢复；本机的 X-ASR 离线听写仍在设置中的 Voice input。[语音通话](https://github.com/Software0802/DROIDEX/pull/79)
- **Bot Customize**。Thinks with 集中显示服务、账户和模型，Who does what 管理具体任务交给谁，Permissions 单独显示权限。[精简 Bot 设置](https://github.com/Software0802/DROIDEX/pull/84)
- **Ubuntu 和本机检查**。Ubuntu 安装包走查修正了 Project 上方的设置页 Esc、Bot 提示的位置和已有其他 agent 时的安装提示。本机检查在遍历前跳过隔离的回归目录。[Ubuntu 修复](https://github.com/Software0802/DROIDEX/pull/65) · [Ubuntu 验收](https://github.com/Software0802/DROIDEX/actions/runs/53143941841) · [本机检查](https://github.com/Software0802/DROIDEX/pull/75)

## 已知问题与回退

- **Bot 账户开关会丢弃**。preview.11 读取旧 Bot 记录时移除旧的逐账户开关。之前明确关过的账户可能重新参与选择，请在新版的 Thinks with 和 Who does what 核对。新版保存过的资料无法恢复这些旧开关。回到 preview.9 时，应同时恢复首次启动 preview.11 前保存的资料副本。需保留新版写过的资料以便取回升级后的内容。
- 计划使用本机 ad-hoc 签名，关闭自动更新。换装后 macOS 可能重新请求麦克风或钥匙串访问。合成演练使用隔离资料和替身；真账号语音、系统授权和用户资料由实机试用确认。
- X-ASR 听写首次使用需要约 176 MB 模型。已有离线识别证据来自 preview.10。Codex 语音通话在 preview.11 的增量走查仍待完成。
- Project 的删除与远端分支清理只在合成仓库验收。安装脚本会等待旧版及其后台进程退出，备份资料后才替换应用。换装回读会核对版本、签名和源码提交，并把已禁用的旧版移出 `/Applications`。

# DROIDEX Dev 1.8.4-preview.11 新功能和已知问题

Apple Silicon 本机预览版，以当前安装的 preview.9 为升级起点。构建固定在 Software0802/DROIDEX 的 `1ec642ddd78f1142bc06ce982ceb9f6729f4bf38`，包内版本和源码提交、arm64 架构和深度签名均已核对。[构建来源](https://github.com/Software0802/DROIDEX/commit/1ec642ddd78f1142bc06ce982ceb9f6729f4bf38)

## 新功能

- **Project 任务和成员**。任务显示产出数和成员改动文件数，悬停可查看 Todo，成员对话优先显示结果。负责人对话可以展开汇报和报错。PR 检查结束后，成员可以继续任务。
- **Project Context**。Memory 支持分组、搜索、一句话新增和整理旧记忆，整理后可查看原文。笔记可以按可读标题搜索和打开。
- **Project 记忆预算**。旧的超限记录仍可读，升级时会保留原文。新增受 UTF-8 字节预算限制，超限有原因提示。Project 设置中的 Memory 可以预览清理、查看保留的原文并撤销。全局上限 1,500 字节，单个 Project 上限 4,500 字节，其中 Project rules 上限 2,000 字节。[记忆预算与清理](https://github.com/Software0802/DROIDEX/pull/92)
- **推送与合入**。Project 的受管成员工作树在推送前检查作者、提交者和签署身份。受身份保护的 PR 通过本地 Git 合入，避免在新合并提交中公开私人邮箱。[身份检查](https://github.com/Software0802/DROIDEX/pull/78) · [本地合入](https://github.com/Software0802/DROIDEX/pull/82)
- **清理已合入任务**。在 Project details → Cleanup 可以预览工作树、分支和构建产物。默认只预览，删除需要授权；符合条件的已合入远端分支也可以清理。[清理预览](https://github.com/Software0802/DROIDEX/pull/77) · [远端分支](https://github.com/Software0802/DROIDEX/pull/81)
- **新成员环境和补报**。匹配固定依赖种子时可自动准备依赖。成员结束后漏交汇报，Project 会向原会话催报一次。[准备依赖](https://github.com/Software0802/DROIDEX/pull/80) · [补报](https://github.com/Software0802/DROIDEX/pull/83)
- **派工依据**。Project 设置的 Routing rationale 显示负责人、额度读取时间和派工原因。派工信息独立于清理预览加载。文档同步移除了已过时的成员并发上限说明。[派工依据](https://github.com/Software0802/DROIDEX/pull/88) · [Project 文档](https://github.com/Software0802/DROIDEX/pull/85)
- **Codex 语音通话**。可以在 Codex 聊天中开始通话，断线后在同一个聊天重拨并查看已经完成的转写。本机的 X-ASR 离线听写可在设置中的 Voice input 开启。[语音通话](https://github.com/Software0802/DROIDEX/pull/79)
- **Bot Customize**。Thinks with 集中显示服务、账户和模型，Who does what 管理具体任务交给谁，Permissions 单独显示权限。[精简 Bot 设置](https://github.com/Software0802/DROIDEX/pull/84)
- **Bot 权限**。可以分别设置创建、删除、向其他 Bot 发消息。Bot 发消息采用独立的一问一答，发起删除时要等用户确认卡批准。已有的消息权限沿用保存值。[创建与发消息](https://github.com/Software0802/DROIDEX/pull/86) · [删除确认](https://github.com/Software0802/DROIDEX/pull/91)

## 修好的问题

- **中文 Markdown 加粗**。在加粗内容后紧接中文正文和标点时，加粗标记正确结束。[中文加粗修复](https://github.com/Software0802/DROIDEX/pull/89)
- **Ubuntu 界面**。修正了 Project 上方的设置页 Esc、Bot 提示的位置和已有其他 agent 时的安装提示。[Ubuntu 修复](https://github.com/Software0802/DROIDEX/pull/65) · [Ubuntu 安装包验收](https://github.com/Software0802/DROIDEX/actions/runs/53143941841)
- **本机检查范围**。本机检查在遍历前跳过隔离的回归目录。[本机检查](https://github.com/Software0802/DROIDEX/pull/75)

## 已知问题

- **旧 Bot 账户开关会丢弃**。preview.11 读取旧 Bot 记录时移除旧的逐账户开关。之前明确关过的账户可能重新参与选择，可在新版的 Thinks with 和 Who does what 核对。旧的消息权限、可用文件夹和执行权限按已保存值读取。
- **回退需要同时恢复应用和资料**。preview.9 可能拒绝读取含新版字段的 Bot 记录，新版保存时也会丢弃 preview.9 所需的旧账户字段。新版的 Project 记忆清理标记、历史与撤销信息使用了新格式，preview.9 无法识别。换装会在旧版退出后完整备份资料。回退时使用该备份，并另存新版写过的整个资料目录。切换后新写的聊天、设置和 Project 内容只在新版资料中。
- 候选包使用本机 ad-hoc 签名，自动更新关闭。换装后 macOS 可能重新请求麦克风或钥匙串访问。语音的开始、静音、断线重拨、聊天归属和挂断使用合成音频与替身核对。真账号语音、系统授权和用户资料留待实机试用。
- X-ASR 听写首次使用需要约 176 MB 模型。
- Ubuntu 26.04 的无托盘安装检查在首次运行和重跑中均未收到标题栏关闭请求。同批 Ubuntu 24.04 和 26.04 的桌面走查已通过。[Ubuntu 重跑记录](https://github.com/Software0802/DROIDEX/actions/runs/53150641666/job/164602885859)
- Project 的删除与远端分支清理只在合成仓库验收。安装脚本会等待旧版及其后台进程退出，备份资料后才替换应用。换装回读会核对版本、签名和源码提交，并把已禁用的旧版移出 `/Applications`。

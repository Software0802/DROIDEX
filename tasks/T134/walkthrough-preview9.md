# DROIDEX Dev 1.8.4-preview.9 · 打包、升级与走查记录

## 包
- 源提交：fork `integration/droiedx` 的 `6378f525b`。
- 候选包：任务工作树下 `release/stage-6378f525b-CIvZVJ/mac-arm64/DROIDEX Dev.app`。替换完成前不要清理这个工作树。
- Bundle ID `app.software0802.droidex.dev`，版本 `1.8.4-preview.9`，资料目录与 preview.7 相同；临时签名，`codesign --verify --deep --strict` 通过；不含探针。
- 隐藏测试副本通过 `tools/preview/check.sh`。

## 原地升级（合成 preview.7 资料）
用 preview.7（`56ffb3efd`）测试副本在沙箱里写入：一个 Bot 及对话、一个 Project 及两个任务、一份 Library 文档、一个普通聊天和一条未发送草稿。preview.9 原地打开后全部仍在，消失的文件只有数据库自身轮换的日志。旧 Project 的 Bypass permissions 为开，Unattended mode 为关。

## 回退
- 升级后只是打开过：preview.7 能打开全部内容。
- 用过新功能后：preview.7 打不开含设计任务的 Project（提示 `holds something this version does not know`，文件未改动）；聊天、Bot、Library、另一个旧 Project 正常。所以替换脚本会先复制资料目录。

## 走查（打包后的隐藏测试副本；agent 用假 Codex，`gh` 用假脚本，无网络）
| 项目 | 结果 |
|---|---|
| 多 Bot | 通过：新建 Support Bot，两个 Bot 各自收发 |
| Bot 聊天“Photos and files”选图 | 通过（preview.8 的已知问题已修） |
| 主聊选图、粘贴图 | 送达：agent 收到文件路径（按设计不带图片项，未验证模型看到图） |
| 子会话选图 | 同上，以路径送达 |
| Project 负责人聊天选图 | 通过：收到图片项和路径 |
| Project 新界面 | 通过 |
| 默认 yolo 开关 | 通过：新旧 Project 默认开，可关，重启保留 |
| 无人值守 | 开关默认关、可开、重启保留。额度等待和防睡眠未验证 |
| 任务自动完成 | 通过：PR 已合并且检查通过后，任务自己变 Done |
| Design 出稿到点头 | 通过：点头前实装任务排队，点头后开工，稿子进 Library |
| 语音输入设置 | 设置项齐全。未下载模型、未录音、未触发麦克风授权 |
| Library | 通过：旧文档仍在，Project 产物出现 |
| 深色、浅色 | 主要页面各截一遍，无页面错误 |

## 已知问题
1. 自动完成的任务显示 “Not accepted · Merged with its checks passing: <链接>”，带警告色。代码里是有意区分“没人点头验收”，措辞容易让人以为被拒。
2. 回退到 preview.7 后打不开用过新功能的 Project（见上）。
3. 临时签名每次不同，换包后麦克风等系统授权、钥匙串访问可能再问一次。实际换版时系统日志记录到一次钥匙串提示；麦克风授权未实测。
4. “Your next prompt” 等一次性介绍弹窗会在首次打开时出现，按 Esc 或点 X 关闭。
5. 语音输入首次使用要下载约 176 MB 模型。

## 未验证
- 真实 agent、真实额度、真实 GitHub。
- 修好后的替换脚本没有替换过真实应用。

## 实际替换（2027-01-01）
用修复前的脚本（`c35d7636d`）。16:54:54 新版复制到应用旁的 `.incoming-` 目录；16:56:46 旧版退出；16:56:48 用户再打开时，系统启动的是 `.incoming-` 里的新版（系统日志）；脚本只认正式路径，没发现它，16:56:52–55 复制资料，16:56:56 换名，日志写 `DONE`。那个实例随后找不到 sidecar 文件，16:57:59 退出；16:58:14 起从正式路径运行。

原因（推断）：`.incoming-` 目录里是完整且版本更新的应用，macOS 按应用标识挑中了它。

后续处理：
- 资料副本在新版写入之后才复制（25 个文件晚于启动时间），已改名为 `….NOT-CLEAN-copied-after-preview9-started` 并附说明文件。
- 旧版只挪不删，签名校验通过。挪回：
  `mv ~/Library/Application\ Support/.droidex-dev-replaced/DROIDEX\ Dev.app.previous-20270101-165450 /Applications/`
- 挪走后系统按标识默认打开正式版；Spotlight 索引仍只收录挪走的旧版，没有收录正式版（索引状态为只读，没有重建）。

## 替换脚本的修复与演练
只有正式路径下保留 `Contents/`，其余副本改为 `Contents.off`；按应用标识查运行中的副本；复制资料时一旦应用启动就停下。用法见 `tools/preview/README.md`。

用假应用和临时资料演练（`tasks/T134/walk/rehearse-swap.sh`、`rehearse-reopen.sh`、`rehearse-linger.sh`，假的 `lsappinfo` 让演练看不到用户正在用的应用），全部通过：正常替换；另一路径的副本在跑时一直等待；复制途中从正式路径或别处打开都停下、旧版原样、半份副本标 `.not-clean`；子进程残留时等待；换入后校验失败则换回旧版。另在真实 `launchd` 下用假应用启动，它因用户正在用的应用而一直等待，说明按标识查得到；随后注销，未走到换入。

`Contents.off` 挡住系统打开这一点，没有对真实 LaunchServices 单独验证。

## 走查脚本的两个注意点
- 不要点打开系统原生文件框的菜单项（Library 的 `Upload file…`），隐藏实例会直接退出；用 Playwright 给 `input[type=file]` 设文件。
- 测试包要放在 `/private/tmp` 这类工作树之外的位置运行，否则沙箱读不到上层 `.git`，主聊会报 `This temporary worktree is being removed`。

## 待清理（未删除）
- `/private/tmp/t134-walk`（测试包克隆、截图、假安装目录和演练目录；显示 17 GiB，多为 APFS 克隆，当天演练独占约 7 MiB）
- `/private/tmp/droidex-preview-test-t134-*`、`/private/tmp/droidex-preview-test-RpkfYiWs`（沙箱资料）
- `/private/tmp/t134-build.log`、`t134-stage.log`、`t134-probe.log`、`t134-check.log`
- 任务工作树：`release/test-6378f525b-*`、`release/stage-6378f525b-*`（演练用到）、`release/replace-run-*`、`release/verify-w315`
- preview.7 测试包仍引用 `thread-project-6ae201b6-t127-w303-seed7`（已克隆到 `/private/tmp`，原树可清）
- 旧版应用和两份资料副本：等用户确认新版正常后单独申请删除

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
3. 临时签名每次不同，换包后麦克风等系统授权、钥匙串访问可能再问一次（推断，未实测）。
4. “Your next prompt” 等一次性介绍弹窗会在首次打开时出现，按 Esc 或点 X 关闭。
5. 语音输入首次使用要下载约 176 MB 模型。

## 未验证
- 真实 agent、真实额度、真实 GitHub。
- 替换脚本只在假目录里彩排过：`launchd` 下改 `/Applications` 是否被系统拦截没有试过。被拦时脚本写日志退出，旧版不动。

## 替换办法
见 `tools/preview/README.md`。用户同意后在任务工作树里运行（参数都写在脚本里）：

```
bash release/replace-preview9.sh
```

脚本先把新版复制到应用旁边并核对，再等应用和它启动的进程全部退出，最多等 24 小时。当前脚本在假目录里试过：`launchd` 全流程、残留进程 80 秒、复制资料时重新打开应用。日志在 `release/replace.log`。
取消等待：`launchctl bootout gui/$(id -u)/<启动时打印的名称>`。

然后用户退出应用。日志末行出现 `DONE` 后再打开；耗时取决于资料目录大小。

## 走查脚本的两个注意点
- 不要点打开系统原生文件框的菜单项（Library 的 `Upload file…`），隐藏实例会直接退出；用 Playwright 给 `input[type=file]` 设文件。
- 测试包要放在 `/private/tmp` 这类工作树之外的位置运行，否则沙箱读不到上层 `.git`，主聊会报 `This temporary worktree is being removed`。

## 待清理（未删除）
- `/private/tmp/t134-walk`（测试包克隆、截图、假安装目录）
- `/private/tmp/droidex-preview-test-t134-*`、`/private/tmp/droidex-preview-test-RpkfYiWs`（沙箱资料）
- `/private/tmp/t134-build.log`、`t134-stage.log`、`t134-probe.log`、`t134-check.log`
- 任务工作树：`release/test-6378f525b-*`；候选包和依赖在替换完成、核对通过前保留
- preview.7 测试包仍引用 `thread-project-6ae201b6-t127-w303-seed7`（已克隆到 `/private/tmp`，原树可清）

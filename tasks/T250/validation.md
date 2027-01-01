reproduced: no

本定稿取代项目库条目 `a1116eb2-26f2-4ea8-bceb-ead0b2e42f41`，以本份记录为准。

# DROIDEX Dev preview.12 · 本机验收（定稿）

候选包通过大设计稿功能验收，可以进入换装审批。正在使用的 preview.11 继续运行，换装脚本等待用户同意。

## 固定候选

- fork `integration/droiedx` 的固定提交为 `f682351da47241873a20b6726c430639805589d4`。包内 `previewSource` 与之相同。
- 版本为 `1.8.4-preview.12`，架构为 arm64，bundle ID 为 `app.software0802.droidex.dev`。验收前后均通过 `codesign --verify --deep --strict`，签名为 ad-hoc。
- 验收前后 `app.asar` SHA-256 均为 `e821b5a4beb3e73b27483ce71290ac904dc1ebec2d00b730232ae1f18a0f0371`。打包记录的 4,829 项全包清单 SHA-256 为 `d04891fdf37a945b1d4cd45bd794f44eb518b50078642be5b56bdacf8e6b249d`。
- 候选位于 `release/preview12-f682351/source/release/stage-f682351da-xNl9Kw/mac-arm64/DROIDEX Dev.app`。

## 隔离走查

用同版本 Electron 45.8.2 的外部测试宿主运行。它启用隐藏窗口、独立 HOME、模拟钥匙串和本机回环 Playwright，并以只读方式直接载入候选包内原始 `app.asar`、sidecar 和 Canvas runtime。测试覆盖这些打包资源的实际执行。原生启动由独立测试宿主承接。受限的测试进程无法访问用户 HOME 和系统钥匙串。两份任务使用 PR #98 的合成帧缓存，44 帧稿另补入合成图层数据。[PR #98 的验收方法](https://github.com/Software0802/DROIDEX/pull/98)

| 合成稿 | 完整帧详情下限 | 实际画布快照事件 | 点击 Approve design | 重启后回读 |
| --- | ---: | ---: | --- | --- |
| 跨电脑续聊 44 帧 | 9,031,798 字节 | 24,466 字节 | 12.1 秒，44 张 PNG 和 1 份源文件文档 | 批准状态、时间、帧修订和文件一致 |
| 语音入口 50 帧 | 11,488,750 字节 | 58,131 字节 | 13.6 秒，50 张 PNG 和 1 份源文件文档 | 批准状态、时间、帧修订和文件一致 |

两份稿都从 Project 任务详情点 Open design，滚动到指定的最后一帧，再回任务详情点 Approve design。深浅色各打开两份稿，重启后在两种主题中再次滚到末帧，选中末帧并等预览渲染。全部 94 张 PNG 都逐文件读取，核对 SHA-256、PNG 块 CRC、压缩像素数据和 1520 × 1020 尺寸。两份源文件文档也逐文件回读并核对 SHA-256。退出后回环端口已关闭。

- 44 帧重启后 [浅色末帧](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-light-remote-last.png)、[深色末帧](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-dark-remote-last.png) 和 [批准状态](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-light-remote-approval.png)。
- 50 帧重启后 [浅色末帧](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-light-voice-last.png)、[深色末帧](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-dark-voice-last.png) 和 [批准状态](/private/tmp/droidex-preview12-design-lh8gNdpx/shots/restart-dark-voice-approval.png)。

此前隔离走查已覆盖 preview.11 升级和回退、250 项合成 Project 与草稿、深浅色语音输入按钮及设置持久化、记忆清理预览与撤销、主会话轮换的 10 项定向用例。此次沿用这部分证据。

## 批准用例和云端核对

- macOS、Node `22.23.4`。从候选提交的干净工作树复制源码，排除保留目录。比对根目录和 sidecar 的 `package.json`、`package-lock.json` 后克隆已安装依赖，以隔离 HOME 执行 `node tools/run-tests.mjs sidecar/src/projects/designTasks.test.ts`。用隔离临时目录 6 次、用本机默认临时目录 1 次，批准和取图期间取消两条每次均通过。源码、锁文件和断言均保留原样。
- 此前一次尝试的 `MODULE_NOT_FOUND: esbuild` 发生在打包测试入口时，补齐依赖后消失。更早的失败记录称，批准用例重开 `ProjectService` 后列表为空。相关检查在 `sidecar/src/projects/designTasks.test.ts:69` 和 `:74`，从 `:42` 读取重开后的首个 Project。原始日志未留存。在 `f682351da` 上装好依赖后，7 次复跑均未复现。早先空列表的原因未确定。
- GitHub 回读 PR #102 最终 head 为 `e8f00c7a6b88a45d67e3f9acbeba8e6e64af6254`，合入提交为 `f682351da47241873a20b6726c430639805589d4`。二者 Git 内容树都是 `60183e0d5710af7253b9481d5609d82a0df38e82`。[PR #102](https://github.com/Software0802/DROIDEX/pull/102)
- 最终 head 的 GitHub Actions `53177594719` 中，Sidecar tests (1/3) 的日志逐条记录了批准与取消用例通过，该分片共 774 项通过。该结果对应相同内容树的 PR head。[Sidecar tests (1/3) 日志](https://github.com/Software0802/DROIDEX/actions/runs/53177594719/job/164673740134)

## 交付边界

- 本机缺少完整 Xcode，打包时跳过 iOS 模拟器的 SwiftUI 源码行 tracer。模拟器引擎和 arm64 Canvas runtime 已生成。
- 中文发布说明位于 `tools/preview/preview12-release-notes.zh-CN.md`。换装脚本 `tools/preview/replace-preview12.sh` 已重新通过 `bash -n`，状态为待用户同意。

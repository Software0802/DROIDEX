# DROIDEX 官方安全公告与更新建议

查阅日期为 2026-12-30（日本时间）。范围为官方 macOS 1.8.3、1.8.4 及查阅时已发布的后续版本。未检查本机安装包、运行状态、账户或权限，也未更改设置。

**如果仍在用官方 1.8.3，建议保存工作，等任务空闲后更新到 1.8.4。** DROIDEX [只支持最新正式版，不向旧版回补修复](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/SECURITY.md#L55-L58)。如果已是 1.8.4，继续留意下一次官方更新。两个版本都锁定 Electron 45.8.2，升级到 1.8.4 不会带来随后发布的 Electron 45.8.3 补丁。

## DROIDEX 公告和发布记录

- [官方安全公告页](https://github.com/droidex-anas/DROIDEX/security/advisories)显示没有已发布的安全公告，[公开接口](https://api.github.com/repos/droidex-anas/DROIDEX/security-advisories?state=published)返回空数组。公开记录无法证明没有未公开的问题，也无法判断某台 Mac 是否发生过安全事件。
- [官方发布列表](https://github.com/droidex-anas/DROIDEX/releases)最新为 [1.8.4](https://github.com/droidex-anas/DROIDEX/releases/tag/v1.8.4)，于 12 月 30 日 05:39 发布。查阅时未见后续正式版或预发布版。[原版说明](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/releases/v1.8.4.md#L16-L28)列出 Codex 安装识别、模型与消息错误提示、OpenCode 状态、Bot 合并检查计数及 Claude 等待超时等修复，未标注安全修复或 CVE。无法据此指定 DROIDEX 层面的安全修复版本。
- 1.8.3 及以前从[旧版官方镜像](https://github.com/droidex-anas/droidex-releases/releases/tag/v1.8.4)读取更新，镜像也已发布 1.8.4。官方[发布文档](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/releasing.md#L3-L10)说明两个渠道的关系。主仓提供从 1.8.3 升级的 Apple silicon 与 Intel 增量包。

## Electron 版本和补丁

[1.8.3 锁文件](https://github.com/droidex-anas/DROIDEX/blob/0f0f778baad7a40791fc501920e64ff392cd121c/package-lock.json#L9253-L9255)和 [1.8.4 锁文件](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/package-lock.json#L9253-L9255)均为 **45.8.2**。[依赖声明](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/package.json#L125)允许兼容更新，但官方 macOS 发布流程[按锁文件安装](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/.github/workflows/release-macos.yml#L64-L72)后[打包](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/.github/workflows/release-macos.yml#L140-L150)。这是发布清单证据，未解包验证二进制，也不涵盖同版本号的自编译包。

- [Electron 45.8.2](https://releases.electronjs.org/release/v45.8.2) 包含 Chromium 156.0.8078.159 和 Node.js 24.24.0。[支持政策](https://www.electronjs.org/docs/latest/tutorial/electron-timelines#version-support-policy)覆盖最近三个稳定主版本各自的最新次版本。查阅时 [45.8.x 仍在支持范围](https://releases.electronjs.org/)，[45 系列计划于 2027-04-27 结束支持](https://releases.electronjs.org/schedule)，日期可能调整。
- **已有更新的补丁。** [45.8.3 发布说明](https://github.com/electron/electron/releases/tag/v45.8.3)及[官方发布元数据](https://api.github.com/repos/electron/electron/releases/tags/v45.8.3)显示，12 月 30 日 09:05 发布的版本修正了协议资源目录边界处理，并回移 Chromium 修复。发布说明未列出对应 CVE，也未确认 DROIDEX 受影响。下表中的 45.1.0 跨源读取修复是另一项变更。应通过后续官方客户端更新获取新版运行时，无需自行替换应用内的 Electron。

### 45 系列已公开修复

核对 [Electron 官方公告](https://github.com/electron/electron/security/advisories)及[公开版本范围](https://api.github.com/repos/electron/electron/security-advisories?state=published&per_page=100)。下表按厂商列出的 45 系列修复版本归组，链接指向每份公告。**45.8.2 已高于下表全部修复版本**，这些记录不能说明 DROIDEX 1.8.3 或 1.8.4 仍受影响。

| Electron 修复版本 | 厂商公告涉及的项目 |
| --- | --- |
| 45.1.0 | [macOS ASAR 完整性校验](https://github.com/electron/electron/security/advisories/GHSA-296p-m29w-w257)、[协议资源跨源读取](https://github.com/electron/electron/security/advisories/GHSA-5q23-9fhh-mfv4) |
| 45.0.0-beta.6 | [eMudhra 中间证书处置](https://github.com/electron/electron/security/advisories/GHSA-jr5w-w6x2-84p9)、[并发连接证书验证](https://github.com/electron/electron/security/advisories/GHSA-9qg3-w338-qgj3)、[新窗口会话与偏好继承](https://github.com/electron/electron/security/advisories/GHSA-9vrx-2w5f-5mw4) |
| 45.0.0-alpha.13 | [指针锁定权限归属](https://github.com/electron/electron/security/advisories/GHSA-x562-297c-g43g) |
| 45.0.0-alpha.9 | [帧订阅](https://github.com/electron/electron/security/advisories/GHSA-3qxv-5xgr-q7w9)、[macOS 离屏渲染](https://github.com/electron/electron/security/advisories/GHSA-h3v5-h239-pg29) |
| 45.0.0-alpha.6 | [新窗口 SameSite Cookie 限制](https://github.com/electron/electron/security/advisories/GHSA-2p8c-gr87-2676) |
| 45.0.0-alpha.5 | [打开外部链接的权限归属](https://github.com/electron/electron/security/advisories/GHSA-997q-gvvc-jwmx)、[HID 与 USB 权限归属](https://github.com/electron/electron/security/advisories/GHSA-fw47-9c62-h3vw) |
| 45.0.0-alpha.4 | [浏览器扩展的标签页访问权限](https://github.com/electron/electron/security/advisories/GHSA-98mx-cjp9-gchm) |
| 45.0.0-alpha.3 | [Web Serial 权限撤销](https://github.com/electron/electron/security/advisories/GHSA-xg9c-2ch6-w8pq) |

另有一条容易误读的 macOS 更新公告。[Electron 的 CVE-2026-102672](https://github.com/electron/electron/security/advisories/GHSA-vv43-5jgx-7qv8) 有一行从 40.0.0-alpha.1 起未写上限，[GitHub 公告库](https://github.com/advisories/GHSA-vv43-5jgx-7qv8)对应行截止于 41.10.5 之前。两处均列出 39.8.10、41.10.5、42.0.0-beta.2 为修复版本。厂商明确限定使用 Squirrel.Mac 自动更新的应用。DROIDEX [1.8.3](https://github.com/droidex-anas/DROIDEX/blob/0f0f778baad7a40791fc501920e64ff392cd121c/README.md#L129-L130) 和 [1.8.4](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/README.md#L136-L137) 均记载使用 Sparkle，现有证据不支持将这条公告归为 DROIDEX 已知受影响项。

## 客户端操作建议

1. **更新应用。** 在 Mac 菜单中选 **DROIDEX → Check for Updates…**。如出现 **Download**，下载后等工作保存完毕再选 **Restart to update**，重启后核对版本。[官方更新步骤](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/releasing.md#L300-L312)说明了侧栏提示。手动下载时只使用官方发布页，按设备架构选 DMG，对照同页的 SHA256SUMS 校验。官方说明应用为[自签名且未经 Apple 公证](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/README.md#L123-L137)，来源或校验值异常时停止安装。
2. **限制电脑控制。** 在 **Settings → Computer use** 逐项检查，尤其是默认允许读取的浏览器。敏感应用选 `ask`，临时操作选 **Allow once**。**Always allow** 会跨会话保留。此设置仅约束内置工具，[不覆盖终端命令或代理自带工具](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/architecture.md#L350-L378)。不需要时，在 macOS **系统设置 → 隐私与安全性** 关闭 DROIDEX 的辅助功能、[录屏与系统录音](https://support.apple.com/zh-cn/guide/mac-help/mchld6aa7d23/mac)和完全磁盘访问权限，相关功能将受限。[应用权限说明](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/deployment-observability.md#L156-L164)
3. **检查远程设备。** 不用远程访问时关闭 **Settings → Remote**。在 **Devices** 撤销陌生或闲置设备，临时使用选 **Ask every time**。这种配对允许五分钟内重连，用完可主动 **Disconnect**。[配对期限](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/remote.md#L19-L39)及[关闭与撤销说明](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/remote.md#L110-L115)
4. **复核共享服务。** 1.8.4 [扩大了 MCP 服务共享范围](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/releases/v1.8.4.md#L7-L8)。在 **Settings → MCP servers** 关掉不用的连接，仅保留可信服务。连接器标为只读的操作可能直接运行，批准写入前核对对象与内容。[连接器设置](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/connectors.md#L29-L35)及[审批规则](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/connectors.md#L72-L83)
5. **按需关闭诊断。** 在 **Settings → Privacy & diagnostics** 分别关闭 **Crash reports** 和 **Anonymous usage analytics**。这两个开关不控制代理向模型提供方发出的请求。[官方隐私说明](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/README.md#L139-L158)

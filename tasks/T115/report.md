# DROIDEX 做 Windows / Ubuntu 版要花多少钱

查询日期：2027-01-01。价格为美元，取自美国区页面，税费和汇率另算。代码结论以 fork 的 `integration/droiedx` `748d7e2dd` 为准，全部是读代码得出，没有打包，也没有实机运行。

## 结论

**不花钱也能做：自己用和公开给别人下载，两个平台都没有必须付的费用。** 花钱只为两件事：让 Windows 用户少看到警告（代码签名：微软给的传统证书区间是 $150–300/年；SSL.com 个人证书加云签名约 $309/年，改用硬件密钥首年约 $508；Certum 开源证书 $58，有效期和本项目能否申请未查清；上架 Microsoft Store 的 MSIX 包则免费），以及在 Mac 上开 Windows 虚拟机测试（可选，第一年约 $265–420）。Ubuntu 一分钱不用花。

真正的成本是开发：现在只有 macOS 的打包目标，没有 Windows 和 Linux 的；在这两个平台上从源码运行行不行，没有试过。

## 费用总表

| 项目 | 只自己用 | 公开下载 | 价格 |
| --- | --- | --- | --- |
| 必须付 | 无 | 无 | $0 |
| Windows 代码签名 | 不需要 | 可选 | $0 起，见下节 |
| Windows 虚拟机和系统授权 | 可选 | 可选 | 见“没有 Windows 电脑怎么测” |
| Ubuntu 打包、分发 | 不用付 | 不用付 | $0 |
| GitHub Actions 打包测试 | 不用付 | 不用付 | 公开仓库的标准机器免费 |

## Windows 代码签名

| 路线 | 价格 | 个人能否办 | 国家限制 | 用户看到什么 |
| --- | --- | --- | --- | --- |
| 不签名 | $0 | — | — | “Windows protected your PC”，要点 “Run anyway”；企业策略可禁止继续。每个新版本信誉从零积累 [1] |
| 自签名证书 | $0 | 能 | — | 对外人和不签名一样 [1][2] |
| Microsoft Store，MSIX 包 | $0，微软代签 | 能，个人注册免费，要证件加自拍 [3] | 注册覆盖近 200 个市场 [3] | 无警告 [1][2] |
| Microsoft Store，MSI/EXE 安装包 | 注册免费，但要自己买受信任的证书 [2] | 能 | 同上 | 从商店装无 SmartScreen 提示 [2] |
| 微软 Azure Artifact Signing | Basic $9.99/月（约 $120/年），Premium $99.99/月，超量 $0.005/次 [4]。需要付费 Azure 订阅，试用订阅不行 [5] | **个人仅限美国、加拿大** [6] | 见左。组织可办地区两个官方页面说法不一：快速入门列了美、加、欧盟、英、澳、新西兰、日、韩、新加坡、瑞士、挪威、以色列 [6]，签名方案页只写美、加、欧盟、英 [2] | 起初仍有警告，显示发布者名，随下载量消失 [1] |
| 传统 OV / 个人（IV）证书 | 微软给的区间 $150–300/年 [2]。SSL.com IV 一年 $129，另需密钥载体：YubiKey 一次性 $379 [7]，或 eSigner 云签名（最低档 $20/月，年付 $180，合计约 $309/年；含每月 20 次签名，超出 $1/次，一次 Windows 构建可能要签多个文件）[8]。Certum 云版标准证书 $249、卡版 $169（需自备读卡器和卡），两者有效期页面没查到 [9] | SSL.com IV 面向个人 [7] | 微软称全球可用 [2]；各家是否拒绝某些国家：没查到 | 同上 |
| EV 证书 | $400+/年 [2] | SSL.com 有面向个人经营者的版本 [30] | 同上 | 已不能直接免警告，不值得 [1] |
| Certum 开源代码签名（云） | $58 [10]。有效期：页面没查到 | 能，证书写个人姓名加 “Open Source Developer” 前缀，要实名验证 [10][11] | 没查到 | 同 OV |
| SignPath Foundation 开源免费签名 | $0 | 按项目申请 | 没查到 | 发布者显示为 SignPath Foundation [12] |

两点判断（推断，不是官方答复）：

- **DROIDEX 大概率过不了 SignPath。** 条件要求只签自己维护的项目、不含任何专有组件；fork 还要求上游发布已签名的构建 [12]。上游没有 Windows 版；sidecar 打包进了 `@anthropic-ai/claude-agent-sdk`，它按 Anthropic 商业条款授权 [13]，不是开源许可。另外还要求项目已发布、有可核实的知名度。
- **Certum 开源证书是否接受这个带专有组件的 fork：没查到。** 下单前应先问 Certum。

如果你不在美国或加拿大，公开分发最现实的顺序是：先不签名并在下载页说明；嫌警告碍事再上 Store（MSIX）或买个人证书。Store 对这类能开终端、跑代理的应用能否过审，没查到。

另外，Windows 11 的 Smart App Control 会拦没有信誉的未签名程序，而且检查所有可执行文件，不只是下载来的 [1]。所以“自己用不签名”通常可行，但开着这个功能的电脑可能直接拦下。

## Ubuntu

| 格式 | 费用 | 条件 |
| --- | --- | --- |
| deb 直接下载 | $0（推断：没有付费环节，官方页面未提任何费用） | Ubuntu 允许安装第三方开发者的 deb，但提示有完全访问权限、不鼓励 [31]。做 apt 仓库要用自己生成的密钥签名 |
| AppImage | $0 | 格式对打包者不设限制，要遵守所含依赖的许可证 [14] |
| Snap Store | 官方页面没写任何费用 | 要注册账号、登记名称 [15] |
| Flathub (Flatpak) | 官方页面没写任何费用 | 难点不在钱：范围很广的开发工具、终端、IDE 一般不收，除非上游自己提交；AI 生成内容必须披露，打包清单不得由 AI 生成，提交 PR 不得由 AI 代做 [16] |

DROIDEX 是开发工具、是 fork、又大量由 AI 编写，Flathub 大概率不收（推断）。Ubuntu 建议只做 deb 和 AppImage。

## GitHub Actions

公开仓库用标准 GitHub 托管机器**免费且不限量**，包括 Windows x64、Windows arm64、Linux x64、Linux arm64 [17]。“更大规格”的机器公开仓库也收费 [18]。仓库现有 CI 全部跑在 `ubuntu-latest`，没有 Windows 任务；`.github` 里没有启动 Electron 应用的步骤（没有 xvfb 或 smoke 测试），Linux 上跑的是单元测试和浏览器测试。

## 没有 Windows 电脑怎么测

| 办法 | 费用 | 说明 |
| --- | --- | --- |
| GitHub Actions 的 Windows 机器 | $0 | 能打包、跑自动测试；不能当远程桌面手动试用 |
| Parallels Desktop + Windows 11 Pro（Apple 芯片 Mac） | Parallels 标准版订阅原价 $99.99/年，页面现价 $64.99；买断 $219.99 [19]。Windows 11 Pro $199.99 [20] | 微软认可的本机虚拟化方案，Home 版（$139 [21]）不在认可范围；每个虚拟机要单独授权 [22]。该页只写到 M3 和 Parallels 20 |
| Windows 365 云电脑 | 按人按月，价格没查 | 微软认可的另一条路，面向组织 [22] |
| Windows 11 Enterprise 90 天评估版 | $0 | 有 x64 和 Arm64 ISO；到期后每小时关机 [23]。用在 UTM（免费开源 [24]）里是否符合授权：没查到 |
| 借或用一台真 Windows 电脑 | $0 起 | 预装系统自带授权（推断） |

Mac 虚拟机里是 Arm 版 Windows，多数用户是 x64 电脑，发布前最好在真 x64 机器上试一次。Ubuntu 可用 UTM 虚拟机加 Ubuntu 官方镜像，都免费 [24][25]。

## DROIDEX 现在支持到哪一步

上游 `droidex-anas/DROIDEX` 目前可见的 Release 里**没有任何 Windows 或 Linux 安装包**。上游 PR #781 “Port desktop releases to Windows and Linux”（93 个文件，+1892/−581）于 2026-12-26 未合并就关闭，理由是主线变化太大需要重做，分支保留作参考 [26]。它是现成的改动清单。

工作量为粗估：小 = 一个小 PR；中 = 一两个 PR 加实机调试；大 = 多个 PR。

| 方面 | 现状 | 还缺什么 | 工作量 |
| --- | --- | --- | --- |
| 打包配置 | `electron-builder.config.cjs` 只有 `mac`；Sparkle framework 和 `agent-desktop-darwin-*` 写在顶层 | 加 `win`/`linux` 目标和图标，把 mac 专属项挪进 mac 段；`tools/stage-canvas-runtime.mjs` 写死 `darwin`，Canvas 在打包版里要改 | 中 |
| 构建脚本 | `sidecar/package.json` 用 `rm -rf`、`cp -R`、`mkdir -p`；`dist:mac` 在命令前写环境变量 | Windows 上很可能第一步就失败（推断），要换成跨平台脚本，PR #781 做过这一项 | 小 |
| 原生模块 | `node-pty` 自带 mac 和 Windows 预编译包，Linux 要现场编译；`@napi-rs/canvas` 两平台有包；Sparkle 插件仅 mac | 在各自系统上打包（CI 即可），验证能加载 | 小 |
| 终端 | 已有 Windows 分支（cmd/pwsh、ConPTY），Linux 默认 bash | 实机测试；Windows 上关闭终端总按“还有子进程”处理 | 小 |
| 进程管理 | Linux 走 `ps`；Windows 上进程列表、监听端口直接返回空，清理工作树不查占用 | Windows 实现进程清单和端口，否则代理残留进程看不到、清不掉 | 中 |
| 路径和启动 CLI | 部分已处理 `.cmd`、`PATHEXT`；`src`、`electron`、`sidecar` 里约 80 处按 `/` 切路径 | Windows 反斜杠、各代理 CLI 的启动逐个实测 | 中到大 |
| 密钥保存 | Electron `safeStorage`。Linux 没有密钥环时，DROIDEX 的多数密钥功能会拒绝保存；`apiKeyStore.cjs` 没做这项检查 | Linux 补检查和提示。**Windows 有安全缺口**：DPAPI 只防其他账户，不防同一账户下的其他程序 [27]，带终端的代理理论上能解出密钥，现有设计依赖的 macOS 钥匙串隔离在这里不成立（推断） | 小（Linux）；Windows 需单独设计 |
| 自动更新 | `appUpdater.cjs` 只在 macOS 启用；发布地址指向上游 | 接 `electron-updater` 的 NSIS / AppImage / deb [28]，改成 fork 的地址，写发布流程 | 中 |
| 语音 | 现有语音对话是 Codex 实时语音（WebRTC），代码不分平台（推断可用，未测）。**这个版本里没有 SenseVoice 本机语音输入** | 两平台实测麦克风权限。SenseVoice 若用 `sherpa-onnx-node`，它有 Windows 和 Linux 包 [29] | 测试：小 |
| 仅 macOS 的功能 | 操作电脑、iOS 模拟器、导入浏览器登录、DroidProxy 安装、系统权限页 | 先在两平台隐藏。`agent-desktop` 包里有 Windows/Linux 二进制，但 DROIDEX 的窗口列表用的是 macOS 接口 | 隐藏：小；移植操作电脑：大 |
| 界面 | 快捷键普遍同时认 Ctrl | 提示文字里的 ⌘ 和标题栏、菜单实测 | 小 |

## 建议先后

1. **先做 Ubuntu 自用版**（AppImage 或 deb，手动更新）：缺口最小，一分钱不花。改打包配置和 Canvas 资源，在 CI 打包，再在虚拟机里试。
2. 再做 Windows 自用版（不签名）：进程管理、路径、CLI 启动是主要工作。
3. 两个都稳定后再做自动更新和发布流程。
4. 公开分发 Windows 版前，先解决密钥隔离问题，再决定要不要买签名。

## 没有查清的

- 你在哪个国家：决定能否用 Artifact Signing。
- Certum 开源证书的有效期、国家限制、是否接受本项目。
- SSL.com、Certum 对个人申请的国家限制。
- Microsoft Store 能否通过 DROIDEX 这类应用的审核。
- 评估版 Windows 在 UTM 里使用是否合规。
- 两个平台上的实际运行情况：没有打包，也没有运行。

## 来源（均为 2027-01-01 查询）

1. <https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation>
2. <https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options>
3. <https://learn.microsoft.com/en-us/windows/apps/publish/whats-new-individual-developer>
4. 微软零售价格接口 <https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Trusted%20Signing%27>（定价页 <https://azure.microsoft.com/en-us/pricing/details/artifact-signing/> 的静态内容不显示金额）
5. <https://learn.microsoft.com/en-us/azure/artifact-signing/faq>
6. <https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart>
7. <https://www.ssl.com/products/software-integrity/code-signing/iv/>
8. <https://www.ssl.com/guide/esigner-pricing-for-code-signing/>
9. <https://certum.store/standard-code-signing-in-the-cloud.html>、<https://certum.store/standard-code-signing-code.html>
10. <https://certum.store/open-source-code-signing-on-simplysign.html>
11. <https://support.certum.eu/en/code-signing-required-documents/>
12. <https://signpath.org/terms.html>
13. <https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/README.md>
14. <https://docs.appimage.org/packaging-guide/distribution.html>
15. <https://documentation.ubuntu.com/snapcraft/latest/how-to/publishing/register-a-snap/>
16. <https://docs.flathub.org/docs/for-app-authors/requirements>
17. <https://docs.github.com/en/actions/reference/runners/github-hosted-runners>
18. <https://docs.github.com/en/billing/concepts/product-billing/github-actions>
19. <https://www.parallels.com/products/desktop/buy/>
20. <https://www.microsoft.com/en-us/d/windows-11-pro/dg7gmgf0d8h4>
21. <https://www.microsoft.com/en-us/d/windows-11-home/dg7gmgf0krt0>
22. <https://support.microsoft.com/en-us/windows/options-for-using-windows-11-with-mac-computers-with-apple-m1-m2-and-m3-chips-cd15fd62-9b34-4b78-b0bc-121baa3c568c>
23. <https://www.microsoft.com/en-us/evalcenter/evaluate-windows-11-enterprise>
24. <https://mac.getutm.app/>
25. <https://ubuntu.com/download/desktop>
26. <https://github.com/droidex-anas/DROIDEX/pull/781>
27. <https://www.electronjs.org/docs/latest/api/safe-storage>
28. <https://www.electron.build/docs/features/auto-update>（文档描述的版本可能比仓库用的 26.x 新）
29. npm 包信息 `sherpa-onnx-node` 的 `optionalDependencies`
30. <https://www.ssl.com/certificates/code-signing/>
31. <https://ubuntu.com/desktop/docs/en/latest/explanation/snap-and-deb-packages/>

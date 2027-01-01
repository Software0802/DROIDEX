# DROIDEX Ubuntu 版实装方案

日期 2027-01-01。代码以 fork 的 `integration/droiedx` 2e0e9b045 为准，行号都指这个提交。本步只读：没有打包、没有运行、没有推送、没有触发 GitHub。

## 一、结论

- **能做，不用花钱。** 读代码看，主程序、终端、agent 连接和 Remote 的大部分本来就支持 Linux，这次没有实际运行过。缺的是打包配置、几处写死的 Mac 路径，以及界面上只对 Mac 成立的功能和说法。
- **安装包用 deb**，支持 Ubuntu 24.04 和 26.04 两个长期支持版，首版只做 x64。
- **分三块做**，三块都合入后就是第一个能装能用的版本：
  1. Ubuntu 安装包：能装、能开、能自动走查
  2. 在 Ubuntu 上顺手：窗口、菜单、按键和文字
  3. 在 Ubuntu 上装好并安全使用各家 agent
- **测试全在 GitHub 的免费 Linux 机器上跑**：装上真正的 deb，在虚拟显示里打开，用 Playwright 操作，留下截图和日志。机器测不出的 12 项列成清单（第七节），等那台 Ubuntu 电脑能开机时照着点。
- **首版没有**：电脑操控、iOS 模拟器、导入浏览器登录、DroidProxy、自动更新、跨电脑搬家。界面上不显示或写明不支持，不留点了没反应的按钮。

需要你定的有两题，见第二节。不回答就按推荐做，第 1 块现在就能开工。

## 二、需要你定的两件事

### 1. 在 Ubuntu 上关掉窗口后，DROIDEX 还要不要继续跑？

现在的代码在非 Mac 系统上关窗就退出（`electron/appQuit.cjs:45-47`），有任务在跑时会先问一句。整个仓库没有托盘图标的代码。

| 选项 | 你得到什么 | 代价 |
| --- | --- | --- |
| **A. 关窗即退出（推荐）** | 关了就是真停，不会有看不见的 agent 在后台花额度 | 手机 Remote、Bot 和无人看管的 Project 一起停；想让它们继续，只能最小化窗口，不能关 |
| B. 关窗后留在顶栏图标继续跑 | 关了窗，手机仍能连，Bot 照常干活 | 要多做一块（第 4 块）；真要退出得点顶栏图标选退出，忘了就一直在跑 |

推荐 A，因为首版先求稳定好懂。以后改选 B 只需加第 4 块，前面的不用返工。

### 2. “不公开发布”指的是哪一种？

测试用的安装包只能放在 GitHub 的运行附件里，而 fork 仓库是公开的。GitHub 官方说明写着：[登录 GitHub 且能读这个仓库的人都能下载附件](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)。

| 读法 | 例子 | 你得到什么 | 代价 |
| --- | --- | --- | --- |
| **A. 不发正式版就行（推荐）** | 没有 Release 页面、没有下载链接，附件 7 天后自动删除 | 下载后直接安装 | 这 7 天里，别人翻到那次运行也能下载 |
| B. 别人不能拿到能用的包 | 附件先加密再上传，密码只存在仓库的保密设置和你手里 | 别人下载了也打不开 | 你要先设一个密码；每次安装前多一步解密；密码丢了要换新的重新打包 |

推荐 A：包里没有密钥和你的数据，源代码本来就公开，任何人都能自己打出同样的包。包名和说明会写明这是 fork 的测试版。

## 三、已经定下的事

这些由代码、资料或你说过的话决定，不用再选。

| 事项 | 决定 | 理由 |
| --- | --- | --- |
| 安装包格式 | deb | Ubuntu 23.10 起[限制普通程序建隔离区](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)，浏览器内核的安全沙箱因此起不来。deb 安装时有权限放一份系统许可，electron-builder 26.15.3 [自带这一步](https://github.com/electron-userland/electron-builder/blob/electron-builder%4026.15.3/packages/app-builder-lib/templates/linux/after-install.tpl)，沙箱照常开着 |
| 不做 AppImage | 首版排除 | 它没有安装步骤，放不了这份许可，只能关沙箱或让你手动改系统；它常用的 `libfuse2` 在 24.04 和 26.04 默认都没装（已查两版官方软件清单）。它的好处是“一个文件通吃各种 Linux”，本目标只有 Ubuntu |
| 支持版本 | 24.04 LTS、26.04 LTS | 标准支持分别到 2029 年 5 月和 2031 年 5 月（[官方周期表](https://ubuntu.com/about/release-cycle)） |
| 不支持 22.04 | 排除 | 标准支持 2027 年 5 月结束，GitHub 的 22.04 机器 [2027 年 4 月 17 日停用](https://github.com/actions/runner-images/issues/14254)，以后没有免费机器可测 |
| 架构 | 首版 x64 | arm64 以后加要多少工作见第八节 |
| 打包机器 | 固定写 `ubuntu-24.04`，不写 `ubuntu-latest` | `ubuntu-latest` [按官方计划 2026 年 11 月已换成 26.04](https://github.com/actions/runner-images/issues/14748)。终端组件 `node-pty` 没有现成的 Linux 版，要在打包时编译；在新系统上编译的可能在旧系统上打不开 |
| 名字和数据 | 显示名 `DROIDEX Dev`，命令和包名 `droidex-dev`，装在 `/opt/droidex-dev`，数据在 `~/.config/DROIDEX Dev`，聊天记录在 `~/.factory/droidex`；包说明写明是 DROIDEX 的个人 fork 测试版并附上游链接 | 与你 Mac 上的测试版同名。上游 `TRADEMARKS.md` 要求 fork 不能直接叫 DROIDEX；以后若要公开发布，还得先换成自己的名字和图标。安装目录不能带空格，否则沙箱程序的路径会被拆断（Infin 的配置注释写明了这一点） |
| 错误上报和使用统计 | 关 | 现有配置在没有上游密钥时两项都是空的（`electron-builder.config.cjs:18-30`），Linux 包不提供密钥 |
| 首版更新办法 | 下载新 deb 再装一次，数据保留 | 自动更新需要公开的下载源，与“不公开发布”冲突 |
| 窗口外框 | 用系统自带标题栏，菜单条平时隐藏，按 Alt 出现 | 改动最小，快捷键仍有效；上游关掉的移植 PR #781 也这样做 |

## 四、逐项核查

状态含义：**能用**，读代码判断无需改，第 1 块的走查会实测；**要改**，后面写了在哪一块改；**不支持**，首版不做；**待实机**，代码能用，但真实桌面上的表现 GitHub 机器测不准。

### 窗口、菜单和按键

| 项目 | 状态 | 依据和要做的事 |
| --- | --- | --- |
| 窗口 | 能用 | 非 Mac 用 `icon.png` 和系统标题栏（`electron/mainWindow.cjs:90-97`），侧栏顶部留白也按平台分开（`src/lib/windowChrome.ts:6-10`） |
| 半透明侧栏 | 要改 · 块 2 | 主进程只给 Mac 开透明（`electron/windowAppearance.cjs:116-132`），界面却照样画半透明色（`src/lib/theme.ts:615-618`）。Ubuntu 上改走 Remote 已有的不透明画法，并隐藏这项设置（`src/lib/settingsSearch.ts:153`） |
| 菜单 | 要改 · 块 2 | 菜单内容按平台分好了（`electron/applicationMenu.cjs:5-97`），但会在窗口里多占一整条，改成平时隐藏 |
| 关窗 | 等问题 1 | 现在关窗即退出（`electron/appQuit.cjs:42-48`）。选 A 不用改 |
| 托盘 | 首版不支持 | 仓库里没有托盘代码。问题 1 选 B 才做 |
| 快捷键本身 | 能用 | Mac 的 ⌘ 在其他系统已自动换成 Ctrl，也会写成 `Ctrl+Shift+B`（`src/lib/shortcuts.ts:11,142-146,189-197`） |
| 新建设计的快捷键 | 要改 · 块 2 | 默认是 Ctrl+Alt+T（`src/lib/shortcuts.ts:53`），这是 Ubuntu 打开系统终端的全局键，按了不会到 DROIDEX。Ubuntu 上改成 Ctrl+Alt+N，应用里没有占用 |
| 写死的 ⌘ 符号 | 要改 · 块 2 | 十多处提示直接写了 ⌘⌥，例如 `src/components/utility/utilityToolOptions.ts:30,36,42,49`、`src/components/browser/BrowserToolbar.tsx:82,88,94`、`src/components/composer/SelectionMenu.tsx:53-56`。改用现成的 `formatChord` |

### 终端、文件和打开方式

| 项目 | 状态 | 依据和要做的事 |
| --- | --- | --- |
| 终端 | 能用 | 取用户自己的 shell，缺省 bash（`electron/terminal.cjs:57-59`）；查子进程用 `pgrep`，Ubuntu 自带（`electron/terminal.cjs:76`） |
| 终端里复制粘贴 | 要改 · 块 2 | 只处理了 Ctrl+`（`src/lib/terminalInstances.ts:241-246`）。Linux 终端里 Ctrl+C 是中断，复制粘贴按惯例加 Ctrl+Shift+C 和 Ctrl+Shift+V |
| 应用数据目录 | 能用 | 主进程问系统要目录，Linux 上在 `~/.config` 下（`electron/main.cjs:346`），并传给 sidecar（`electron/sidecar.cjs:206`） |
| 实例标识目录 | **要改 · 块 1，首版必修** | `electron/instanceIdentity.cjs:17-24` 写死 Mac 路径。Ubuntu 上主进程会去 `~/Library/Application Support` 建标识，sidecar 却读 `~/.config` 下的，两边对不上，刚建好的临时 worktree 会被当成别人的：在里面开聊天被拒绝，用完也不清理（`electron/gitWorktrees.cjs:33,89,432`、`sidecar/src/SessionLifecycle.ts:1004`）。修法是让主进程把已经算好的目录直接交给它，不再另算一遍 |
| 用编辑器打开 | 能用 | VS Code 和 Cursor 走 `code`、`cursor` 命令（`electron/projectLauncher.cjs:59-65`），没装就不列出（`electron/editorApps.cjs:50-65`） |
| 打开系统终端 | 要改 · 块 2 | 现在给 `x-terminal-emulator` 传 `--working-directory`（`electron/projectLauncher.cjs:70`）。24.04 默认是 GNOME Terminal，26.04 换成了 Ptyxis，参数不保证通用。改成在项目目录里启动，与 Windows 那行写法相同 |
| 打开文件夹 | 能用，文字要改 · 块 2 | 走系统默认文件管理器，但按钮写着 Finder（`src/lib/editorOpen.ts:6`、`src/components/files/FilesWorkspace.tsx:441`） |
| 端口和占用检查 | 能用 | 依赖 `lsof` 和 `ps`（`sidecar/src/processes/listeningPorts.ts:34`、`sidecar/src/projects/worktreeReclaim.ts:181`、`sidecar/src/processes/processTree.ts:123`），两版 Ubuntu 桌面都自带，安装包里仍声明依赖 |

### 密钥、agent 和沙箱

| 项目 | 状态 | 依据和要做的事 |
| --- | --- | --- |
| 密钥保存 | 能用 | 存进系统密钥环。没有密钥环时 Electron 会退回等同明文的方式，密码库、浏览器登录和 Remote 都已拒绝（`electron/secretsFile.cjs:12-20`、`electron/remoteAccess.cjs:16-25`） |
| Factory API key | **要改 · 块 3** | `electron/apiKeyStore.cjs:15-21` 漏了这项检查，没有密钥环时会等同明文落盘。复用现成的 `keychainProblem` |
| 密钥环的强度 | 事实，写进说明 | Mac 钥匙串按应用把关；Ubuntu 密钥环解锁后，同一账号下的其他程序也可能读到 |
| 查找已装的 agent | 能用 | 从登录 shell 取 PATH，明确支持 Linux（`electron/loginPath.cjs:18-38`）；Codex 认识 Linux 版程序（`sidecar/src/providers/codex/codexExecutable.ts:51-58`） |
| 首次安装 Codex | **要改 · 块 3** | 只提供 Homebrew 和 npm 两种装法（`packages/protocol/src/harnesses.ts:351-354`），Linux 上又不提供 Homebrew（`sidecar/src/Environment.ts:172`）。新装的 Ubuntu 没有 npm，Codex 就装不了。[官方已有一行安装脚本](https://github.com/openai/codex#installing-and-running-codex-cli)，只在 Linux 上加这一项，Mac 的选项不动 |
| 安装其他 agent | 要改 · 块 3 | 多数有安装脚本，但都要 `curl`（`sidecar/src/CliInstaller.ts:37`），新装的 Ubuntu 没有 `curl` 也没有 `git`。由安装包声明依赖自动补上 |
| 浏览器内核沙箱 | 能用 | 由 deb 的系统许可保证，第 1 块检查启动参数里没有 `--no-sandbox` |
| Codex 自己的沙箱 | 要验 · 块 3 | Linux 上用 `bubblewrap`（[官方说明](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md)）。Ubuntu 24.04 直接在终端里跑可能要手动放行。从 DROIDEX 里启动时有望沿用 DROIDEX 的系统许可（Infin 的记录如此），但没人在 DROIDEX 上验过 |
| Claude Code 的沙箱 | 不用管 | 官方默认关闭，DROIDEX 也不打开它 |
| 电脑操控 | 不支持 | 只有 Mac 程序（`electron/appPaths.cjs:30-31`）。隐藏设置页（`src/components/SettingsPanel.tsx:104,319`） |
| DroidProxy | 不支持 | 非 Mac 直接拒绝（`sidecar/src/droidproxy/droidProxyController.ts:111`）。隐藏设置页 |
| iOS 模拟器 | 不支持 | 只限 Apple 芯片 Mac（`electron/simulatorDevices.cjs:118`）。打开 iOS 项目时入口仍会出现（`src/components/utility/utilityToolOptions.ts:105-110`），要隐藏 |
| 导入浏览器登录 | 不支持 | 非 Mac 返回空（`electron/browserSignInImport.cjs:49`）。隐藏入口，仍可在内置浏览器里直接登录 |

### 系统集成和其他

| 项目 | 状态 | 依据和要做的事 |
| --- | --- | --- |
| 通知 | 待实机 | 用 Electron 标准通知（`electron/notifications.cjs:80-88`），GitHub 机器能验到“发出去了”。样式和点击后窗口是否跳到前面要看真实桌面。提示文字写着 macOS（`src/components/NotificationsSettings.tsx:31,37,39,46`），块 2 改 |
| 防睡眠 | 待实机 | 用跨平台接口（`electron/keepAwake.cjs:6`），虚拟机没有真休眠 |
| 截图 | 能用 | 内置浏览器、Canvas 和诊断截图都截应用自己的页面（`electron/browserScreenshot.cjs:122`、`electron/canvasPreviewHosts.cjs:372`、`electron/diagnosticsIpc.cjs:27`）。截整个桌面属于电脑操控，不支持 |
| 现有语音对话 | 待实机 | 用标准麦克风接口（`src/features/voice/useMicStream.ts:33`），权限处理不分平台（`electron/webContentsPolicy.cjs:81-119`） |
| 手机 Remote | 能用，文字要改 · 块 2 | 主体不分平台，但要有密钥环（`electron/remoteAccess.cjs:16-25`）。手机上显示的电脑叫法必须按电脑的系统判断，不能按手机判断；电脑已经上报系统名（`sidecar/src/Environment.ts:144`） |
| 搬家导入 | 不支持 | 只在同一台 Mac 内从旧版导入，路径和复制命令都是 Mac 的（`electron/profileImport.cjs:105-111,175,436`）。Ubuntu 上找不到来源就不会提示，无需改。Mac 和 Ubuntu 之间互搬是另一个功能 |
| 自动更新 | 不支持 | 更新器只对 Mac 开（`electron/appUpdater.cjs:12`），菜单里也没有“检查更新”。无需改 |
| Canvas 设计 | 要改 · 块 1 | 运行时准备脚本写死 `darwin`（`tools/stage-canvas-runtime.mjs:38,297,309`、`tools/verifyCanvasRuntime.mjs:144,148,175`），改成按目标平台取 |
| “this Mac”等文字 | 要改 · 块 2 | 界面里约 34 个文件、58 处提到 Mac、Finder、Keychain、Dock 或 macOS，扣掉 Mac 专属页面后逐处换 |
| 中文输入法 | 待实机 | 两版 Ubuntu 默认都用 Wayland 桌面。Electron 45.8.2 所带的 Chromium 156 [源码里新输入法接口默认是开的](https://github.com/chromium/chromium/blob/156.0.8078.159/ui/base/ui_base_features.cc#L122)，推断不用加启动参数，以真机为准 |

### 正在做、还没合入的工作

| 工作 | 对 Ubuntu 的影响 | 方案里怎么留 |
| --- | --- | --- |
| 语音输入（X-ASR） | `sherpa-onnx-node` 2.0.4 有 Linux x64 和 arm64 版，要求的系统库很旧，两版 Ubuntu 都满足。它的 `.so` 文件必须放在 asar 包外面 | Linux 配置继承基础配置的“放到包外”清单。验收单列为第 5 块，不挡首版 |
| Bot 权限 | Codex 权限配置只在 Mac 上验过，Linux 由 `bubblewrap` 执行，结果可能不同 | 哪边后合入，哪边在 Ubuntu 上重跑“该拒的拒、该放的放” |
| Project 走查 | 可能带来可复用的假 agent 和驱动办法 | 第 1 块不等它；先合入就复用，不留两套 |
| 图片附件修复 | 用到 `@napi-rs/canvas`，有 Linux 版且已在“放到包外”清单（`electron-builder.config.cjs:125`） | 走查加一步“贴图并发送” |

## 五、平台差异放在哪里

只放三处，其他代码去问它们，不自己判断系统。以后做 Windows 时也改这三处，现在不写 Windows 的代码。

1. **打包**：新建 `electron-builder.linux.config.cjs`，引入现有配置，只替换 Linux 不同的部分。现有 `electron-builder.config.cjs` 一行不动，所以 Mac 打包结果不变。
2. **应用身份和数据目录**：只由 `electron/main.cjs` 决定。应用名从打包时写入的信息里取，没写就仍是 `DROIDEX`，所以 Mac 不变；数据目录由主进程算一次，交给实例标识和 sidecar 用。不新建按系统猜路径的函数，否则用户改过 `XDG_CONFIG_HOME` 时两边又会对不上。
3. **界面**：新建 `src/lib/hostComputer.ts`，回答“这台电脑怎么称呼、文件管理器和密钥库叫什么、有哪些系统专属功能”。Mac 上返回现在的原文。电脑自己的窗口直接看本机系统；手机页面看电脑上报的系统名（`sidecar/src/SessionManager.ts:2610`），报告到达前沿用现在的说法。

## 六、怎样打包和走查

### 一个要说清的事实

正式安装包**不能**直接用 Playwright 驱动：它见到调试端口就退出（`electron/main.cjs:31-38`），这是为了不让别的程序替你点“同意”。这道保护不能为测试拆掉。

所以同一次构建打两个 deb：

| | 交付包 | 走查包 |
| --- | --- | --- |
| 用途 | 给你装的 | 只在 GitHub 机器之间传递，名字写明“仅测试”，1 天后自动删除 |
| 差别 | 无 | 多一个入口文件，在保护检查之后开本机调试端口；系统弹窗的回答从文件读 |
| 怎么测 | 真装、真开、用虚拟键盘按几下、截整屏 | 真装、真开、Playwright 完整走查 |

打完后把两个包拆开比对，除了入口文件和指向它的 `package.json`，其余必须完全相同，不同就判失败。Mac 测试包已经用这套办法（`release/droidex-dev-preview-6` 分支的 `tools/preview/`）；入口文件照它的写法新写一份 Linux 的，不依赖那个分支。

### 流程

新建 `.github/workflows/linux-package.yml`。机器都是[公开仓库免费](https://docs.github.com/en/billing/concepts/product-billing/github-actions)的标准机器。

1. **打包**（`ubuntu-24.04`）：安装依赖、构建、准备 Linux 版 Canvas 运行时、打出两个 deb。
2. **交付包检查**（`ubuntu-24.04` 和 `ubuntu-26.04` 各一遍）：
   - 先在**空白的** `ubuntu:24.04` 和 `ubuntu:26.04` 容器里用 `apt install ./droidex-dev_*.deb` 安装，再查程序和原生组件有没有缺库。GitHub 机器本身预装了 `curl`、`git`、`npm` 和一大批图形库，在它上面装成功证明不了依赖写全了。容器里不启动应用。
   - 再装到机器本身，做下面的启动检查。
   - 确认系统的隔离区限制是开着的，再以普通用户启动；启动参数没有 `--no-sandbox`。
   - 虚拟显示（Xvfb）里出现主窗口，后台服务进程在跑；用虚拟键盘打开设置，截整屏。
   - 带调试端口启动必须退出；正常退出后没有残留进程。
   - 在无界面的 Wayland 显示里再开一次，因为真实桌面用的是 Wayland，而 Xvfb 是旧的 X11。
   - 用更高版本号的包覆盖安装，数据还在；卸载后程序和系统许可都清掉，数据保留。
3. **走查包检查**（同两台机器）：用假的 Codex 程序跑 Playwright，不登录、不花额度。会话要设 `XDG_CURRENT_DESKTOP=ubuntu:GNOME`，并启动和预先解锁真的 `gnome-keyring`。不设这个变量，Chromium 认不出桌面，密钥环在跑也会退回明文方式；“没有密钥环”的用例正好用不设的那一遍。
4. **留证据**：每步截图、Playwright 报告、应用日志、安装日志作为附件；失败也上传。

**什么时候跑**：往 `integration/**` 提 PR 且改到打包相关文件时，跑第 1、2 步。每一块合入前，第 3 步只跑它自己改到的那几步；完整走查在三块都合入后手动跑一次。[工作流在 PR 上跑过一次后，就能从命令行对任意分支手动启动](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)，不需要合入 `main`。

### 首版完整走查的步骤

1. 首次打开，走完欢迎页，假 Codex 显示可用。
2. 新建聊天，输入中文，发送，看到回复，停止一次。
3. 贴图、附文件并发送。
4. 开终端，运行命令，复制、粘贴、Ctrl+C 中断。
5. 看改动，打开文件，预览 Markdown。
6. 内置浏览器打开本机页面并截图。
7. Canvas 编译并显示一个设计。
8. 存一个密钥，退出重开后仍在；换成没有密钥环的会话时明确拒绝保存，磁盘上找不到原文。
9. 新建 worktree 聊天，退出重开，清理成功，且没有出现 `~/Library`。
10. 开 Remote，连机器上临时启动的中继（仓库自带 `relay/`），用手机尺寸的页面连上，电脑叫法正确。
11. 浅色和深色各截一遍主要页面；设置里没有 Mac 专属项，界面没有 ⌘ 和“this Mac”。
12. 有任务在跑时关窗，出现确认；确认后进程全部退出。

## 七、等 Ubuntu 电脑能开机时照着点

GitHub 机器没有真实桌面、声卡、显卡和休眠，这 12 项只能在真机上看。前两项不过就停下，把截图发回来。

| # | 做什么 | 应该看到 |
| --- | --- | --- |
| 1 | 终端输入 `lsb_release -d; uname -m` | 24.04 或 26.04，以及 `x86_64`。不是就先别装 |
| 2 | 双击 deb 安装，双击不行就用 `sudo apt install ./文件名.deb`；再从应用列表打开 | 能装上；图标清楚，Dock 里只有一个 DROIDEX Dev 图标 |
| 3 | 拖动、缩放、最大化窗口，改系统显示比例 | 文字清楚，没有错位、闪烁或黑块（显卡） |
| 4 | 用中文输入法在聊天框和终端打字 | 候选框贴着光标，不丢字、不重复。候选框不出来，就从终端用 `droidex-dev --enable-wayland-ime` 再开一次，并把两次的结果发回来 |
| 5 | 切到别的窗口，等 agent 回复 | 弹出通知；点它，DROIDEX 到前面并打开那个聊天 |
| 6 | 存一个密钥，注销再登录 | 密钥还在，最多要求解锁一次密钥环 |
| 7 | 设成自动登录后重启，再打开 DROIDEX | 要求解锁密钥环，或明确说明存不了；不能悄悄丢失 |
| 8 | 开语音对话说一句话 | 能选麦克风，声音清楚 |
| 9 | 打开“保持唤醒”，放到超过系统休眠时间 | 屏幕可以黑，电脑不睡；关掉后恢复正常休眠 |
| 10 | 合盖休眠再打开 | 窗口正常，agent 和 Remote 能重新连上 |
| 11 | 点“打开系统终端”“打开文件夹”“用 VS Code 打开” | 都打开到当前项目 |
| 12 | 用截图工具截一块，直接贴进聊天 | 图片出现并能发送 |

问题 1 若选 B，再加一项：关窗后顶栏有图标，手机仍能连，点图标能打开和退出。

## 八、可选补充

### 以后加 arm64

工作量小，不用改界面和功能代码：打包配置加一个架构，Canvas 运行时多取一份，流程加 `ubuntu-24.04-arm` 和 `ubuntu-26.04-arm` 两台机器（对公开仓库同样免费），再跑一次完整走查。用到的组件都有 Linux arm64 版，只有 `node-pty` 要在 arm64 机器上现编译，所以不能从 x64 机器代打。真正的变数是各家 agent 有没有 arm64 版，要逐个装一遍。

### 用 Mac 开免费虚拟机

可以，但对首版没有帮助，现在不建议。

- [UTM](https://mac.getutm.app/) 免费。Apple 芯片能流畅运行的是 **arm64** 版 Ubuntu，装不了首版的 x64 包。用它模拟 x64 整机可行但很慢，不适合看界面。
- 占用：Ubuntu 26.04 arm64 桌面镜像 [3.9 GB](https://cdimage.ubuntu.com/releases/26.04/release/)，官方要求[至少 25 GB 硬盘和 6 GB 内存](https://documentation.ubuntu.com/release-notes/26.04/)，合计先备约 30 GB。这台 Mac 现在只剩约 5.6 GB。
- 有了 arm64 包并腾出空间后，它能补看中文输入法、通知、密钥环和真实 GNOME 桌面；显卡、合盖休眠仍要真机。

## 九、分成几块做

**分开做，不合成一次改动。** 理由：第 1 块只碰打包和路径，合入后马上有能装的包；第 2 块改界面、第 3 块改密钥和安装，风险不同，可以在第 1 块之后并行，各自单独看清楚。

| 块 | 需要先合入 | 算进首个可用版 |
| --- | --- | --- |
| 1. Ubuntu 安装包：能装、能开、能自动走查 | 无 | 是 |
| 2. 在 Ubuntu 上顺手：窗口、菜单、按键和文字 | 第 1 块 | 是 |
| 3. 在 Ubuntu 上装好并安全使用各家 agent | 第 1 块 | 是 |
| 4. 关窗后留在顶栏继续跑 | 第 1 块，且问题 1 选 B | 选 B 才算 |
| 5. Ubuntu 上能用语音输入 | 第 1 块和“语音输入”合入 | 否 |

### 第 1 块：Ubuntu 安装包：能装、能开、能自动走查

**做完的样子**：GitHub 上能下载一个 deb，在空白的 24.04 和 26.04 上能装齐依赖，装好就能打开并收发消息，数据放在正确位置，留有截图和日志。

**文件**
- 新建 `electron-builder.linux.config.cjs`：deb、名字、图标、分类、项目主页和维护者（electron-builder 打 deb 时两样都必填，邮箱用 GitHub 的匿名邮箱）、依赖声明；去掉 Sparkle、电脑操控和模拟器附件。依赖在 electron-builder 默认清单上加 `libgbm1`、`libasound2t64 | libasound2`、`curl`、`git`、`lsof`、`procps`，推荐 `gnome-keyring | kwallet6 | libkf5wallet-bin`、`bubblewrap`。
- `package.json`：加 `dist:linux`。
- `tools/stage-canvas-runtime.mjs`、`tools/verifyCanvasRuntime.mjs`：平台从写死改为参数，缺省仍是 `darwin`。
- `electron/main.cjs:124,346`：应用名取自打包信息，算好的数据目录交给实例标识。`electron/instanceIdentity.cjs:17-24`：用交来的目录。
- 新建 `.github/workflows/linux-package.yml`、`tools/linux/` 下的安装检查、走查入口、Playwright 脚本和假 Codex。基线里没有假 Codex，要在这一块新写；同项目另一条任务分支上已有一个 39 行的可用版本（`tasks/T111/scripts/fake-codex.mjs`），照它写即可。“Project 走查”若先合入了同类工具，就用它的。

**验收**
- 第六节“流程”的第 1、2 步在两个版本上全过。
- 走查包完成“打开、发一条消息、开终端、退出”的最短流程。
- 一条自动测试：主进程和 sidecar 读到同一个实例标识，包括设了 `XDG_CONFIG_HOME` 的情况。它防的是误删或误认别人的 worktree。
- Mac：`electron-builder.config.cjs` 无改动；Mac 上的应用名、数据目录和实例标识与改前相同。

**首屏体积**：不增加，没有改 `src/`。

### 第 2 块：在 Ubuntu 上顺手：窗口、菜单、按键和文字

**做完的样子**：在 Ubuntu 上看不到 ⌘、“this Mac”、Finder 和用不了的入口；终端能复制粘贴；没有快捷键被系统抢走。

**文件**
- 新建 `src/lib/hostComputer.ts`；改第四节标“块 2”的各处。
- `electron/mainWindow.cjs`：Linux 上隐藏菜单条。
- `electron/projectLauncher.cjs:70`：打开系统终端的方式。
- `src/lib/terminalInstances.ts`：Linux 的复制粘贴键。
- `src/lib/shortcuts.ts:53`：只改 Linux 的默认键，用户自己设过的不动。
- `docs/design-system/`：补一条“提到这台电脑时用哪个叫法”。

**验收**
- 走查包在两个版本上完成第六节走查第 4、10、11 步，浅色深色都截图。
- Mac 开发版同样页面的截图和文字与改前一致。
- 手机页面连 Ubuntu 电脑时显示“this computer”，连 Mac 时仍显示“this Mac”。开工先确认手机页面收得到系统名那份报告，收不到就先补上这一步。

**首屏体积**：脚本估计增加 1 KB 以内，样式不增加（余 3,358 和 1,274 字节）。由现有的 `tools/check-bundle-budgets.mjs` 把关，超了就把文字移到按需加载的页面。

### 第 3 块：在 Ubuntu 上装好并安全使用各家 agent

**做完的样子**：新装的 Ubuntu 上，不用先装 npm 就能从欢迎页装好 Codex 和 Claude Code；agent 的沙箱真的拦得住；密钥存不安全时明确拒绝。

**文件**
- `packages/protocol/src/harnesses.ts`、`src/components/onboarding/agents.ts:127-142`：安装方式可以注明只用于哪个系统；给 Codex 加 Linux 的官方脚本。
- `electron/apiKeyStore.cjs`：复用 `keychainProblem`。
- `electron/secretsFile.cjs:17`：提示文字在 Linux 上说清要装或解锁密钥环。
- 沙箱起不来时的说明文字。

**验收**
- 在装了 deb 的空白容器里（只有安装包带来的 `curl` 和 `git`，没有 npm），用新建的普通用户把每个显示出来的安装方式真跑一遍，版本号能读出来。不支持 Linux 的不显示。
- 从装好的 DROIDEX 里启动真的 Codex 沙箱命令（不用登录）：项目内能写，项目外写不了，只读档什么都写不了。24.04 和 26.04 都要过。
- 有密钥环：存、重开、读回。没有密钥环：拒绝，磁盘上找不到原文。
- Mac 的安装选项和顺序不变。

**若 24.04 上沙箱不过**：不降级成无沙箱。DROIDEX 显示一条说明，附 [Codex 官方给的放行命令](https://learn.chatgpt.com/docs/sandboxing)，由用户自己运行。

**首屏体积**：脚本估计增加 200 字节以内。

### 第 4 块（问题 1 选 B 才做）：关窗后留在顶栏继续跑

**做完的样子**：关窗后顶栏有图标，可以重新打开或退出；手机和 Bot 不断线。
**文件**：新建 `electron/tray.cjs`；改 `electron/appQuit.cjs:42-51` 和 `electron/main.cjs`。
**验收**：GitHub 机器上关窗后后台服务仍在、再次启动能唤回窗口、选退出后无残留；顶栏没有托盘支持时，关窗仍按退出处理，避免关了就找不回来。真机看图标样子。Mac 不变。
**首屏体积**：不增加。

### 第 5 块（语音输入合入后）：Ubuntu 上能用语音输入

**做完的样子**：装好的 deb 里能下载模型、录音、出字。
**文件**：`electron-builder.linux.config.cjs`；语音输入里写死 Mac 的麦克风设置跳转。
**验收**：GitHub 机器上用录好的中文音频文件代替麦克风，得到正确文字；包里只带 Linux 的库。真机录一句。
**首屏体积**：不增加。

## 十、不动的和不做的

**不动**：Mac 的打包配置、行为、文字和快捷键；正式包的调试端口保护；聊天记录格式；Remote 的中继和协议；上游的发布流程；DROIDEX Dev 和它的数据。

**不做**：Windows 代码；公开发布、软件源和商店（要先换名字和图标）；rpm、Snap、Flatpak 和 AppImage；22.04 和其他发行版；Linux 上的电脑操控；非 GNOME 桌面的密钥保存（会明确拒绝，不会明文存）；Mac 与 Ubuntu 之间搬数据；自绘标题栏；登录时自动启动。

## 十一、我做的假设

1. 那台 Ubuntu 电脑是 x64，系统是 24.04 或 26.04。开不了机，没法核实，放在真机清单第 1 项。若是 22.04，需要先升级系统。
2. 用的是 Ubuntu 默认的 GNOME 桌面。
3. 三块都合进 fork 的 `integration/droiedx`，不提给上游。
4. 从 DROIDEX 启动的 Codex 能沿用系统许可。依据是 Infin 的文档，第 3 块实测；不成立时按上面的办法处理。
5. 工作流在 PR 上跑过一次后就能手动启动。依据是 GitHub 文档；不成立时改为推一个专用分支来启动。
6. GitHub 机器的系统限制与真机相同。流程里先读出实际值，没开就打开再测。

## 十二、参考

- **Infin**（[infinitary-apps](https://github.com/infinitary-labs/infinitary-apps) 提交 5a1e12f1）：deb 支持 24.04 和 26.04；沙箱始终开着；每个包都在干净系统上装一遍再打开；密钥环在能真正重启的虚拟机里测。本方案照用它的安装目录、依赖声明和沙箱做法，没有照搬它的启动器、TPM 和多发行版支持。
- **Emdash**（[generalaction/emdash](https://github.com/generalaction/emdash) 提交 847cd505）：提醒自定义依赖会覆盖默认清单，必须把默认项写回去；`libasound2t64` 要排在前面。
- **T3 Code**（[pingdotgg/t3code](https://github.com/pingdotgg/t3code) 提交 9b6c2816）：托盘图标在没有托盘支持的桌面上不报错也不显示，所以要先查再决定能否留在后台。第 4 块照此做。
- **Orca**（[stablyai/orca](https://github.com/stablyai/orca) 提交 95a6781c）：打包后检查原生组件要求的系统库版本，防止在旧系统上打不开。
- **上游 PR #781**（已关闭，基于旧版 1.7.12）：在 Ubuntu 22.04 上跑通过启动、欢迎页和 Canvas，说明底子可用。它还改了布局、缩放和默认快捷键，会影响 Mac，只当检查清单用，不搬代码。

读过的系统清单：[24.04.5.1](https://releases.ubuntu.com/24.04/ubuntu-24.04.5.1-desktop-amd64.manifest) 和 [26.04.1](https://releases.ubuntu.com/26.04/ubuntu-26.04.1-desktop-amd64.manifest)。两版都自带 `lsof`、`procps`、`bubblewrap`、`gnome-keyring`、`ibus` 和顶栏图标支持库，都没有 `curl`、`git`、`npm`、`libfuse2`。

# 为什么启动 DROIDEX 时，Mac 要求解锁“登录”钥匙串？

**已确认的提示是解锁“登录”钥匙串。** 这说明有操作需要使用处于锁定状态的钥匙串。即使某个程序只想取一把加密密钥，也可能触发这个提示。Apple 的[单项通用密码查询文档](https://developer.apple.com/documentation/security/seckeychainfindgenericpassword%28_%3A_%3A_%3A_%3A_%3A_%3A_%3A_%3A%29)明确说明了这种自动解锁提示。

**解锁后，DROIDEX 并不会因此得到所有密码。** 解锁会让这个钥匙串里的项目恢复可用，其他程序也能按原有权限使用各自的项目。macOS 仍会检查[每个项目允许哪些程序访问](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)。目前只知道提示在启动时出现，缺少请求程序名和项目名，无法确定由谁触发或是否成功读取。

## 现在怎么处理

- **来源不明时先取消。** 取消后钥匙串会保持锁定，依赖解锁的读取可能失败。已保存的连接、登录状态、额度或远程功能可能暂时不可用，程序也可能稍后再问。取消本身不会删除密码。确认是自己预期的系统请求时，只在 macOS 的可信系统窗口中操作，不要把密码发给聊天、网页或命令行。
- **睡眠或闲置后首次使用才问。** 若设置了睡眠时锁定或闲置超时，唤醒 Mac 后第一个需要钥匙串的程序可能遇到提示。可按 [Apple《如果 Mac 持续要求输入钥匙串密码》](https://support.apple.com/zh-cn/guide/keychain-access/kyca1242/mac)核对“登录”的锁定设置，无需先关闭保护。
- **每次登录后多款应用都问，尤其刚改过或重设过 Mac 密码。** “登录”钥匙串通常随用户登录自动解锁。若密码不同步，它可能仍使用更改前的 Mac 用户密码。参见 [Apple《如果你需要更新 Mac 上的钥匙串密码》](https://support.apple.com/zh-cn/guide/keychain-access/kyca2429/mac)。不要为消除提示而还原钥匙串，这会删除已保存的密码。
- **每次启动都问，或刚处理完又问。** 先看文字有没有变。若仍要求解锁，留意上次是否取消、解锁是否成功、期间是否又锁定。若只在启动 DROIDEX 后出现，记录距启动多久、是否取消后约 15 秒再问，便于对照下方的重试逻辑。若变成“某程序要使用某项目”，那是项目授权。按 [Apple 的选项说明](https://support.apple.com/zh-cn/guide/keychain-access/kyca1243/mac)，“允许一次”只放行这次取用，再次请求仍可能询问。“拒绝”阻止本次取用。“始终允许”可使对应程序今后取用该项无需再问，不能解除钥匙串本身的锁。若认不出请求者，尤其是通用的 `security` 工具，不建议选“始终允许”。

如需进一步判断，只需记下系统显示的**请求程序名、项目名（若有）、出现时机**。不需要密码、账户、日志或钥匙串内容。

## 官方 1.8.4 在启动时会做什么

优先考虑两种情况。主进程可能在恢复加密数据时需要本地密钥，后台程序也可能在刷新账户状态时需要登录凭据。以下名称只供核对后续提示。

### DROIDEX 自己的加密数据

两份应用的内部名称都是 `DROIDEX`。[Electron 45.8.2 源码](https://github.com/electron/electron/blob/v45.8.2/shell/browser/electron_browser_main_parts.cc#L626-L668)用应用名加 ` Safe Storage` 作为 macOS 服务名，账户字段为应用名。因此首先考虑 **`DROIDEX` 请求 `DROIDEX Safe Storage`**。[Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 在钥匙串中保护用于本地加解密的密钥。一把密钥可能保护多份本地数据，所以允许读这一项也有实际隐私影响。

| 启动动作 | 什么时候需要密钥 |
| --- | --- |
| [主进程就绪后恢复连接](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/main.cjs#L446-L461) | 先加载[已存密钥文件](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/agentSecrets.cjs#L42-L51)，再判断有无端口要恢复。[没有文件就返回空列表，有文件才解密](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/secretsFile.cjs#L31-L49)。若[加载或监听报错](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/secretConnections.cjs#L117-L125)，会在 [15 秒后重试](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/secretConnections.cjs#L36-L37)。重试不保证系统每次都弹窗。 |
| [启动后台进程](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/main.cjs#L522-L526) | 它[向主进程请求已存的 Factory API key](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/index.ts#L49-L54)。[存在相应文件才解密](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/apiKeyStore.cjs#L5-L13)，[失败时返回空值](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/sidecar.cjs#L326-L337)。另有[外部代理连接订阅](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/secrets/outsideEndpoint.ts#L230-L236)，会检查[已存的客户端授权](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/agentSecretClients.cjs#L74-L91)。 |
| 初始化内置浏览器、恢复 Remote | [打包配置启用了 Cookie 加密](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron-builder.config.cjs#L98-L106)。[Electron 官方](https://www.electronjs.org/docs/latest/tutorial/fuses#cookieencryption)说明，macOS 上这与 safeStorage 使用相同的钥匙串访问机制。[内置浏览器的持久化 Cookie](https://github.com/electron/electron/blob/v45.8.2/shell/browser/net/network_context_service.cc#L91-L115) 也可能需要密钥，是否每次启动都读取则无法由配置确定。Remote [启动时尝试恢复](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/main.cjs#L550-L554)，[仅有保存文件时继续](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/remoteAccess.cjs#L105-L113)并[解密](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/remoteAccess.cjs#L24-L34)。 |

### 登录检查、额度和第三方服务

- **Droid 登录与 Factory API key 是两条路径。** [普通窗口加载 Bot](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/src/App.tsx#L1449-L1453) 后，[首次连接会刷新状态](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/src/components/bots/BotHost.tsx#L50-L67)，无需打开 Bot 聊天。[已连接且能用于 Bot 的账户会查询额度](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/bot/customize.ts#L100-L119)。[主账户没有显式 API key，或使用其他 Droid 配置时](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/harnessLimits.ts#L143-L157)，可能[读取登录](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/harnessLimits.ts#L218-L229)。只有采用 `auth.v2.loginkeychain` 的路径才会由后台进程调用 **`/usr/bin/security` 读取 `Factory CLI`**，账户字段为 `auth-encryption-key-security-cli`，用途是解开已存 Droid 登录。仅检查文件是否存在、使用文件密钥时没有这一步。[具体分支和项目名](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/droid/droidLogin.ts#L26-L76)。
- **其他 CLI。** 后台连接后[安排检查](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/SessionManager.ts#L1554-L1571)，默认[延后 4 秒](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/SessionManager.ts#L294-L297)，[按需检查可能提前](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/providerProbes.ts#L99-L122)。找到相应 CLI 时，[Claude Code 初始化并返回账户和模型](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/claude/ClaudeProvider.ts#L157-L182)，[Codex app-server 查询账户](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/codex/CodexProvider.ts#L333-L339)，[Antigravity 等建立 ACP 会话](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/acp/AcpHarnessProvider.ts#L119-L139)。[Claude Code 在 Mac 上通常使用钥匙串](https://code.claude.com/docs/en/authentication)，[Codex 取决于凭据存储设置](https://developers.openai.com/codex/auth/)，其[上游源码](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs#L402)使用过 `Codex Auth`。1.8.4 [新增部分 CLI 额度支持](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/docs/releases/v1.8.4.md#L5-L7)，例如[查询时可运行 agy usage](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/providers/antigravity/antigravityUsage.ts#L6-L12)。没有依据说每个 CLI 都读了钥匙串。
- **GitHub 与服务连接。** [GitHub 仓库侧栏](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/src/components/RightPanel.tsx#L66-L72)可能触发 [gh auth status](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/github.cjs#L72-L85)。[GitHub CLI](https://docs.github.com/en/github-cli/github-cli/authenticating-with-github-cli) 可使用系统凭据库，按[上游命名](https://github.com/cli/cli/blob/trunk/internal/config/config.go#L747-L749)可能看到 `gh:github.com`。DROIDEX 自己的[服务连接令牌](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/connectorVault.cjs#L15-L43)由主进程按请求解密，例如[加载 MCP 服务清单](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/sidecar/src/McpOverview.ts#L122-L133)时。没有证据表明每次启动都会读取全部第三方登录。
- **外部浏览器 Cookie。** 启动时[注册导入功能](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/main.cjs#L462-L468)。实际[导入所选站点且含加密 Cookie](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/browserSignInImport.cjs#L138-L163)才会[调用 security](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/browserSignInImport.cjs#L321-L335)读取对应的 `Chrome Safe Storage`、`Arc Safe Storage`、`Brave Safe Storage`、`Microsoft Edge Safe Storage` 或 `Vivaldi Safe Storage`。没有发起导入时，不能据启动提示推断在读外部浏览器。

## 版本、更新与证据范围

2026-12-30 只读核对应用包的 Info.plist、Electron 框架版本、嵌入签名和公开证书。版本描述的是核对时磁盘上的包，不能反推弹窗出现时运行的是哪份程序。

| 应用包 | 版本 / Electron | Bundle ID | 签名 |
| --- | --- | --- | --- |
| `/Applications/DROIDEX.app` | 1.8.4 / 45.8.2 | `app.droidex` | 证书主题与签发者均为 `DROIDEX Self-Signed`，指定要求包含标识和叶证书指纹 |
| 本地第二版 `DROIDEX Local.app` | 1.8.4 / 45.8.2 | `app.droidex.local` | ad hoc 签名，与安装版的签名身份不同 |

两者均未设置 TeamIdentifier。[官方 1.8.3 发布流程](https://github.com/droidex-anas/DROIDEX/blob/0f0f778baad7a40791fc501920e64ff392cd121c/.github/workflows/release-macos.yml#L111-L130)与 [1.8.4 发布流程](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/.github/workflows/release-macos.yml#L112-L131)都要求匹配固定的自签证书。安装包证书名称与发布方式一致，未独立比对发布端证书指纹或安装包完整性。版本号变化本身不足以证明签名变了。

[官方 1.8.4](https://github.com/droidex-anas/DROIDEX/blob/b1a198debde538baf2c0e45dd1d339b52dddf3f5/electron/main.cjs#L337-L348)、[核对时的 main](https://github.com/droidex-anas/DROIDEX/blob/56aeb2f79f3262a0b22cf2f2d6639915c02687cc/electron/main.cjs#L337-L348) 和本地第二版源码 `8ec4e9bdf` 都默认按应用内名称选择数据目录，恢复已存连接、读取 Droid 登录的上述核心代码相同。1.8.3 也已有这些路径。切换本地版时，同名项目可能遇到不同的签名身份。[Apple 说明更新后有时需要重新授权应用](https://support.apple.com/zh-cn/guide/keychain-access/kyca1331/mac)。这更能解释具名项目再次询问，单凭“解锁登录钥匙串”无法判断是更新引起的。

本次未访问钥匙串、账户、用户文件、日志、个人配置或运行实例，未启动应用或调用登录探测。没有观察实际访问、授权结果或锁定设置。未在上述运行时代码中发现主动执行整串解锁命令的步骤。发布脚本中的临时钥匙串用于构建机签名。

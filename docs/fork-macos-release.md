# Software0802/DROIDEX 的 macOS 发布

**当前仅为本地演练。** 发布对象是公开 fork 的 macOS 稳定版。先验收本地预览，再审批签名候选构建，最后单独批准公开下载和静态更新清单。无需自建服务器。若二进制须限制访问，停在候选阶段。

## 为什么改流程

2026-12-30 匿名核对 [fork 集成提交 28e106101](https://github.com/Software0802/DROIDEX/commit/28e106101a12dca87334d03f6cdd5bc36761c339)。当时 fork 默认 HEAD 为 `fddebd574`。这两个提交都不能直接用来发布。

- [旧发布工作流](https://github.com/Software0802/DROIDEX/blob/28e106101a12dca87334d03f6cdd5bc36761c339/.github/workflows/release-macos.yml) 由 v 标签触发，允许自签名，向镜像写入。[Remote](https://github.com/Software0802/DROIDEX/blob/28e106101a12dca87334d03f6cdd5bc36761c339/.github/workflows/deploy-remote.yml) 还会在名为 Release macOS 的流程成功后部署浏览器客户端。
- [旧构建](https://github.com/Software0802/DROIDEX/blob/28e106101a12dca87334d03f6cdd5bc36761c339/electron-builder.config.cjs) 的正式包走 electron-updater。合入独立客户端更新改动后，正式包统一走 Sparkle。使用已有 [Sparkle 2.9.5 固定校验值](../tools/prepare-sparkle.mjs)，首期每架构只发布一个完整 ZIP。独立 XML 可以暂停更新而保留历史下载。
- fork 使用 [Fork macOS](../.github/workflows/release-macos.yml)，复用 CI、dist:mac、验包和草稿流程。旧版 releasing 文档、release:preflight 两个命令、上游令牌与镜像不适用。不要推标签触发，不运行原来的预检或部署。

```mermaid
flowchart TD
  Old[原 v 标签] --> Legacy[自签名和上游镜像] --> Remote[联动 Remote]
  subgraph fork[Software0802/DROIDEX]
    A[人工 candidate + 已审 SHA] --> B{集成头与许可一致}
    B -->|否| Stop[停止]
    B -->|是| C[CI 和签名环境审批]
    C --> D[双架构构建和 Sparkle 签名]
    D <--> Apple[Apple 签名公证验证]
    D --> E{包内身份和验签通过}
    E -->|否| Stop
    E -->|是| F[加密候选和摘要]
    F --> G[本地隔离验收]
    G --> H[人工 publish + SHA + run ID + 摘要]
    H --> I[发布环境审批和校验原包]
    I --> J[固定标签和草稿校验]
    J --> K[不可变 Release]
    K --> L{证明有效且匿名回下载一致}
    L -->|否| Hold[保留当前清单]
    L -->|是| M[Pages 审批和来源复查]
    M --> N[仅部署两个签名 XML]
  end
  N --> Client[用户选择检查和安装]
  K -->|固定版本 ZIP| Client
```

## 一次性前提

1. 经用户另行批准，在 fork 默认分支注册同一份 [workflow_dispatch 工作流](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)，确认旧标签触发已停用。实际运行只选 `integration/droiedx`，保护该分支、发布工作流和版本标签，禁止强推，限制建标签权限。只允许审核过的代码和锁文件使用签名环境。核实 Actions 可用、预算与配额，不自动启用计费。
2. [GitHub Environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) 预先建好下表三项，都仅允许此集成分支，设独立审批人、禁止自批及管理员绕过。不要依靠工作流隐式创建的空环境。仓库变量 `MACOS_REVIEWED_SHA` 由复审负责人在确认最终集成版本后维护。三个环境都需配置 Secret `REVIEW_TOKEN`，仅授予本库 [Variables 读取权限](https://docs.github.com/en/rest/actions/variables#get-a-repository-variable)。签名前、发布和部署时重新读取当前许可，防止审批等待或重试期间许可失效。更新许可、环境和任何发布动作均须授权。
3. 启用 [不可变 Releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)，检查仓库公开且允许该工作流创建指定 SHA 的标签。只授予发布任务 contents 写权限。[不可变设置预检](https://docs.github.com/en/rest/repos/repos#check-if-immutable-releases-are-enabled-for-a-repository) 另需限此库的 Administration 只读令牌。若规则或令牌不能创建标签，停止并复核授权，不扩大权限或改指默认分支。
4. [Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) 选择 GitHub Actions，保留默认项目网址。确认该项目站点可专用于更新，部署会替换整个站点。禁止别的流程覆盖。正式分发前验明域名、HTTPS、缓存及匿名下载。
5. 准备 fork 独立的 Developer ID Application 身份与 [Apple 公证](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 凭据、[Sparkle EdDSA 密钥对](https://sparkle-project.org/documentation/publishing/) 及离线备份。保留同一 Apple 团队与 Sparkle 密钥。更换前单独设计过渡版本。禁止自签名、ad hoc 和上游身份。

| 环境 | 仅在受保护设置中配置 |
| --- | --- |
| fork-macos-sign | Variables 为 `APPLE_TEAM_ID`、`SPARKLE_PUBLIC_KEY`。Secrets 为 `REVIEW_TOKEN`、`CSC_LINK`、`CSC_KEY_PASSWORD`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`、`APPLE_API_KEY_P8_BASE64`、`SPARKLE_PRIVATE_KEY`、`CANDIDATE_PASSWORD` |
| fork-macos-publish | Secrets 为 `REVIEW_TOKEN`、`CANDIDATE_PASSWORD`、`IMMUTABILITY_TOKEN`。与签名环境使用同一高熵单行候选口令 |
| github-pages | Secret 为 `REVIEW_TOKEN`。无签名密钥。仅此部署任务可写 Pages、获取 OIDC 令牌 |

证书用 base64 P12，公证密钥用 base64 P8。工作流使用短期 GitHub 令牌操作本库。[公开仓库的 Actions 产物可被登录读者下载](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)，因此候选仅保留加密归档七天。摘要和构建日志仍可见。不要把秘密、个人信息或私有路径写入说明、日志、Issue 或命令行参数。

## 每个版本

1. **锁定来源。** 合入已复审客户端、工作流及配套测试。确认本地预览隔离启动、数据兼容和回退。更新 package.json 与锁文件，在 `docs/releases/v<版本号>.md` 写本 fork 的公开说明，按纯文本展示。执行 `npm run docs:generate`，审核并提交生成文档的必要变化，确认 `npm run docs:check` 通过。首次选择高于现有基线的新版本，禁止沿用旧说明。版本、CFBundleShortVersionString、CFBundleVersion、Sparkle 两个版本同为严格递增的 X.Y.Z，主版本 1–9999，后两段 0–99。修复另升版本。核对远端整提交与复审记录一致后固定许可。分支前进须重新确认。
2. **只构建。** 人工选择 candidate，输入 `source_sha` 完整小写 SHA。核对 [来源](../tools/check-release-source.sh) 与签名审批。即使最后一次提交只改说明，也要跑完整 CI。审批后在 macOS 26、Node 22 完成测试，每次打包前复查集成分支头与许可，始终 --publish never。验包核实 staged、ZIP 和 DMG 内的 app，检查 Developer ID、Team、codesign、spctl、stapler、Hardened Runtime、架构、运行时和最近最多三个 fork 版本的指定要求。首版无历史时据实记录。公证对象是 app，DMG 容器另做 hdiutil 校验。若需容器单独签章和公证，应在交付前另行验证。
3. **验收候选。** 保存运行链接和摘要中的 `candidate.tar.gpg` SHA-256，区别于 Actions 外层 ZIP 的摘要。独立下载，核对密文，再在临时目录用受控 GnuPG 解密并验 `SHA256SUMS`。逐项比对 `SOURCE` 的仓库、提交、版本、构建号、运行编号。检查两种架构安装与升级、签名票据和权限延续，隔离测试隐私暂停、手动检查、延期、重试和活跃会话保护。未通过或过期则停止。重建使用新的运行编号和摘要，再次验收。
4. **发布原包。** 取得用户批准后，第二次人工选择 publish，填写同一 `source_sha`、`candidate_run`、`candidate_sha256`。审批人核对三项与 Linear 记录一致再批准。只取本库相同工作流、来源、分支且成功的候选，核对密文和明文。版本标签固定在该 SHA。[发布脚本](../tools/publish-release.sh) 只上传四个安装文件、SOURCE 和 SHA256SUMS，逐项比对草稿摘要再公开，校验证明并匿名回下载全部文件比对。公开即对外可见，此时客户端仍读旧清单。
5. **单独启用更新。** 再次审批 Pages。确认分支、标签、Release 仍有效，仅部署两个签名 XML。回读两个固定网址，分别与候选及 Release 的 SHA256SUMS 比对（该文件也列出两份独立 XML，完整验算时放在同一目录）。用上一个正式版验证提示、说明、下载、重启及升级后数据。证据齐全才标为已交付。

| 客户端协议 | 固定约定 |
| --- | --- |
| 应用 | DROIDEX.app，`com.github.software0802.droidex`，sparkle 模式 |
| 架构 | arm64 和 x64 各自独立，以下 ARCH 替换为其中之一 |
| Feed | `https://software0802.github.io/DROIDEX/appcast-ARCH.xml` |
| Release | `https://github.com/Software0802/DROIDEX/releases/download/vX.Y.Z/droidex-ARCH.zip`，手工安装同名 .dmg |
| 签名 | [生成器](../tools/generate-sparkle-appcast.mjs) 生成单项、XML 转义的内联纯文本说明，签 ZIP 和最终 XML。[验包](../tools/verify-macos-release.mjs) 复用客户端 readRelease，并用公钥验 ZIP、核尺寸。要求解包前验证、签名清单、[失败不自动过期](https://sparkle-project.org/documentation/customization/)，关闭 Sparkle 自发检查和自动安装 |

## 失败、暂停和回退

- **尚未公开。** 缺凭据、错误来源、签名或公证失败即停。若仅留本次轻量标签，核实同 SHA 后可重试。已有草稿不接管，不自动删除。核实归属后另请批准处理，或升版重建。标签冲突不得覆盖。
- **已公开，清单未动。** 证明未就绪、下载中断或远端内容不符均不推进 Pages。检查仓库、标签和摘要，短暂故障恢复后使用同一候选重跑发布，只验证既有 Release。仅 Pages 失败可重跑失败任务，先确认部署实际状态。分支已前进、许可撤回或内容不符则停止，不能回指分支。
- **暂停分发。** 撤回发布许可、拒绝待批任务、取消在途运行并确认部署已停止。这些操作不会下线当前清单。经单独授权，由维护者在 fork 的 Settings → Pages → 站点菜单选择 [Unpublish site](https://docs.github.com/en/pages/getting-started-with-github-pages/unpublishing-a-github-pages-site)，保留站点配置和历史下载。匿名回读两架构固定网址，等缓存失效，确认均返回 404。客户端下次检查收到 404 时返回 `unpublished`，清除尚未下载的提示。网络异常或其他 HTTP 错误可能保留提示。停站无法撤回缓存、进行中的更新或已下载的包。
- **恢复分发。** 工作流不支持回退到旧清单。归档 XML 只作核对，不能绕过版本检查或依赖七天后过期的产物。保持停站，基于安全代码提交更高版本的修复，重新复审并设置许可，依次执行 candidate、验收、publish 和 Pages 审批。确认两个网址均返回 200、内容与新候选一致，旧版和问题版都能发现修复版后再宣布恢复。
- **已安装问题版。** 停站或更换清单都不会自动降级客户端。先结束会话、备份资料并核对数据库兼容性。必要时从旧不可变 Release 核验签名和校验值，在隔离资料上验证旧包，再按授权人工回退。不得原地替换资产。

## Linear 版本清单

复制到同一发布里程碑，功能、独立缺陷和返修沿用各自主条目。每项填入证据链接、负责人和核对日期。

- [ ] 版本 / 构建号 / 里程碑 / 当前阶段（本地、已进 fork、候选、公开下载、已分发）
- [ ] 功能和缺陷主条目 / 研究日期与证据 / 架构图 / 决策取舍 / 复审结论 / 依赖
- [ ] 集成分支与完整 SHA / 变更说明 / 已知问题 / 本地验收和备份恢复
- [ ] 候选运行和密文 SHA-256 / SOURCE / 双架构 ZIP、DMG、XML 摘要 / 过期时间
- [ ] 签名、公证、Sparkle 两层验签 / 升级、数据兼容、隐私和失败重试证据
- [ ] 用户授权与环境审批 / 标签目标、Release、证明和匿名下载 / Pages 部署和双架构回读
- [ ] 上一安全版本、归档清单和暂停演练 / 回退结果 / 后续修复版 / 交付日期

## 验证记录与边界

2026-12-30 在临时目录，以客户端 `b39eb607c`、配套签名测试 `c00d2b300` 联验。初版通过 actionlint 1.7.12、Shell 与 Node 语法检查，配置和缺凭据测试 2/2（含 14 个缺项组合）。用临时 Ed25519 测试数据、模拟 Sparkle 输出与 Apple 工具返回，运行两架构清单生成、客户端解析和验签逻辑。错误身份、版本、清单、架构、ZIP、团队和公证状态均被拒绝。

用本地替身模拟 GitHub API、标签、草稿、证明和匿名下载。拒绝错误来源、旧许可、失败运行、错误摘要、冲突标签、遗留草稿、关闭不可变及旧版本。模拟公开后下载失败未生成部署包，恢复后复用同一 Release，只打包两个 XML，新版本出现时拒绝旧部署。

复审修正后，临时提交只改发布说明时，手动发版和 push 均选中四组检查，PR 保留差量判断。模拟审批和重试期间分支前进、许可撤回或读取失败，签名、发布和部署前均被拦截。两架构客户端在 503 时保留提示，404 时清除提示并保留已下载状态。旧清单未触发降级，恢复后旧版和问题版均发现了更高修复版。

未运行线上 Actions、完整 CI、真实打包与安装、密文跨系统传递、Apple 签名公证、原生 Sparkle 工具、GitHub 权限和证明、Pages 缓存、真实升级及回退。未读取或验证任何外部配置值。正式发布须在授权后逐项补证。

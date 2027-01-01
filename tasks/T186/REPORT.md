# 验证两台电脑能连通

**Windows 与 Mac 已通过 Tailscale Serve 的无证书 HTTP 模式连通。** Mac 的隐藏 Electron 主进程在实际 Tailnet 上完成 WebSocket 升级与应用层加密握手，`tailscale status` 显示活跃直连。桌面端首版采用 Serve HTTP/WebSocket 加 DROIDEX 固定主机身份与加密帧为默认入口，HTTPS 作为可选项。

Windows A 持有项目文件、会话、agent 和审批。Mac B 的已分享会话显示在桌面 DROIDEX 的 Workspaces，可读历史和发文字。本次是真机传输与授权探针，A 用 Windows 原生 Node 运行合成会话，B 用隐藏 Electron 主进程，完整产品集成仍待 Windows DROIDEX 可用后验证。

## Windows 与 Mac 真机验证

| 项目 | 本次结果 |
| --- | --- |
| Windows 后端与 Tailnet 入口 | Windows 原生 Node 24.18.0 只监听 IPv4 回环。Windows 的 Tailscale 1.106.6 用 `serve --http` 代理，Mac 的 Tailscale 1.106.4 实际完成 WebSocket HTTP 101。未启用 Funnel、未申请 HTTPS 证书、未安装软件，且无需回退至 TCP 转发。 |
| 直连还是中转 | 在真实 WebSocket 联通并流式回传后，Mac 的 `tailscale status` 将 Windows 对端标记为 `active; direct`。这是本次所在网络的观察。其他网络可能走 DERP 或 Peer Relay。 [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types) · [状态解释](https://tailscale.com/docs/reference/tailscale-cli#status) |
| 主机身份与消息完整性 | B 按事先通过受控通道取得的指纹验证 A 的签名 hello。Windows 返回由另一把合成主机钥匙正常签署的 hello 时，B 在发送应用命令前拒绝并断开。受控测试帧的密文改动被 A 拒绝并以 4402 断开，未触发配对。A 在全新加密连接上也拒绝已经使用的邀请码，待批准次数保持为一次。 |
| 配对、列表与中文流式 | A 批准一次，未配对 B 无法列出会话，配对后 B 只看到 A 分享的合成会话，给未分享会话写入被拒。B 发中文，A 逐片回传三个精确的 UTF-8 片段。B 观察到 hello 以后的入站报文均为加密帧。 |
| 长连接 | 同一条 WebSocket 持续 180 秒，收到 36 个加密心跳，无重连。 |
| 断线、补播与发送去重 | A 接收消息后故意切断实际 WebSocket 并丢弃回执。B 自动带凭据和游标重连，补齐有序事件后用原消息 ID 获得重复回执。Windows 合成运行端只收到一条重试消息，相同 ID 换正文被拒。长连与掉线恢复使用两轮独立真机连接。 |
| 仅 A 可审批和在线撤销 | A 收到审批时合成任务暂停，B 的审批命令被拒，A 点准后续跑。取消分享立即发空清单并拒写。撤销设备主动推送加密通知并以 4403 关闭，旧凭据重连失败。从发出 Windows 控制指令到完成关闭和旧凭据复查，共观测 2.415 秒，包含 SSH 控制往返与重连。 |
| 停掉 Windows 后端 | Mac 上仍在线的 WebSocket 关闭，Windows 探针正常退出，尚未移除的 Serve 路由返回 HTTP 502。 |
| 浏览器上下文 | 实际 Tailnet HTTP 源在 Electron 渲染进程中是 `isSecureContext: false`，`crypto.subtle` 和 `crypto.randomUUID` 不可用。连接、主机指纹与设备凭据由主进程持有，渲染进程只收已授权的 DTO。 [MDN SubtleCrypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto) |
| LAN 与公网边界 | Mac 通过 LAN 接口尝试连接 Windows LAN 地址，两轮中两端口分别返回 `EHOSTUNREACH` 和连接超时。Windows 对自身 LAN 地址的两个端口均返回 `ConnectionRefused`。Tailnet 成员通路成功，Windows 后端只绑定回环，Funnel 未启用。未从独立的非 Tailnet 公网客户端探测。 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) |
| 清理 | 只移除本次创建的 Serve 端口，停止探针并删除专用临时目录。Windows Serve 和 Funnel 的文本与 JSON 状态及测试端口列表都与基线完全一致。 |
| 重启、睡眠和锁屏 | 未测，未在本次授权内。上轮在 Windows 验证了同一回环后端端口冲突返回 `EADDRINUSE`，外层 Serve 端口占用未测。 |

上轮的 HTTPS Serve 因 Tailnet 的证书域名列表为空而无法建立。桌面默认入口无需开启这个管理选项。若后续选择支持浏览器的 HTTPS 入口，再考虑由管理员启用，该方式首次签发证书时会把设备完整域名加入公开证书日志。 [Tailscale HTTPS 证书](https://tailscale.com/docs/how-to/set-up-https-certificates)

### 「跨电脑配对和会话授权」开工依据

- Windows 的回环监听与 Mac 主进程的 Serve HTTP/WebSocket 已实测。优先实现无证书入口的状态、A 身份固定、设备批准和逐会话 ACL。A 的指纹通过二维码或可信带外路径首次导入，B 桌面主进程持有凭据。连接地址或 Tailnet 身份本身不授予会话访问。
- Windows A 端使用受控的短期单次邀请，A 明确批准 B，连接成功后仅投影已分享会话。沿用 Remote 的身份验证和加密帧代码，产品仍需融合现有设备挑战签名、受管凭据存储与 ACL 更新。
- 按消息 ID 的回执登记与授权事件游标独立，先接入现有 sidecar。合成探针不能证明 Windows 产品进程中的回执与运行队列具备同一事务边界。

## 本机探针结果

两套真实 Electron 主进程和产品 sidecar 使用各自的 HOME、Electron 资料目录、历史目录、合成工作区与 bridge 凭据。网关使用 `127.0.0.1:4150`，两个 sidecar 分别使用回环端口 `4151`、`4152`，Playwright 使用各自的临时调试端口。A 使用合成 Codex app-server，Playwright 在 B 的隐藏窗口运行普通浏览器测试页。两个窗口均验证为隐藏。探针页面与网关均在任务目录内。

| 检查 | 实测 |
| --- | --- |
| 配对与隔离 | 未配对不能列会话。A 批准一次后，B 只见 A 的分享会话，向未分享会话发送被拒绝。B 自己的 sidecar 有独立的合成会话。 |
| 发文字与流式回传 | A 的 agent 日志收到一次 B 的文字。B 在整轮结束前收到首片，最后依次收到三个片段。B 的 agent 收到零次运行请求。 |
| 发送回执丢失、掉线与恢复 | A 网关登记后切断 B，A 的 agent 在 B 断线期间结束。B 自动带游标重连，用原消息 ID 重发并收到重复回执。A 只执行一次，B 收齐有序片段。相同 ID 换正文被拒绝。独立连回产品 sidecar 也验证了其原生桥接游标补播。 |
| 审批 | A 的真实 sidecar 收到合成审批并暂停。B 收不到审批 ID，向网关发审批命令被拒；A 本地 bridge 点准后，合成 agent 继续。 |
| 会话与设备撤销 | 取消分享后 B 列表和正文清空，发送被拒，重连仍无该会话。再次撤销设备后在线连接收到撤销并关闭，旧凭据重连失败。本机这次撤销通知的观测上界为 2 ms。 |
| 关闭、重启与端口 | 回环重绑占用端口返回 `EADDRINUSE`，本机通过自身 LAN 地址请求失败。关闭入口后请求失败，重开后 B 复用保存的凭据，旧消息 ID 仍去重，A sidecar 一直在运行。这一项重启了探针网关，系统重启与实际睡眠仍待真机验证。 |

独立的 `wire-only.mjs` 也在本机另外起进程验证。结束后以同一目录启动，历史片段、设备凭据和旧回执都能恢复；心跳、取消分享和撤销通过。早期本机探针未接入 Tailnet。之后的真机实验使用同一套合成网关，加上 Remote 加密帧和真实 Serve 传输。探针不读取真实模型或用户会话。网关 JSON 状态只够做一次性实验，进程退出时正在生成的回复和待审批不会恢复。

## 首版复用和新增接口

基线为 `b42c95d7fc1701ad001de06b2f8b7e6951e7b870`。以下 Remote 核心路径与前置调研固定提交相比无差异。

| 部位 | 可复用 | 需要补齐 |
| --- | --- | --- |
| Mac DROIDEX | Workspaces、聊天历史和文本渲染、输入框、加载与重连提示。参考浏览器 Remote 的 socket 生命周期和通道适配。 | Mac 同时保存本机会话与远程会话，两者用来源区分。远程 key 用 `(hostId, appSessionId)`；Windows cwd 不进入 Mac 文件选择器、Git、终端或本地运行路由。 |
| Windows DROIDEX | A 的 sidecar、会话历史与 timeline、bridge 批次/快照恢复、本机审批。借鉴 Remote 的信任保存和主动踢掉 peer 的生命周期。 | Windows IPv4 回环 WebSocket 后端、设备邀请/批准/撤销、每会话分享授权、最小 DTO、具备持久接收回执的发文字入口。服务由 A 跟随用户/应用生命周期维护。 |
| 当前浏览器 Remote | 事件恢复、背压、连接生命周期和审批前状态展示经验。 | 现有连接以 Cloudflare handle 为入口，`PeerSession` 会把已配对客户端直接接到完整本机 bridge，另有 Desktop IPC 和终端能力。首版开放单独的窄接口。 |
| 状态恢复 | 产品 bridge 已有 generation/seq、环形补播和超界快照；现有 `session.send.requestId` 可把失败回传给发送方。 | 现有 bridge 的全量批次含其他会话和审批，输出必须按授权投影。产品层要登记 B 的发送，给出正向结果并支持幂等重试。 |

源码入口见 [Workspaces](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/src/components/SidebarWorkspaceList.tsx#L238)、[Remote 浏览器启动](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/remote-web/src/remoteEntry.tsx#L45)、[Remote 地址](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/remote-web/src/remoteConnection.ts#L592)、[现有 bridge 转发](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/remote/peerSession.ts#L83)、[现有设备撤销](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/remote/host.ts#L767)、[bridge 快照和补播](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/bridgeServer.ts#L274)、[发送命令](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/packages/protocol/src/commands.ts#L129) 和 [审批处理](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/SessionInteractions.ts#L203)。

### 建议的协议

1. **连接与设备。** A 仅监听 IPv4 回环，Tailnet 默认走 Serve HTTP 和 WebSocket，WireGuard 保护两端链路。应用层复用 Remote 的固定身份签名校验、会话密钥协商和有序加密帧，Mac 主进程执行握手，渲染进程只走窄 IPC。B 先校验固定指纹，再发送单次邀请或设备凭据，凭据只在加密帧内传输。A 批准配对后为该设备授权，后续按会话校验。Serve 的登录名可作辅助审计，同一账号的多台电脑仍需逐设备凭据。保留可选 HTTPS，使用 HTTPS 时也保留相同的应用层授权。 [Remote 签名握手与加密帧](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/packages/remote/src/crypto.ts#L163) · [Tailscale WireGuard 保护](https://tailscale.com/docs/reference/connection-types)
2. **分享与访问。** `listSharedSessions → subscribeSession / getHistory → sendText`。传会话 ID、展示元数据、文本片段和可公开状态；每次订阅、回放和写入都验证远程总开关与会话 ACL。按已确认的 UI 规则，总开关关闭时拒绝远端操作且会话开关置灰，总开关打开时，新会话默认分享，旧会话默认关闭，显式会话开关覆盖默认值。撤销先更新 A 权限，再让在线订阅失效并禁止回执或历史再读取。客户端即时移除；此前已读或复制的内容无法收回。
3. **发送与回执。** B 在提交前生成并保存 `clientMessageId`；A 按 `(deviceId, appSessionId, clientMessageId)` 与内容摘要唯一登记。相同请求返回同一结果，不同正文返回冲突。A 的 sidecar 持久收件箱和会话队列应共享提交/领取边界，再返回 `accepted`。区分 `accepted`、`running`、`finished`、`failed` 和 `delivery_uncertain`。崩溃时若无法确定 provider 是否已领走，重连查状态而不另启一轮。探针在网关记录 `dispatching` 和 `accepted`，证明正常重试和状态回读；网关写入和现有 sidecar 的真正收件并不是同一个事务。
4. **事件恢复。** B 按 `{epoch, seq}` 的授权流应用事件，断线后重传最后已应用的游标。使用只含授权会话的事件序号，避免从全量序号缺口泄漏其他会话。超出缓冲、重启换代或 ACL 变更时返回授权快照并续读。历史、实时事件和本地待发气泡用稳定 ID 合并。要同时测丢回执、丢事件、两者同时发生、B 重启与 A 中途退出。

### Windows A 的移植边界

| 项目 | 目前与影响 |
| --- | --- |
| 监听与端口 | 独立 Node 探针用 Node HTTP 和 `ws`，只监听 IPv4 loopback。Windows 必须实测 `EADDRINUSE`、系统保留端口导致的绑定错误、服务关闭后外层代理响应，以及同端口重启。只有预期的监听端口才可继续设置 Serve。 |
| 凭据与回执 | 独立探针在操作者指定的本地目录保存设备令牌摘要、ACL、收据与事件，用同目录临时文件和 rename 更新。生产应使用用户专用状态目录与 Windows ACL，数据库事务写入回执。Node 的 `0o600` 不代替 Windows ACL。探针密钥只用于合成数据。Electron Remote 当前依赖 `safeStorage`；它在 Windows 用 DPAPI，同一 Windows 用户下运行的其他程序可面临同账户取密钥的边界。若本机 agent 与宿主同账号且有广泛执行权限，凭据保护需单独设计。 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) · [现有 Remote 状态存储](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/electron/remoteAccess.cjs#L8) |
| 路径与启动 | `wire-only.mjs` 用 `node:path`、本地状态目录和标准输入，避开 POSIX shell。双实例实验的 `/usr/bin/false`、`/bin/sh`、PATH 分隔、fake agent 的 shebang 与执行位、mock Keychain、`app.setActivationPolicy` 属于本机测试夹具。Windows 产品验证要使用独立 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA` 和正确的 CLI 包装器，测试带空格的路径、盘符与 NTFS 数据目录。 |
| 停机与恢复 | 独立探针正常结束用 stdin 的 `quit`，支持 Ctrl+C；`SIGTERM` 只在 Unix 侧登记。Windows 产品需验证 Electron 正常退出和子进程树清理、上次异常退出的队列恢复、睡眠与恢复。探针本机停止后的结果不能替代这些检查。Serve 随 Tailscale 服务可用与 DROIDEX/agent 在用户会话里可用是两个条件。 [Tailscale Unattended](https://tailscale.com/docs/how-to/run-unattended) · [Windows 任务登录类型](https://learn.microsoft.com/windows/win32/taskschd/taskschedulerschema-logontype-simpletype) |

## Windows 无人值守时的审批选择

人在 Mac 时，首版可以完成 A 设置允许的普通编辑任务。只要 agent 触发命令、改动、凭据等需批准的动作，它就会在 Windows 等待，Mac 即使实时连通也不能推进。初次配对同样需要 A 批准。Windows 锁屏且仍登录、已经退出登录、睡眠和重启前未登录要分别测；Tailscale 的 Windows Unattended 让隧道能在退出登录后继续运行，A 的 DROIDEX 和 agent 需要各自维持运行。 [Tailscale Unattended](https://tailscale.com/docs/how-to/run-unattended)

| 方案 | 授权与体验 | 粗估 |
| --- | --- | --- |
| 保留 A 点准，在 Mac 显示「等待 Windows 审批」 | 低风险基线。需要时由用户到 A 上操作；若已有并明确获准使用的远程桌面，可在 Windows 原界面点准。适合偶发审批，仍依赖 A 有可用交互桌面。 | 0.5–1 人日加等待状态与验收，现有系统远程桌面部署另算 |
| **让指定 Mac 对指定会话一次性审批** | 最适合经常在 Mac 操作。A 先显式授予某台 B `approveOnce`；B 看见足够的审批内容，可允许一次或拒绝。A 每次按设备、会话、未过期 `requestId`、当前轮次/版本和权限种类校验，并记操作者和结果。默认没有该权限，撤销立即生效。凭据、永久免费批准、改自治、对外发布和高影响审批保留 A 本机完成。 | 4–7 人日，含窄协议、Mac UI、审计、并发/撤销和双机测试 |
| Windows 预授权少数固定动作 | A 管理者预先批准限定项目、路径、动作类别和期限，按默认拒绝执行，超出范围仍暂停。适合固定项目批量工作。用 `high` / `bypass` 一开到底会扩大本机 agent 权限，应避免。 | 5–9 人日，含规则、审批边界、日志和双机测试 |

人日是基于已有会话和 Remote 代码的工程估算，排除 Windows 版本开发、安装包发布和操作系统后台服务改造。建议先沿用 A 本机审批并在 B 展示等待原因；若日常审批频繁，再决定是否开放按设备与会话限定的一次性 Mac 审批。普通发送权限应独立于这个选择。

## 复测与产品验收

- 从项目库取得探针或在仓库执行 `node tasks/T186/build-secure.mjs`。把打包后的 `secure-host.mjs` 与 `client.html`、`client.js` 放入 Windows 专用临时目录，用已装的 Node 运行。真机夹具把一次性邀请摘要和有效期写入临时目录，Windows 在该进程内生成主机身份，Mac 通过受控通道获取其指纹。在 Mac 用 `secure-main.cjs` 载入打包后的 `secure-client.mjs`，由主进程连 WebSocket。探针用合成内容，临时目录和配置都按实测结束流程回收。
- 用 `tailscale serve status` 和 `tailscale funnel status` 保存初始状态，确认测试端口空闲。在 Windows 管理员控制台给回环后端临时加 Serve HTTP。结束时仅关闭本次端口并回读两种状态。默认走 HTTP。TCP 转发可作为故障诊断路径，本次无需启用。 [Serve 参数和关闭](https://tailscale.com/docs/reference/tailscale-cli/serve)

```powershell
tailscale serve --bg --http=4154 http://127.0.0.1:4150
tailscale serve --http=4154 off
```

- 产品上线前在真实 Windows DROIDEX 与 Mac DROIDEX 中复跑 Workspaces、从历史继续、窗口关闭与长连。经另行授权后验证实际睡眠、锁屏、重启、登录前后的运行端，以及非 Tailnet 公网侧和其他 Tailnet 成员的访问对照。Windows DROIDEX 应单独处理系统保留端口、Serve 端口冲突和 Windows 登录会话生命周期。
- 浏览器 Remote 继续使用现有 HTTPS 与 relay。若后续选配 Tailnet HTTPS，另测 TLS、WSS、客户端协商与版本。之前的证书能力不足只影响这条可选入口。 [Tailscale HTTPS 证书](https://tailscale.com/docs/how-to/set-up-https-certificates)

## 本机复跑

从本报告基线或含本探针的分支运行以下命令。根锁与 sidecar 锁各自安装，复用依赖提供的 Electron/Playwright。Node 端口监听在当前工具沙箱需要批准。

```sh
HUSKY=0 PLAYWRIGHT_SKIP_BROWSER_GC=1 npm ci --no-audit --no-fund
PLAYWRIGHT_SKIP_BROWSER_GC=1 npm ci --prefix sidecar --no-audit --no-fund
npm --prefix sidecar run build
node --import tsx tasks/T186/local.mjs
```

# 验证两台电脑能连通

**Mac 能通过 SSH 到达 Windows，DROIDEX 需要的 Tailscale Serve HTTPS/WSS 入口还未建立。** 两机 Tailscale 都在线，Windows 的 MagicDNS 已开启，但 Tailscale 状态返回空的 HTTPS 证书域名列表。Serve 启动等待超时，状态检查没有发现测试监听。Windows 的探针已停止，专用临时目录已删除，Serve 和 Funnel 的文本及 JSON 回读与测试前一致。

**使用方式**：Windows A 安装 DROIDEX，持有项目文件、会话、agent 和审批。Mac B 继续用桌面 DROIDEX，已分享的会话出现在 Workspaces，可读历史和发文字。Windows 安装包与项目迁移由另一项任务处理。

## Windows 与 Mac 真机验证

| 项目 | 本次结果 |
| --- | --- |
| Mac 到 Windows 基础连通 | 已通过。按授权用 SSH 连接 Windows 的 WSL 入口，再调用 Windows 原生 PowerShell、Tailscale 1.106.6 和 Node 24.18.0。Mac 的 Tailscale 1.106.4 在沙箱外只读确认运行且在线。 |
| Windows 原生回环后端 | 已通过。用既有 Node 运行本地打包的合成探针，Windows 侧确认只有探针进程持有 IPv4 回环监听，本机 HTTP 返回 200。并发绑定同一后端端口返回 `EADDRINUSE`。Windows 无新增软件安装。 |
| Tailnet HTTPS 前提 | 未满足。Windows 的 `tailscale status --json` 显示 MagicDNS 已启用，`CertDomains` 为空。Serve 启动等待超时，期间只读检查未发现测试 Serve 监听。Funnel 一直未启用。 |
| Windows 后端关停与回读 | 已通过。探针和本次 Serve 启动超时后留下的专用启动进程均已停止，临时目录和本地监听均已消失。测试前后的 Serve 和 Funnel 文本及 JSON 状态一致。 |
| Windows Serve 正向验收 | 未测。HTTPS/WSS 入口未出现，无法复验实际链路的一次配对、中文流式输出、三分钟长连、断线补播和发送去重、会话与设备撤销、后端停机时 Mac 的表现。 |
| LAN 与公网反向验收 | 未测。只确认 Windows 探针的监听只在回环，未从 Mac 对 Windows 的 LAN 地址发起反向验证。实际入口未建立，非 Tailnet 公网访问也留待验收。 |
| Windows 重启、睡眠与锁屏 | 未测。此次授权未包括这些系统操作。外层 Serve 测试端口占用也未测，已验证的是 Windows 里同一回环后端端口的占用行为。 |

**继续验收的前提**是 Tailnet 管理员打开 [Tailscale 管理后台的 DNS 页面](https://console.tailscale.com/admin/dns)，在 **HTTPS Certificates** 选择 **Enable HTTPS**，确认页面提示。这个选项由管理员操作。后续首次签发证书时，设备的完整域名会进入公开的 Certificate Transparency 日志。这个记录无法从公共日志删除。 [Tailscale HTTPS 证书说明](https://tailscale.com/docs/how-to/set-up-https-certificates)

### 「跨电脑配对和会话授权」可以开工的范围

- Windows 原生 Node 的回环入口已经实测，产品可以先实现 A 的配对、信任记录、会话 ACL 与设备撤销。把 HTTPS 入口准备状态和未满足的证书前提显示出来。
- 两个本机隔离实例已经验证 A 批准配对、B 列表裁剪、未分享会话拒写、在线撤销和旧凭据拒绝。Mac 可据此接 Workspaces 和文字入口。B 仅持有看/发能力，运行和审批仍在 A。
- 可并行实现按消息 ID 的回执登记与授权流的游标恢复。本机实测分别覆盖丢回执去重和丢事件补读。产品需要补齐 sidecar 收件与队列的事务边界，真实 WSS 稳定性与网络隔离仍是双机验收项。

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

独立的 `wire-only.mjs` 也在本机另外起进程验证。结束后以同一目录启动，历史片段、设备凭据和旧回执都能恢复；心跳、取消分享和撤销通过。它使用合成运行端，Windows 原生运行仍待实测。两种探针都没有接入真实 Tailnet、产品 Remote relay、真实模型或用户会话。网关 JSON 状态只够做一次性实验，进程退出时正在生成的回复和待审批不会恢复。

## 首版复用和新增接口

基线为 `b42c95d7fc1701ad001de06b2f8b7e6951e7b870`。以下 Remote 核心路径与前置调研固定提交相比无差异。

| 部位 | 可复用 | 需要补齐 |
| --- | --- | --- |
| Mac DROIDEX | Workspaces、聊天历史和文本渲染、输入框、加载与重连提示。参考浏览器 Remote 的 socket 生命周期和通道适配。 | Mac 同时保存本机会话与远程会话，两者用来源区分。远程 key 用 `(hostId, appSessionId)`；Windows cwd 不进入 Mac 文件选择器、Git、终端或本地运行路由。 |
| Windows DROIDEX | A 的 sidecar、会话历史与 timeline、bridge 批次/快照恢复、本机审批。借鉴 Remote 的信任保存和主动踢掉 peer 的生命周期。 | Windows loopback HTTPS 代理后端、设备邀请/批准/撤销、每会话分享授权、最小 DTO、具备持久接收回执的发文字入口。服务由 A 跟随用户/应用生命周期维护。 |
| 当前浏览器 Remote | 事件恢复、背压、连接生命周期和审批前状态展示经验。 | 现有连接以 Cloudflare handle 为入口，`PeerSession` 会把已配对客户端直接接到完整本机 bridge，另有 Desktop IPC 和终端能力。首版开放单独的窄接口。 |
| 状态恢复 | 产品 bridge 已有 generation/seq、环形补播和超界快照；现有 `session.send.requestId` 可把失败回传给发送方。 | 现有 bridge 的全量批次含其他会话和审批，输出必须按授权投影。产品层要登记 B 的发送，给出正向结果并支持幂等重试。 |

源码入口见 [Workspaces](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/src/components/SidebarWorkspaceList.tsx#L238)、[Remote 浏览器启动](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/remote-web/src/remoteEntry.tsx#L45)、[Remote 地址](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/remote-web/src/remoteConnection.ts#L592)、[现有 bridge 转发](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/remote/peerSession.ts#L83)、[现有设备撤销](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/remote/host.ts#L767)、[bridge 快照和补播](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/bridgeServer.ts#L274)、[发送命令](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/packages/protocol/src/commands.ts#L129) 和 [审批处理](https://github.com/Software0802/DROIDEX/blob/b42c95d7fc1701ad001de06b2f8b7e6951e7b870/sidecar/src/SessionInteractions.ts#L203)。

### 建议的协议

1. **连接与设备。** A 仅监听 `127.0.0.1`，Serve 对 Tailnet 提供 HTTPS/WSS。握手带协议版本与客户端能力。A 生成短期、单次邀请并由本机批准，B 获得绑定这台 A 的设备凭据。先通过 TLS 和 Tailnet 访问规则，再由 DROIDEX 给设备与会话授权。Serve 的登录名可作辅助审计，同一账号的多台电脑共享登录名，仍需逐设备的 DROIDEX 凭据。短期凭据用 TLS 连接内消息传输，避开 URL 查询参数。浏览器来路校验只作为附加控制。现有探针只模拟一次人工批准和持久化凭据摘要，产品还需邀请到期、凭据轮换、限速和系统密钥存储。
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

## 启用 HTTPS 后的双机复测

等 Tailnet 管理员启用 HTTPS 后，再安排 Windows 和 Mac 复测。两机要在线并加入同一 Tailnet，A 的 Windows Tailscale 管理控制台可用，管理员已允许 MagicDNS 和 HTTPS，访问策略放行 Mac 到 Windows 的测试 TCP 端口。A 上可复用已验证的 Node.js 24，测试入口只监听 `127.0.0.1:4150`。首轮验证传输可只跑合成 `wire-only.mjs` 和 Mac 上的浏览器探针。等 Windows DROIDEX 可用后，必须用 Windows A 与 Mac DROIDEX B 再走一遍产品链路。 [Windows 安装](https://tailscale.com/docs/install/windows) · [Serve 命令](https://tailscale.com/docs/reference/tailscale-cli/serve) · [MagicDNS](https://tailscale.com/docs/features/magicdns) · [HTTPS 证书](https://tailscale.com/docs/how-to/set-up-https-certificates)

1. **Windows A 启动本地测试入口。** 解压探针到独立目录，用 Node.js 22 或更新版本执行以下命令。仅允许复用现有依赖时，在开发机把 `ws` 随探针打包，再上传打包后的探针和浏览器资产到 Windows。下方的 npm 命令供允许安装测试依赖的独立环境使用。将状态父目录设为当前测试目录，将 FQDN 换成 A 的实际 Tailnet 域名。探针只使用合成会话与指定的测试目录。另开管理员 PowerShell。先查看 Serve 与 Funnel 状态，确认测试端口、路径和 Funnel 都没有冲突。保留既有配置。路径形式的挂载与后端请求路径应一起核对；本次使用独立端口的根挂载。

   在探针目录的普通 PowerShell 中运行：

   ```powershell
   npm install --no-save --no-package-lock --ignore-scripts ws@8.23.4
   node .\wire-only.mjs --origin https://A_NAME.TAILNET.ts.net:4154 --state-parent .
   ```

   从第二个 PowerShell 查看本地入口：

   ```powershell
   curl.exe --fail http://127.0.0.1:4150/cross-pc-probe
   ```

   在管理员 PowerShell 中运行：

   ```powershell
   tailscale status
   tailscale serve status
   tailscale funnel status
   tailscale serve --bg --https=4154 http://127.0.0.1:4150
   tailscale serve status
   tailscale funnel status
   ```

2. **Mac B 测真实传输。** `tailscale status` 确认对端、记录两端版本；在终端对 A 的域名进行 HTTPS 验证，再用浏览器打开 `https://A_NAME.TAILNET.ts.net:4154/cross-pc-probe`，在 Network → WS 记录协商协议、握手、事件及关闭码。Mac 请求配对后，Windows 控制台输入 `approve <页面显示的请求 ID>`。B 发普通合成文本并看到三个片段，再发 `probe approval`，确认 A 允许前会停住且 B 无该操作。保持同一 WSS 至少 3 分钟，核对每 5 秒心跳；再在另一个仍可连 Tailnet 的网络重测。若 HTTPS 可达但 WSS 有问题，记录 ALPN、客户端/Tailscale 版本、是否自动重连；用明确 HTTP/1.1 upgrade 的诊断客户端区分协议协商。上游已有 HTTP/2 WebSocket 和定期掉线报告，是否命中由实机来判定。 [Tailscale WSS 协商报告](https://github.com/tailscale/tailscale/issues/20882) · [Tailscale WSS 掉线报告](https://github.com/tailscale/tailscale/issues/18827)
3. **真机恢复和隔离。** 逐项记录两端状态、耗时、WSS 关闭码、Tailnet/TLS 恢复时间、是否要重新配对及 A 执行次数。测试 B 断网再连及丢回执后重试，A 锁屏、实际睡眠和唤醒，Windows 重启后登录前与登录后，Tailscale 重启与探针重启，后端端口冲突与试验 Serve 端口占用，结束探针、关闭试验 Serve、应用取消分享及撤销设备。持久化状态目录复用时，独立探针可验证已完成历史、凭据和回执恢复；跨重启未完的真实任务需产品复验。对照组用已退出 Tailnet 的另一条网络试 A 的私网/LAN 地址和公网入口，用同一 LAN 的非 Tailnet 客户端试 A 的 LAN IP 两个端口，并用未授权 Tailnet 设备试 Serve。普通 LAN 和公网均应到不了测试入口；只看到公网 DNS 解析或证书名称并不代表端口可访问。全过程确认 Funnel 未开放测试端口。 [Serve 与访问策略](https://tailscale.com/docs/features/tailscale-serve) · [Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)
4. **结束。** 在 A 控制台输入 `quit`，远端确认不可用。管理员只关闭本次配置的监听 `tailscale serve --https=4154 off`，然后回读 Serve/Funnel 状态，与测试前比较。若需要从未登录状态挂起服务，另行安排授权，分别验证 Unattended、A 运行端、Windows 登录和密钥可用。 [Serve 关闭与持久模式](https://tailscale.com/docs/reference/tailscale-cli/serve)

| 真机情况 | 预期及记录项 |
| --- | --- |
| Windows 进睡眠、唤醒 | 实际睡眠期间 B 应报告离线，唤醒后测 Tailnet、TLS、WSS 各自恢复时间。观察休眠前已接收消息是否重发。 |
| Windows 重启、退出登录 | `--bg` 保存 Serve 配置，后端是否随登录或以服务启动要单独验证。分别记录重启后登录前和登录后 B 看到的状态。 |
| 端口占用、关应用、停 Serve | 后端启动失败时提示原始绑定错误。后端关闭后 HTTP/WSS 不可用，Serve 规则可能仍在；关闭测试 Serve 规则后入口也应关闭。 |
| 非 Tailnet LAN、公网、无授权的 Tailnet 设备 | 测试端口不可用，记录发起设备与路径。取证避免记录账户邮箱、设备凭据或真实会话内容。 |

## 本机复跑

从本报告基线或含本探针的分支运行以下命令。根锁与 sidecar 锁各自安装，复用依赖提供的 Electron/Playwright。Node 端口监听在当前工具沙箱需要批准。

```sh
HUSKY=0 PLAYWRIGHT_SKIP_BROWSER_GC=1 npm ci --no-audit --no-fund
PLAYWRIGHT_SKIP_BROWSER_GC=1 npm ci --prefix sidecar --no-audit --no-fund
npm --prefix sidecar run build
node --import tsx tasks/T186/local.mjs
```

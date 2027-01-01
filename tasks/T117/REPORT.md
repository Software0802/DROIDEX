# Project 能不能用上 Design

代码版本：fork 的 `integration/droiedx` `2e0e9b045`，下面的行号都指这个版本。只读代码和两份设计包，没有启动任何会话，没有读 Design 聊天记录。

## 结论

**现在不能：Project 的负责人和成员都启动不了 Design 会话。** 成员手里有画布工具，能画，但拿不到 Design 的那套工作要求，流程里也没有“先给你看、你改、你点头，再写代码”这一步；你停在 Project 页面时，它多半还看不到自己画出来的图。差别主要在做法上。没有找到证据说明 Design 用了更强的模型：代码里没有 Design 专用的默认模型或强度。

改法不大：让负责人能派一个“出稿成员”，它就是普通成员加上 Design 的工作要求和一张画布。你在 Design 里看它、改它、点头，之后实装任务才开工。

## 一、Design 会话和 Project 成员差在哪（查实）

### Design 会话怎么启动

- 界面：切到 Design 发第一句话。草稿带 `canvas: { canvasId: null }`（`src/features/tabs/tabStrip.ts:187`），发送时建画布（`src/features/canvas/canvasChatIntent.ts:4-12`）。
- sidecar：只要命令带 `canvas`，这个会话就是 Design（`sidecar/src/SessionLifecycle.ts:766`）。
- Bot 也能启动：`design_start`（`sidecar/src/bot/botMcpServer.ts:454`、`sidecar/src/bot/userChats.ts:182-200`）。

### 逐项对比

| 项目 | Design 会话 | Project 成员 |
| --- | --- | --- |
| 提示词 | 整套 Design 要求（`canvas/designSessionGuidance.ts:2-18`），画布服务器另带一份（`canvas/canvasMcpServer.ts:26-34`） | 只有成员守则：认领任务、汇报、审批（`sessionGuidance.ts:23-24,81-89`）。会话固定是 `chat`（`projects/sessions.ts:206`），画布说明为空（`canvasMcpServer.ts:30`） |
| 成品标准 | 要求每屏像要发布的成品：有层次、真实数据和文案、可缩放、不许占位字（`designSessionGuidance.ts:15`）；复杂度、代码整洁要求（`:9`） | 提示词里没有任何界面要求 |
| 设计规范 | 先读项目的组件、布局、token 再画（`:7`）；第一次 `canvas_read` 附带所选设计系统的摘要（`canvas/canvasMcpBoardTools.ts:30,36`）；默认 Auto | 仓库的 `AGENTS.md` 要求读 `docs/design-system/`、在运行的应用里看明暗两套。那是通用仓库说明，不是出稿要求 |
| 参考 | 图片、画布上的草图/箭头/便签（`:16`）、指着某个元素改（`:5`）、固定某几张稿 | 只有任务说明和成员自己打开的文件 |
| 画布 | 一开始就有，Canvas 开关关掉也保留（`chatMcpServers.ts:32`） | 有画布工具（`SessionToolServers.ts:222-240`），但没有预建画布；Canvas 开关关掉就没有 |
| 其他工具 | 编码工具、浏览器、电脑操作、Library；没有会话管理工具（`SessionToolServers.ts:154`） | 编码工具、浏览器、电脑操作、Project 工具；没有 Library 服务器 |
| 记忆 | 带你的 Library 记忆 | 不带，改用 Project 自己的说明（`SessionLifecycle.ts:802-813`） |
| 模型和强度 | 跟输入框里当前选的一样（`src/components/PromptInput.tsx:1080-1092`），没有 Design 专用默认 | 派工按工作类型挑模型（`projects/dispatchRouting.ts:144` 起），没指定时强度 high（`projects/sessions.ts:321-330`） |
| 自主级别 | 至少 high（`src/components/composer/draftSessionAutonomy.ts:14`） | Claude 是 high，其他 medium（`projects/ProjectRuntime.ts:2551`） |
| 看图再改 | 要求写完看构建结果，回复前用 `canvas_view` 看图（`designSessionGuidance.ts:4`） | 没有这个要求 |

有两样是工具自带的，成员用画布时同样会得到：设计系统摘要、构建时的代码质量提示（`canvas/compilerWorker.ts:126`）。其余都只写在 Design 提示词里。

### 成员为什么多半看不到自己的图

1. `canvas_view` 要有窗口正开着这张画布（`canvas/canvasCaptures.ts:63-64`），并由画布面板渲染出预览（`src/features/canvas/captureCanvasImage.ts:257-272`）。
2. Project 页面是整页视图，右侧画布面板不显示（`src/App.tsx:424-433`）。

所以推断：你停在 Project 页面时，成员的 `canvas_view` 和 `canvas_export` 会失败。成员详情里的画布卡片也会订阅画布（`src/features/canvas/CanvasArtifactCard.tsx:188`），但它不是画板，拍不了图。没有实测。Design 会话同样需要画板开着（`docs/architecture.md` 的 Canvas agent tools 一节），只是你在看稿时它本来就开着。

### 最可能造成质量差别的几样（推断，按把握排序）

1. **你看过、改过才定稿。** 两份 `HANDOFF.md` 都写着“设计已由用户确认，仓库代码还没有改动”。成员那两版是直接改代码交给你看。
2. **出稿要求。** “每屏都是成品、真实内容、先读现有组件”这些，成员一条也没拿到。
3. **看图再改。** Design 写完会看渲染结果；成员没有这个要求，用画布时多半还看不到。
4. **题目不同。** 在画布上画独立的稿，比在现有代码上边改边设计自由。这是一般经验，代码证明不了。

记忆和模型也不同，但证据不足以说它们是原因。代码只能证明两边拿到的东西不一样，不能证明哪一样决定了好坏。

### 你的两份设计包里有什么（查实）

- `HANDOFF.md`：做什么和不做什么、逐屏说明、对应的现有代码、现有缺陷、不能出错的地方、要你定的问题、没验证的部分。
- 明暗两套可点击的 `preview-*.html`、PNG 截图、React 源码 `source/`。
- 源码从 `@droidex/design-system` 引组件、用 `--ds-*` token（Project 稿 36 处引入，多 Bot 稿 22 处），即画布的设计系统。用的是哪一套没有查。

`preview-*.html` 里带画布预览的运行脚本（`__droidexCanvasRenderState`，出自 `canvas/designBundle.ts`），所以它来自画布的构建结果。没找到一键生成这套包的功能：界面上的“导出到项目”写的是源码、设计系统和构建脚本（`canvas/canvasExport.ts:99` 起），“导出图片”只出 PNG/SVG。推断这个包是 Design 里的 agent 按要求整理的，具体怎么做的没查实。

## 二、Project 现在能不能启动或使用 Design

| 问题 | 答案 |
| --- | --- |
| 负责人启动 Design 会话 | 不能。只有 Project 工具（`SessionToolServers.ts:217-220`），Claude 负责人连内置工具都没有（`providers/claude/claudeOptions.ts:229-231`） |
| 成员启动 Design 会话 | 不能。没有会话工具 |
| 成员用画布画 | 能。本次做调查的成员，工具列表里就有 `droidex-canvas` |
| 负责人看图 | Claude 负责人不能：没有内置工具，`library_search` 只给标题和摘要（`projects/leadTools.ts:1073` 起）。别家负责人没查实 |
| 画布稿进 Library | 会，自动记为 `design` 类型并归属该 Project（`sidecar/src/index.ts:623-640`）。但只有画布有窗口开着时才即时记录（`canvas/canvasBridge.ts:72`），否则等下次启动回填 |
| 画布稿传给实装任务 | 不会。`design` 记录没有文件（`library/LibraryService.ts:1584,2869`），也没记是哪个会话做的，任务接力只带“该成员自己存的 Library 文件”（`projects/leadTools.ts:805-815`）。成员也没有查 Library 的工具（`projects/projectMcpPolicy.ts:40-49`） |
| 成员主动存稿 | 能存图片和文档（`library_add`），不能存 `design` 类型（`projects/projectInputs.ts:6`） |
| 你自己开的 Design 会话归不归 Project | 不归。它不是 Project 成员（`projects/ProjectService.ts:1026-1031`） |

## 三、最小改法

### 流程

截图有一条硬限制，流程要绕着它走：成员只有在你开着它的画板时才能看图和导出。

1. 负责人遇到界面类任务，先派“出稿成员”（`plan` 步骤，带画布）。
2. 它按 Design 要求画稿，汇报 `needs input`，不报 done（报 done 的成员收不到消息，`src/features/projects/WorkerDetail.tsx:124-131`）。**首稿多半是盲画**：它开工时没人开着画板，只有构建诊断，看不到渲染图。
3. 负责人用现有的 `ask_user` 请你看稿。你从成员详情点“打开设计稿”，画板打开后它才能 `canvas_view` 自查。你在画布上指着改，直接跟它对话。
4. 你点头后**先别关画板**，让它导出：每屏的 PNG 和 `HANDOFF.md`（文案、状态、尺寸、源码），用 `library_add` 存下，再报 done。`canvas_export` 没有明暗参数（`canvas/canvasMcpSchemas.ts:190-205`），要明暗两套就让它明、暗各画一张稿，能否这样固定明暗要在验收第 1 项里试。
5. 实装任务以出稿任务为 `basis`。现有接力会把这些文件的路径写进它的说明（`leadTools.ts:805-828`）。没点头之前出稿任务不结案，实装任务排队。
6. 实装后，成员在隔离实例里用 Playwright 按同样的屏、同样宽度截明暗图，和稿子并排存进 Library；另一家的审查成员逐屏比对，差异列清楚。最后给你看并排图。

第 5 步的“没点头不开工”靠负责人守则，不是代码硬拦。要硬拦得另加门禁，先不做。无人值守时第 3 步照样要等你。

### 改哪些文件

| 文件 | 改什么 |
| --- | --- |
| `sidecar/src/projects/leadTools.ts` | `start_agent` 加可选 `design: true`（只用于新的 `plan` 成员）；排队的启动也带上它 |
| `sidecar/src/projects/types.ts`、`projectStore.ts` | 排队记录里加这个可选字段，老记录照样能打开 |
| `sidecar/src/projects/ProjectRuntime.ts`（约 2540 行） | 开成员时传 `canvas: { canvasId: null, mutationId, name: 任务名 }`。`ProjectLaunch` 本来就收这个字段（`sessions.ts:41-51`），传了就按 Design 会话处理 |
| `sidecar/src/sessionGuidance.ts` | 现在成员守则会盖掉 Design 要求（`:23-24`）。改为出稿成员两份都给，另加一小段说清冲突处：结论用 `report` 交；点头前只画不写代码；点头后才导出 |
| `sidecar/src/providers/droid/DroidProvider.ts` | 核对 `:72` 和 `:156`，新建和恢复要给同一份说明 |
| `sidecar/src/projects/workSteps.ts`、`sessionGuidance.ts` 负责人守则 | 写明哪些算界面类、出稿、确认、实装、对比 |
| `src/features/projects/WorkerDetail.tsx` | 加“打开设计稿”按钮：用现有的 `canvas.attachment(appSessionId)`（`features/canvas/client.ts:112`）查画布，复用 `useOpenCanvas.ts:44` 的 `showCanvasInChat` |
| `docs/projects.md`、`docs/architecture.md` | 跟着更新 |

复用：画布、Design 提示词、`ask_user`、`basis` 接力、Library、审查成员。按现在读到的代码，不用改协议，也不加新的工作类型和设计存储。开成员时建画布并挂到会话上是现成的（`canvas/canvasSessionCreate.ts`）。

### 没选的做法

- **只在派工说明里叫成员“先用画布画”。** 不用改代码，但它拿不到出稿要求。
- **让负责人像 Bot 那样开一个你自己的 Design 会话。** 那个会话不属于 Project，负责人跟不了它（`sidebar/SidebarSessions.ts:566` 只放行 Bot），稿子也接力不到实装任务，要改的更多。

### 验收

1. **先验最没把握的一点**：在隔离实例里，从成员详情打开设计稿，画布能开、能指着元素改、消息进到这个成员、成员 `canvas_view` 和导出拿得到图，明暗两张稿能各自导出。打开这步不通，就改走“你自己的 Design 会话”那条路。
2. 出稿成员拿到两份说明并有画布；应用重启后仍是。普通成员和老 Project 不变。
3. 排队启动的出稿成员，轮到时仍带画布。
4. 没点头时实装任务一直排队；点头后它的说明里有稿子文件路径。
5. 拿一个小界面任务走完全程，你看并排图判断。这步要花订阅额度，需要你同意。

建议只提交一个测试：带 `design` 的启动（含排队和恢复）拿到两份说明和画布。

## 要你定的

1. **哪些任务必须先出稿？** 建议：新界面、改版、涉及多屏的必须；改一句文案、挪一个按钮、修样式 bug 不用。代价：必须出稿的任务会多等你一次。
2. **出稿成员用什么模型？** 建议：你在项目里指定一个常用于 Design 的模型；不指定就照现在的派工自动挑。
3. **画 DROIDEX 自己的界面，固定用仓库现有组件和内置 DROIDEX 设计系统吗？** 建议：改现有界面时固定用；让它探索新方向时放开。

## 未查实

- 你那两次 Design 用的哪个模型、改了几轮、给了什么参考（按要求没读聊天记录）。
- 成员被否的两版界面具体怎么做的、用的什么模型、看没看过运行效果。
- `canvas_view` 在 Project 成员里是否真的失败，第三节第 3 步的打开入口是否可行，画稿能否固定明暗。只读了代码。
- `AGENTS.md` 在各家 agent 里是否都会自动载入。本次 Claude 成员看得到它，但 `sessionGuidance.ts:103` 的注释说 Claude Code 不读。

reproduced: yes

# 复现设计稿打开黑屏

## 临时办法 · 已实测批准续聊稿

1. 退出并重新打开 preview.11。启动后等约 **40 秒**，期间先别开语音交流设计稿。
2. 直接进入「跨电脑续聊设计稿」任务，点 **Open design**。看到画布和帧后，回到该任务详情点 **Approve design**。
3. 等任务详情显示 **You approved it now**。隔离实测从点击批准到完成约 26 秒，保存了 **44 张 PNG 和 1 份源文件文档**。

实测在同一 Project 同时保留了完整的 50 帧语音稿和 44 帧续聊稿，以及两份稿的原构建缓存。启动阶段出现了桥接断线和请求堆积。约 38 秒时重新从任务发出续聊稿订阅，收到了 7,031,200 字节的快照。这条临时办法已在续聊稿的库中源文件子集上跑通，用户机器的准确快照大小和任务状态未经读取。语音稿自身的 50 帧首份快照仍然超限。另一次隔离试验在保留源文件和修订的前提下，仅重新生成语音稿的派生预览缓存，续聊稿也成功批准并归档了 44 张 PNG。优先采用上述纯界面步骤。

[44 帧续聊稿批准成功的隔离截图](remote-44-approved.png)

## 已确认的原因

用 preview.11 对应提交 1ec642ddd 的产品源码和锁定的 Electron 45.8.2，在隐藏的 macOS Electron 实例重建项目库语音稿的 50 帧。构建完成后重启同一隔离配置，从项目任务点击 **Open design**。左侧显示合成会话，右侧一直是 **Loading this canvas…**，无报错或重试。深色另一次打开后约 42 秒仍然转圈。Electron 主渲染进程和 sidecar 均未退出。

1. 首份 canvas.snapshot 包含全部 50 帧及各帧构建的 elements 和 outline。这两类数据合计 11,487,550 字节，快照事件为 11,546,831 字节，编码后的批次为 **11,546,964 字节**。见 [canvasBridge.ts](../../sidecar/src/canvas/canvasBridge.ts)、[canvasProjection.ts](../../sidecar/src/canvas/canvasProjection.ts) 和 [canvasBuildCache.ts](../../sidecar/src/canvas/canvasBuildCache.ts)。
2. 发送前，bridgeServer 将已缓冲字节与拟发批次的字节相加。达到 **8 MiB（8,388,608 字节）** 时，它直接终止 WebSocket。这个批次独自就超限，客户端收到关闭码 **1006**，收不到快照。重连再次订阅会触发同一失败。见 [bridgeServer.ts](../../sidecar/src/bridgeServer.ts) 的 sendBatch 和 disconnectIfBackpressured。
3. Canvas 订阅的等待项在 30 秒后超时。失败仅写入控制台，界面持续显示加载状态。快速重连还会积累未结的等待项，实测出现 “Wait for the current Canvas requests to finish.”。见 [client.ts](../../src/features/canvas/client.ts) 的 subscribeCanvas、request 和 reportLostSnapshot，以及 [CanvasWorkspace.tsx](../../src/features/canvas/CanvasWorkspace.tsx) 的加载状态。

## 复现与对照

先测合成的 50、40、4 帧原型。每组有深浅两版、帧内运行的模拟通话按钮。三份都打开并报告了已渲染的预览。合成 50 帧首份快照为 303,078 字节。保存为 working 后冷启动的合成任务实际被产品转为暂停，并显示 “The previous Codex chat could not reopen as a Project worker.”，画布仍能打开。已结束的任务也能打开。另一个仍可找到但未附着画布的合成会话，也能从任务入口打开显式指定的 50 帧画布。缺失会话时显示 “Conversation unavailable”。

随后以项目库提供的 50 个语音帧当前源文件回放。第一次打开时首份快照只有 20,287 字节，包含 2 个 building 和 48 个 pending。界面随后收到 50 个逐帧 ready 更新，预览能够渲染。关闭并重启同一隔离配置后，50 个已就绪的构建进入同一首份快照，稳定复现转圈。这个重启对照保持画布和源修订相同。测试使用合成会话和本地 Canvas turn，未连接真实 Codex 服务或回放用户原会话的升级过程。

| 画布 | 帧数 | 批次字节数 | 实测 |
| --- | ---: | ---: | --- |
| 语音稿同源子集 | 4 | 924,042 | 桥接收到快照 |
| 语音稿同源子集 | 36 | 8,313,865 | 画布显示 |
| 语音稿同源子集 | 37 | 8,544,796 | 画布转圈，桥接复测关闭码 1006 |
| 语音稿同源子集 | 40 | 9,237,593 | 桥接复测关闭码 1006 |
| 语音稿全部源文件 | 50 | 11,546,964 | 深浅模式都转圈，重启前后对照已确认 |
| 续聊稿 20 组源文件 | 40 | 6,572,405 | 画布显示 |
| 续聊稿 22 组源文件 | 44 | 7,031,333 | 与 50 帧语音稿同项目，按临时步骤打开并批准 |
| 续聊稿全部已保存源文件 | 50 | 7,991,090 | 单独回放时画布显示 |

数字来自以原实现独立编码的批次。线上序号、同批事件和已有缓冲可改变发送前的总字节数。项目库有 50 个续聊帧的源文件，40 帧回放从中取 20 个深浅色组。用户本次报告的实际画布是 44 帧，成员空闲时也无法批准。项目库回放未包含用户当时的会话和订阅记录。被测桥接上限及 Canvas 取图逻辑也存在于语音审阅索引标注的来源提交 556c0e023，现有证据不足以判断最早受影响的预览版本。

## 为什么取图和批准也失败

canvas_read 从 sidecar 的画布存储读数据，可以列出 50 个就绪帧。canvas_view 请求 PNG 时，CanvasCaptures 要求至少一个当前订阅该画布的渲染页面。桥接断开会注销页面的订阅。实测先收到有效的 40 帧对照画布快照，再在同一页面连接订阅 50 帧语音稿，连接以 1006 关闭。随后调用任一画布的 canvas_view 都返回 capture_unavailable 和 **no DROIDEX window is showing it**。见 [canvasCaptures.ts](../../sidecar/src/canvas/canvasCaptures.ts) 和 [canvasWatches.ts](../../sidecar/src/canvas/canvasWatches.ts)。

**Approve design** 先保存每帧 PNG 和源文件档案，再记下获批的修订。后续任务等到这一记录才放行。审批和 canvas_view 共用 CanvasCaptures。待审批设计已有隐藏的 DesignCaptureHost，挂在运行中的 Electron 渲染页上。4 帧对照在未打开可见画布时实际取得了 4 张 PNG，并完成批准。语音 50 帧隔离试验中，任务详情按钮可点击，随后显示同一条红字，没有收到 PNG。失败发生在隐藏宿主的订阅随连接被清掉时。44 帧续聊稿的红字与这一缺失订阅状态吻合。共享连接能造成跨画布的同样失败，用户当时是哪份快照或连接事件触发仍需要桥接记录。见 [designTasks.ts](../../sidecar/src/projects/designTasks.ts)、[designStudio.ts](../../sidecar/src/canvas/designStudio.ts) 和 [DesignCaptures.tsx](../../src/features/projects/DesignCaptures.tsx)。

[语音 50 帧审批失败的隔离截图](voice-50-approval-error.png)

后台取图可使用现有隐藏宿主，只要它能成功订阅。ready 构建缓存保存 HTML 和构建元数据，批准需要的是将对应修订渲染成 PNG。要支持彻底没有窗口的批准，需要让受控的后台 Electron 渲染宿主按审阅修订生成 PNG，或在生成后保存按修订标识的可信 PNG，审批时校验修订再使用。直接归档缓存 HTML 会改变现有批准交付物。

已取消任务拥有独立的 task.cancelled 标记。任务详情仍渲染 DesignSection，而按钮仅检查设计尚未批准、项目未归档和画布存在。用取消态、包含 4 个已构建帧的合成任务实测，**Approve design** 仍可点击，sidecar 也错误地批准并存了四张 PNG。应在界面隐藏按钮，在 sidecar 拒绝已取消任务的批准，并在提交批准前重查取消状态以覆盖并发操作。保留从任务查看已有稿件。见 [TaskView.tsx](../../src/features/projects/TaskView.tsx)、[DesignSection.tsx](../../src/features/projects/DesignSection.tsx) 和 [designTasks.ts](../../sidecar/src/projects/designTasks.ts)。

## 最小修法与验收

把首份画布快照缩减到布局、修订、预览引用和构建摘要。让取图宿主也用这份小快照。选取、编辑和图层面板按指定帧与修订读取 elements 和 outline，保留桥接的原有背压保护。把首份快照失败接入已有的错误与重试界面。

验收时用已就绪且原快照过 8 MiB 的 50 帧源文件，重启并从任务进入。Playwright 的失败检查为 expect(page.getByTestId('canvas-board')).toBeVisible({ timeout: 8000 })，现版本超时且没有找到节点。修后验证 50 帧可见、首帧 canvas_view 返回 PNG，设计批准生成全部该版本的 PNG 及源文件档案，并且同项目的另一画布订阅不丢失。

[重启后左侧会话已显示、右侧仍在转圈](voice-50-after-restart.png) · [订阅、断线、快照字节数和审批回执](evidence.json)

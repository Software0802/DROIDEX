# 语音功能实装方案

- DROIDEX 以 fork 的 `integration/droiedx`（提交 `56ffb3efd`）为准，文中行号都指这一版。
- Infin 以 [infinitary-apps](https://github.com/infinitary-labs/infinitary-apps) 提交 `4bba6f4b7`（2026-12-30）为准，MIT 许可。路径都从它的仓库根目录算起。
- 本步只读：没有录音，没有触发麦克风授权，没有运行 Infin 的代码，也没有下载模型。凡是没实测的都写明“未实测”。

## 一、先看结论

| | 语音输入（说话变成文字） | 语音交流（像打电话一样对话） |
|---|---|---|
| Infin 有没有 | 有。全在本机识别，不要密钥，不花钱 | 有。用云端实时语音模型，要用户自己的订阅或密钥 |
| DROIDEX 现状 | 完全没有 | 已有，只限 Codex 聊天，用 ChatGPT 登录，不要密钥 |
| 建议 | 搬 Infin 的做法，所有聊天都能用 | 先补齐 Codex 这一路，再让其他聊天也能通话 |
| 费用 | 0 | Codex：占用现有套餐额度。其他聊天：看问题 2 的选择 |

分三块，依次做：

1. **语音输入：在任何聊天里说话变成文字**（建议先做）
2. **Codex 语音交流补齐**
3. **其他聊天也能通话**（做不做、怎么做，等问题 2 的答案）

## 二、需要你决定的两个问题

### 问题 1：语音输入用哪个识别模型？

两个都在本机运行，都不要钱、不要密钥。

| | A. Whisper large-v3-turbo（Infin 用的） | B. SenseVoice-Small |
|---|---|---|
| 你得到 | 约 99 种语言，英文更准，Infin 的识别代码可直接搬 | 公开测试里中文和中英混说的错字明显更少；下载小；不占显卡 |
| 你付出 | 下载约 1.6 GB，识别时多占约 2.5 GB 内存。中文错字更多，还可能输出繁体 | 只认中、英、日、韩、粤五种语言，英文略差。识别这一层不是 Infin 的代码，它的库也没在 DROIDEX 里试过；Infin 那套已在同类应用里用着 |
| 下载 | 1.61 GB | 239 MB |

**我的建议：B。** 我假定你主要说中文，常夹英文术语，这正是两者差距最大的地方（数字见第六节）。

**如果你不回答，就按 A 做。** “照 Infin 做”是已定的规矩，B 会在识别这一层偏离它，要你明确同意才用。录音、按键、状态提示两种选法都照搬 Infin。

### 问题 2：“语音交流”要覆盖哪些聊天？

这句话有两种理解：

- **只在 Codex 聊天里通话。** 例：在 Codex 聊天里点语音球，直接说“看看测试为什么挂了”。这现在就能用。
- **在任何聊天里都能通话。** 例：在 Claude Code 聊天里也能这样说，并听到它的回答。这现在做不到。

第二种又有两条路。已定的两条规矩在这里相冲突：“照 Infin 做”需要密钥，“优先不要密钥”就不能照 Infin。

| | A. 任何聊天，本机接力 | B. 任何聊天，照 Infin 用自己的密钥 | C. 只在 Codex 聊天 |
|---|---|---|---|
| 怎么工作 | 你说完停顿，本机识别成文字发给当前聊天，再把回复逐句念出来 | 云端语音模型直接和你说话，把要做的事转给当前聊天，做完再告诉你结果 | 沿用现有做法，只做第 2 块的补齐 |
| 你得到 | 免费，不要密钥，声音不离开电脑 | 应答快，语气自然，随时能插话 | 不用等第 3 块，也不多一套要维护的通话方式 |
| 你付出 | 像对讲机：要等聊天写出回复才有声音；系统嗓音不如云端自然 | 要申请密钥，声音发给服务商。Gemini 有免费档，但内容会用于改进 Google 产品；付费约每分钟 0.005 美元（你说）加 0.018 美元（它说） | Claude Code 等聊天不能通话，只能用语音输入 |

**我的建议：A。** 你没有把语音交流限定在 Codex，又要求优先不用付费和密钥的做法。不管选哪个，前两块都不变。你不回答，就先做前两块，第 3 块等着。

## 三、Infin 怎么做

### 语音输入

| 环节 | 做法 | 出处 |
|---|---|---|
| 入口和操作 | 默认按右 ⌥。轻点一下开始，再点结束；按住说话，松开结束（分界 250 毫秒）。Esc 放弃。只在自己的窗口有焦点时有效，没有麦克风按钮，靠输入框里的提示告诉用户 | `src/renderer/src/app/dictationKey.ts:8,62`、`src/shared/dictation.ts:8`、`docs/composer.md:439` 起 |
| 首次使用 | 先告诉用户要下载多大的模型，同意后才下载 | `src/renderer/src/app/voice.ts:128-145`、`src/renderer/src/app/VoiceNotice.tsx` |
| 录音 | 单声道，开回声消除、降噪、自动增益，保留按键前 300 毫秒，免得丢掉第一个字 | `src/renderer/src/voice/micRecorder.ts:27,62-76`、`captureWorklet.js` |
| 长时间说话 | 每段最多 120 秒，过 100 秒后在停顿处切开，边录边识别，最长 20 分钟 | `src/renderer/src/voice/recordingPieces.ts:7-26` |
| 识别 | 本机 Whisper large-v3-turbo，在单独的后台进程里用显卡运行，闲置 3 分钟退出 | `src/shared/voiceRecognizer.ts:16-33,339`、`src/main/voice/voiceHelper.ts:61`、`voiceHelperEntry.ts` |
| 语言 | 自动判断语言。它修过“中文被译成英文”的问题 | `src/shared/voiceRecognizer.ts:203-213` |
| 模型文件 | 从 Hugging Face 下载固定版本，先写临时名，完成后改名 | `src/main/voice/voiceModelService.ts:9-49,187-220` |
| 写进输入框 | 放在光标处，不自动发送 | `src/renderer/src/voice/voiceInput.ts:139-153` |
| 密钥 | 没有，不需要 | — |
| 断网 | 模型下载好后完全离线可用 | `voiceHelperEntry.ts:38-40` 直接禁止该进程联网 |

### 语音交流

| 环节 | 做法 | 出处 |
|---|---|---|
| 入口和操作 | 输入框为空时的电话按钮，或 ⌥⌘C。通话时输入框多一行：挂断、音量、时间、静音 | `docs/live-voice.md:170-195`、`src/renderer/src/design/voice/CallControls.tsx` |
| 首次使用 | 默认关闭。先选服务，看过说明（发什么、花多少钱），再打一次测试电话 | `docs/live-voice.md:74-88`、`src/shared/liveVoice.ts:418` |
| 录音 | 16 kHz 送出、24 kHz 播放，开回声消除；静音后补 1 秒空白 | `src/renderer/src/call/callAudio.ts:28,115-160,211-256` |
| 识别和朗读 | 都由云端实时语音模型完成。本机只用一个 2 MB 的小模型（Silero VAD）判断有没有人说话 | `src/core/call/voiceSession.ts`、`speechDetector.ts:18-61` |
| 办事 | 语音模型自己回答闲聊；要办事时调用 `work`，把用户原话交给主代理，做完再口头说结果 | `src/core/prompts/liveVoiceCall.ts:85-95` |
| 打断 | 服务商听到用户开口就通知应用，应用立刻停声 | `src/core/call/voiceSession.ts:512-514,888,1088` |
| 和语音输入抢麦克风 | 通话优先。通话时听写键改为静音开关 | `docs/composer.md:439` 起、`docs/live-voice/mute-key.md` |
| 服务 | Grok 订阅、Gemini 密钥、OpenAI 密钥、AWS 账号、OpenRouter 账号。明确不支持 Codex/ChatGPT 订阅 | `docs/live-voice.md:55-66,119`、`src/shared/liveVoice.ts:163` |
| 密钥放哪 | 应用自己的密钥库，只能写入，界面看不到原文。Gemini 每次通话换一次性凭证 | `src/core/call/liveVoiceKeys.ts:26-34`、`docs/live-voice.md:104` |
| 声音保存 | 只在内存里，不落盘 | `docs/live-voice.md:551` |

两种 Infin 都有，不必另找产品补缺。只有问题 2 选 A 时才需要第二个参照：[Open WebUI 的通话](https://docs.openwebui.com/features/voice/voice-mode)就是“识别、发给聊天、逐句朗读”。它的[许可](https://github.com/open-webui/open-webui/blob/main/LICENSE)附带品牌条款，所以只参照行为，不搬代码。

## 四、DROIDEX 现状

### 已有

- Codex 聊天的语音交流：输入框为空时，发送键的位置变成语音球。声音由界面直接连 OpenAI，用 Codex CLI 的 ChatGPT 登录。入口在 `src/components/PromptInput.tsx:1679-1805,2007-2040`，通话在 `src/features/voice/useVoiceSession.ts`，后台在 `sidecar/src/providers/codex/codexVoice.ts`。
- 静音、浮动小条、挑选声音、把说过的话存成聊天记录。
- 麦克风的系统权限声明（`assets/brand/entitlements.mac.plist`），以及只准自己的主窗口用麦克风（`electron/webContentsPolicy.cjs:71-123`）。

### 缺少

- 语音输入的全部环节。
- Codex 以外的语音交流。其他聊天会得到 “Voice is available on Codex chats only.”（`sidecar/src/providers/SessionVoice.ts:145`）。
- 麦克风被拒后的指引。现在只有一句 “DROIDEX could not use the microphone.”（`src/features/voice/useVoiceSession.ts:185`），不告诉用户去哪里打开。
- 通话断线后的“再打一次”。现在只提示断线（`useVoiceSession.ts:224`）。

### 要改

- **选声音对新版 Codex 不起作用。** DROIDEX 开始通话时会带上所选声音（`codexVoice.ts:169`）。Codex 0.170.0 还收这一项，[0.175.0](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/app-server-protocol/src/protocol/v2/realtime.rs) 起已删除，本机装的是 0.180.0。从源码看，多出来的这一项会被忽略，通话照常，只是选了没用（未实测）。
- 麦克风用途说明写着“只在语音对话时使用”（`electron-builder.config.cjs:175-176`），加入语音输入后就不准确了。`docs/deployment-observability.md:161` 同理。

## 五、推荐做法

### 语音输入

**用起来是这样：** 在任何聊天的输入框里按住右 ⌥ 说话，松开后文字出现在光标处，改好了自己发送。轻点一下可以免按住，再点一下结束，Esc 放弃。第一次用会先问是否下载模型。

- **照 Infin：** 不加麦克风按钮，靠输入框的提示和设置里的开关。这样也不和正在重做的侧边栏、对话区抢位置。
- **挂在哪里：** 输入框编辑器 `src/components/composer/ComposerEditor.tsx` 本来就是按需加载的，提示从这里挂上，录音和识别在第一次按键时才加载。`PromptInput.tsx` 不用动。机器人聊天的输入框用的是同一个编辑器，自动跟着有。
- **多个输入框同时在：** 分屏和机器人聊天会同时开着几个编辑器。整个窗口只装一个按键监听，每个编辑器只登记自己；文字进当前有焦点的那个。照 Infin 的 `dictationFields.ts`。
- **怎么插入：** 现有的 `ComposerHandle.insert()` 会当成用户亲手打的字，而同一接口的 `isTyped()` 已写明听写不算打字（`ComposerEditor.tsx:23-41`）。所以听写单独插入，不用 `insert()`。
- **设置存哪里：** 开关和按键存在主进程的小文件里，和 Infin 一样（`src/core/storage/computerDictation.ts`），不占首屏。
- **首屏预算：** JS 只余约 51 字节，CSS 上次实测余约 1.5 KB，而且按需加载的界面样式也算在 CSS 里。所以新界面只用已有组件和已有样式类。
- **识别进程：** 单独的后台进程，收音频、回文字，不联网、不写文件。DROIDEX 已有同样的启动方式（`electron/simulatorEngine.cjs:16-17`）。
- **比 Infin 多做的三处：**
  - 中文字之间不加空格。Infin 会在插入的文字前后补空格。
  - 过滤中文里常见的空白幻听句，如“谢谢观看”。Infin 的名单只有英文（`voiceInput.ts:99-117`）。
  - 模型下载后核对 SHA-256。Infin 只看文件是否为空。

### 语音交流：Codex 这一路

不重做，只补四处：麦克风被拒时给出“打开系统设置”；断线后可以再打一次；对不支持选声音的 Codex 版本隐藏该选项；通话时听写键变成静音键。

不加 ⌥⌘C 快捷键。快捷键表 `src/lib/shortcuts.ts` 在首屏里，加一条就会超预算。

### 语音交流：其他聊天（问题 2 选 A 时的轮廓）

- 录音和识别用第 1 块现成的，再加 Silero VAD 判断说完没有。
- 识别出的话作为普通消息发给当前聊天，权限和审批都不变。
- 回复按句朗读，只念正文，不念代码、思考和工具细节。
- 点一下就停止朗读。开口打断默认关闭，和 Open WebUI 一样，避免它被自己的声音打断。
- 朗读用 macOS 自带的中文声音，本机已装多种。
- 界面沿用现有的语音球和小条。

若选 B，就搬 Infin 的语音会话代码，再加一个存密钥的入口。具体设计等你选定后写进下一版。

### 能直接用的 Infin 代码

| 文件 | 用在 | 改动 |
|---|---|---|
| `src/renderer/src/voice/captureWorklet.js`、`micRecorder.ts`、`recordingPieces.ts`、`prepareClip.ts`、`pcm.worker.ts` | 录音 | 基本不改 |
| `src/renderer/src/voice/voiceController.ts`、`microphone.ts` | 顺序和麦克风归属 | 换掉调用识别的一行 |
| `src/renderer/src/voice/voiceInput.ts` | 写入文字 | 加中文规则 |
| `src/renderer/src/voice/dictationFields.ts` | 登记输入框，找出有焦点的那个 | 基本不改 |
| `src/renderer/src/app/dictationKey.ts`、`voice.ts`、`VoiceNotice.tsx` | 按键、流程、提示 | 逻辑照搬，状态和外观换成 DROIDEX 的 |
| `src/main/voice/voiceModelService.ts`、`voiceHelper.ts`、`micAccess.ts` | 下载、后台进程、权限状态 | 加校验，去掉显卡切换 |
| `src/shared/voiceRecognizer.ts`、`src/main/voice/voiceHelperEntry.ts`、`halfPrecisionProbe.ts`、`graphicsCard.ts` | Whisper 识别 | 只在问题 1 选 A 时用 |
| `src/renderer/src/call/callAudio.ts`、`src/core/call/speechDetector.ts` | 播放、判断说话 | 第 3 块用 |

DROIDEX 的主进程是 `.cjs`，搬来的主进程 TypeScript 用现有的 esbuild 步骤打包（先例：`tools/build-simulator-engine.mjs`）。

许可：仓库根目录的 `NOTICE` 已有 Infinitary 的 MIT 声明（来自 0.8.24），补上这次的文件和版本。选 SenseVoice 时另加两条：[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)（Apache-2.0）；SenseVoiceSmall 的作者和名称。后者用的是自定许可，[允许商用、修改和分发](https://github.com/QwenAudio/SenseVoice/blob/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md)，违反条款会自动终止。

## 六、中文效果依据

错误率越低越好。这些都是公开测试，**没有一项测的是我们要装的压缩版模型**，所以第 1 块的验收包含固定中文录音。

| 测试 | Whisper | SenseVoice-Small | 来源 |
|---|---|---|---|
| 朗读普通话（AISHELL-1） | large-v3：5.14%；turbo：8.64%（另一家测） | 2.96% | [SenseVoice 论文](https://arxiv.org/html/2407.04051)、[BELLE](https://huggingface.co/BELLE-2/Belle-whisper-large-v3-turbo-zh) |
| 会议录音（WenetSpeech） | large-v3：18.87%；turbo：20.31%（另一家测） | 7.44% | 同上 |
| 184 段长中文 | turbo：21.71% | 7.81% | [FunASR](https://modelscope.github.io/FunASR/benchmark.html)，该页自称出处不完整 |
| 中英混说 | large-v2：15.29%（没测 turbo） | 6.71% | [CS-Dialogue 论文](https://arxiv.org/html/2502.18913v2)，表 8 |
| 英文朗读（LibriSpeech） | large-v3：1.82% | 3.15% | SenseVoice 论文 |

- SenseVoice 的论文和 FunASR 页面都出自它的开发方，中英混说那篇不是。
- 有用户反映 Whisper 会输出繁体，加提示语[在 large-v3 上也未必管用](https://github.com/openai/whisper/discussions/277)。
- 速度：sherpa-onnx [官方示例](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)里，12.7 秒录音单线程约 1.4 秒识别完。本机未实测。

## 七、费用

| 项目 | 费用 |
|---|---|
| 语音输入（A 或 B） | 0，不要密钥 |
| Codex 语音交流 | 不另付钱，占用 ChatGPT 套餐里的 Codex 额度。[官方说明](https://learn.chatgpt.com/docs/pricing.md)是每分钟按 0.05 美元折算，办的事另按用量算。DROIDEX 这条路是否同样计量，是推断 |
| 其他聊天，本机接力 | 0。聊天本身照常用各自的额度 |
| 其他聊天，自带密钥 | [Gemini](https://ai.google.dev/gemini-api/docs/pricing)：有免费档，付费见问题 2。[OpenAI](https://developers.openai.com/api/docs/pricing.md) gpt-live-1.2：每分钟 0.05 美元。[Grok 语音](https://docs.x.ai/docs/guides/voice)：每分钟 0.08 美元 |

安装包增大约 37 MB（两种识别库差不多，按 Apple 芯片版算）。模型不进安装包，用户同意后才下载。

## 八、麦克风、隐私和意外情况

### 没有 Apple 正式签名的影响

- 麦克风授权**不要求** Apple 开发者账号。没有正式签名也能弹窗、能授权。
- macOS 按[签名特征](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)记住授权。现在的 DROIDEX Dev 用临时签名，每次打包特征都变，所以**每装一个新版可能要重新授权**。旧条目还可能显示“已打开”却不起作用，要删掉重来。这一点在辅助功能权限上已确认（`electron/macPermissions.cjs:1-7`），用在麦克风上是推断。
- 用固定的自签名证书可以避免。Infin 本机打包就这样做（`docs/local-code-signing.md`），它也已在我们的待办里。建证书要动钥匙串，需你另行同意，不在本方案内。
- 两种本机模型都**不需要**“语音识别”授权。只有用苹果自带的听写接口才需要，本方案不用。

### 隐私

- 语音输入：声音只在内存里，不写文件，不离开电脑，也不进日志。只有识别出的文字进入输入框，和打字一样。
- Codex 语音交流：声音发给 OpenAI，用你的 ChatGPT 账号；说过的话以文字存进聊天记录。和现在一样。
- 麦克风只在录音或通话时打开，结束立即关闭。语音输入和通话不会同时用麦克风。

### 出问题时用户看到什么

| 情况 | 语音输入 | Codex 语音交流 |
|---|---|---|
| 断网 | 模型已下载：照常用。没下载：提示下载失败，可重试 | 开始时：最多等 20 秒，提示没有应答。中途：提示断线，可再打一次 |
| 首次授权 | 提示正在等系统授权 | 同左 |
| 拒绝麦克风 | 说明被关掉了，给“打开系统设置”按钮，打字不受影响 | 同左，通话不开始 |
| 没有麦克风，或被公司策略禁用 | 说明原因，不给无用按钮 | 同左 |
| 识别失败 | 提示没能转成文字，下次按键重新来 | 不适用 |
| 额度用完 | 不适用 | 显示 Codex 返回的原话 |

### 手机端

手机渲染同样的界面。语音输入在手机上不显示，因为手机键盘自带听写，模型也不该下载到手机。判断方法是手机端没有这组桌面接口（`remote-web/src/remoteDesktopApi.ts`），所以不会出现点了没反应的按钮。Codex 通话在手机上的表现保持不变，这次没有验证。

## 九、分块

**分开做，不合成一个改动。** 理由：第 1 块单独就有用，而且不碰现有通话；第 2 块会动正在用的功能，单独合入便于退回；第 3 块取决于你的选择。

### 第 1 块　语音输入：在任何聊天里说话变成文字

- **结果：** 所有聊天的输入框都能用右 ⌥ 说话输入，下载后断网也能用。
- **依赖：** 问题 1 的答案；没有答案就用 Whisper。不依赖其他块。
- **第一步：** 先确认所选识别库能在 DROIDEX 的后台进程里跑起来，再做其余部分。sherpa-onnx 的[说明](https://github.com/k2-fsa/sherpa-onnx/blob/master/nodejs-addon-examples/README.md)里有几条 Electron 专用注意事项。
- **先给你看：** 动手做界面前，出提示行和录音状态的浅色、深色图，你点头再做。
- **新增文件：**
  - `src/features/dictation/`：按键、录音、流程、提示行
  - `electron/dictation/`：模型下载、后台识别进程、麦克风状态、设置文件
- **改动文件：**
  - `src/components/composer/ComposerEditor.tsx`
  - `src/components/GeneralSettingsSection.tsx`、`src/lib/settingsSearch.ts`
  - `electron/preload.cjs`、`src/lib/desktopContract.ts`，以及主进程注册处
  - `electron-builder.config.cjs`（用途说明、解包识别库）、`package.json`
  - `tests/integration/filesFixture.ts`（假桌面补上听写接口）
  - `NOTICE`、`docs/architecture.md`、`docs/deployment-observability.md`
- **自动验收，网页部分**（`tests/integration`，用假桌面，没有主进程，识别用替身）：
  - 按住、轻点、Esc、切走窗口四种操作都对；文字落在光标处，不自动发送，也不算亲手打的字。
  - 分屏开两个聊天：只有一路录音，文字只进有焦点的那个。
  - 中文之间没有多余空格；静音不出字。
  - 用替身模拟四种麦克风状态和下载失败，提示都正确，下载可重试。
  - 通话进行中按听写键，不会打开第二路麦克风。
  - 设置里关掉后按键无反应。
  - 桌面端没有听写接口时当作“没有听写”，不报错。手机端走同一条路。
- **自动验收，后台部分**（Node 脚本，用真模型）：
  - 固定的普通话和中英混说各一段：输出简体、有标点、英文术语可辨认，结果记进验收说明。
  - 下载中断可重试；文件损坏会被发现并重下。
- **自动验收，隐藏的打包副本：**
  - 识别进程能在打包后的 Electron 里启动并识别固定录音；断网仍可用。
  - 用 Chromium 的假麦克风参数从按键走到出字。这个参数在 Electron 里能否用还没验证；不能用就从录音入口送入固定音频。
- **其他检查：** `node tools/check-bundle-budgets.mjs`、`npm run quality:boundaries`、`npm run remote:typecheck` 通过；浅色深色都看过。
- **需要你亲手做一次：** 首次授权弹窗、拒绝后再打开、真人说几句。假麦克风碰不到系统授权，自动测试代替不了。

### 第 2 块　Codex 语音交流补齐

- **结果：** 通话出问题时用户知道怎么办，界面上没有不起作用的选项。
- **依赖：** 第 1 块（用它的麦克风状态、提示和归属规则）。
- **改动文件：**
  - `src/features/voice/`：`useVoiceSession.ts`、`useMicStream.ts`、`VoiceSettingsSheet.tsx`、`VoiceSurface.tsx`
  - `sidecar/src/providers/codex/codexVoice.ts`
  - `src/components/GeneralSettingsSection.tsx`
- **自动验收**（用替身，不花额度）：
  - 拒绝麦克风：出现说明和“打开系统设置”，通话不开始。
  - 中途断线：能再打一次，之前说的话还在。
  - 旧版 Codex 仍可选声音；新版不显示，已存的选择不丢。
  - 通话时听写键能静音和恢复；挂断后恢复听写。
- **需要你亲手做一次：** 在 Codex 聊天里真打一次电话，约 1 分钟，会用到 Codex 额度。

### 第 3 块　其他聊天也能通话

- **结果：** 在 Claude Code 等聊天里能说话、听它回答、随时叫停。
- **依赖：** 问题 2 的答案；选 C 就不做这一块。选 A 还依赖第 1 块的识别和第 2 块的通话界面；选 B 只依赖第 2 块。
- **大致范围（选 A）：** `src/features/voice/` 加本机接力，`electron/dictation/` 加判断说话和朗读，`packages/protocol/src/harnesses.ts:181` 里“能否通话”从只有 Codex 改为按做法区分。
- **验收方向：** 说完自动发送；只念正文；点一下立刻停；代理要审批时停下来等，不会自动同意；切换或关闭聊天后不再出声。
- 文件清单和完整验收等问题 2 定了再写。

三块都合入后，用 Playwright 从头到尾走一次。不安排模型审代码。

## 十、做完是什么样

- [ ] 在 Claude Code 和 Codex 聊天里都能按住右 ⌥ 说中文，松开后文字出现在光标处。
- [ ] 断网时语音输入照常可用。
- [ ] 拒绝麦克风后，界面说明原因，并能一键打开对应的系统设置。
- [ ] 通话和语音输入不会同时占用麦克风。
- [ ] Codex 通话断线后能再打一次；不起作用的声音选项不再出现。
- [ ] 首屏大小不超预算。
- [ ] `NOTICE` 写明搬了哪些 Infin 代码。
- [ ] 若问题 2 选 A 或 B：能和 Claude Code 聊天通话，并能随时叫停。

**不动：** 侧边栏、对话区、Project 界面（多 Bot 和 Project 重构的方案都在动这些地方，前两块绕开它们）、`PromptInput.tsx`、聊天的权限和审批、现有 Codex 通话的连接方式、已保存的设置。

**不做：** 全系统听写（在别的应用里说话输入）、语音唤醒、统管所有聊天的语音助手、录音存档、手机端语音输入、Windows 和 Linux、自定义词表、自签名证书。

## 十一、我已经定下的事

- 语音输入覆盖所有聊天，不只 Codex。识别在本机，和用哪个代理无关。
- 文字只插入，不自动发送。照 Infin。
- 右 ⌥ 为默认键，可改成右 ⌘ 或右 ⌃，也可关掉。照 Infin。
- 不用 Claude Code 自带的 `/voice`：它只在命令行和 VS Code 扩展里有，声音要[发给 Anthropic](https://code.claude.com/docs/en/voice-dictation)，也覆盖不到其他聊天。
- 不用苹果自带的语音识别：要多一次系统授权，还要另写 Swift 组件。
- 不让 Codex 语音替其他聊天说话：它的语音只能把事情交给 Codex 自己的对话。
- 不提高首屏预算。

## 十二、假设

1. “语音交流”指和当前聊天里的代理对话，包括 Project 主聊；不是另做一个总管助手。
2. 语音输入只在 DROIDEX 窗口里有效，和 Infin 一样。
3. 主要在 Apple 芯片的 Mac 上用。Intel Mac：选 B 有现成的库；选 A 要像 Infin 那样在窗口里识别，会慢。
4. 主要说中文，常夹英文术语。问题 1 的建议建立在这一条上。
5. 公开测试里的中文差距，在压缩版模型上仍大致成立。第 1 块验收时核对。
6. 能连上 Hugging Face。调研时能访问，没测大文件下载。
7. 临时签名对麦克风授权的影响，和辅助功能权限一样。
8. DROIDEX 的 Codex 通话与 ChatGPT 桌面版按同一规则计入额度。
9. 0.180.0 忽略多余的声音选项，是读源码得出的。第 2 块开工时先验证，并查明从哪个版本开始变。

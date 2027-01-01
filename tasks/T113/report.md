reproduced: yes

# 主聊看不到图片 · 复现报告

2027-01-01。测了 56ffb3efd（1.8.4-preview.7）和 748d7e2dd（当前集成分支），结果相同，**748d7e2dd 仍有这个问题**。没有改产品代码。

## 结论

DROIDEX 没有把图片发给 Claude Code，只发了一行 `@"路径"`，指望 Claude Code 自己去打开。Claude Code 只在一部分情况下会打开。不打开时也不报错，聊天里没有任何提示。

| 发图时的情况 | 主聊收到 |
| --- | --- |
| 主聊空闲，图不超过 256 KB（262,144 字节） | 图 |
| **主聊空闲，图超过 256 KB** | **只有路径** |
| **主聊正在忙，直接按 Enter（默认是 Steer），之后它还会调用工具** | **只有路径** |
| 主聊正在忙，按 Enter，但它这一轮不再调用工具 | 图（变成下一轮） |
| 主聊正在忙，用排队（Cmd+Enter），轮到时发出 | 图（同样受 256 KB 限制） |
| **同一条里还带了模拟器截图，或文件名含 `#` 的图** | **其余普通图只有路径** |

下面这些不影响结果：路径有没有空格、图在文字前还是后、一条带两张、连续两条、同一张再发一次、重开聊天、`/compact` 之后、批准档位。

主聊的工具限制（`tools: []`）**不是**图没送到的原因：空闲时带限制的主聊照样收到图，工具齐全的普通聊天在同样情况下也只收到路径。区别在于普通聊天能自己用 Read 补读，主聊没有 Read，所以只有主聊彻底看不到。

## 稳定步骤

在 Project 主聊（负责人是 Claude Code）里：

1. **空闲也失败**：等主聊停下，粘贴一张超过 256 KB 的 PNG，写一句话，按 Enter。默认设置保留原图字节。实测 4 张 2880×1800 的界面截图，原图是 277–338 KB，全都超过。
2. **插话失败**：让主聊做一件要连续调用工具的事，运行中粘贴一张小图，按 Enter。
3. **对照**：等主聊停下，粘贴一张小于 256 KB 的图，按 Enter，能看到。

自动检查（真实 sidecar、真实 Project、真实 Claude Code 程序，模型接口是本机替身）：

```sh
tasks/T113/probe/run.sh <一份装好依赖的 DROIDEX 检出> sidecar
```

两个版本现在都以 1 退出：

```
IMAGE     lead idle, Enter
PATH ONLY lead idle, Enter, a 300,000-byte picture
PATH ONLY lead busy, Enter (Steer, the default), turn goes on to a tool
PATH ONLY lead busy, two messages in a row, first
PATH ONLY lead busy, two messages in a row, second
IMAGE     lead busy, sent without Steer: waits in the sidecar and runs next
IMAGE     queued in the composer, sent when idle
IMAGE     lead busy, Enter (Steer), turn ends without another tool
IMAGE     chat closed and reopened, idle
FAIL: 4 messages reached the lead without their picture
```

## 根因

行号在两个版本里相同，另有注明的除外。

1. `sidecar/src/providers/claude/claudeFileMentions.ts:42-44`：普通路径直接返回 `@"路径"` 文字。只有路径含 `#`，或同时含空格和引号时，才走到第 45 行把图片本身带上。**这是要改的地方。**
2. `sidecar/src/providers/claude/claudeSession.ts:462-472`：插话用同一段文字加 `priority: 'next'` 发出。Claude Code 在工具间隙把它并进当前轮，不展开里面的 `@`。
3. `claudeFileMentions.ts:61` 和 `sidecar/src/providers/turnAttachments.ts:175`：图片块排在文字后面。Claude Code 只在消息以文字结尾时展开 `@`，所以同一条里的其他附件都丢了。
4. `sidecar/src/providers/claude/claudeOptions.ts:230`：主聊没有 Read，无法补救。这是有意的限制，不用改。

从输入框到 Claude Code 的路：

- `src/lib/composePrompt.ts:83` 把 `@路径` 接在文字后面。
- `src/components/composer/submitComposerPrompt.ts:342` 记下文件清单，`:510` 在忙碌时标成插话。默认值在 `src/hooks/persistedUiPreferences.ts:184`。
- `sidecar/src/SessionManager.ts:2309`（748d7e2dd 为 2310）把清单原样传下去。
- `sidecar/src/SessionLifecycle.ts:1664` 分流：插话走 `:1765`，否则排队或开新一轮。
- 最后都到 `claudeFileMentions.ts`。清单一路没有丢，问题只在最后这一步。

主聊实际收到的原文：

- 插话：`The user sent a new message while you were working:` 加文字和路径，没有图。
- 空闲小图：开头是 `Called the Read tool with the following input: …`，中间是图，结尾是文字和路径。这就是“附件同时出现在开头和结尾”的样子。这个 Read 是 Claude Code 自己做的，不是主聊调用的工具。

## PR #7 为什么没盖住

PR #7 修的是另一处：路径在第一个空格处被截断。它加上引号后，空闲时的小图确实好了，但仍然靠 Claude Code 自己打开文件。

它的测试也发现不了剩下的情况：

- PR 说明写明只用了假的服务，没有真实请求。测试里的假 Claude Code 不会展开 `@`，只核对发出去的文字（`claudeSession.test.ts:423`）。
- 主聊只测了空闲发送。插话测试（`:455`）只核对“文件读不到”的提示，没有核对图到没到。
- 测试图片只有几个字节，碰不到 256 KB。
- `claudeFileMentions.test.ts` 的第一条把“一张只有路径、一张是图片块”当成正确结果。

这不是新版 Claude Code 带来的退步。SDK 自带的 2.1.270 和本机的 2.1.358 表现一致。

## 最小修法

只改 `claudeFileMentions.ts` 一个文件，补丁在 `proposed-fix.patch`：

- 能读到的图片一律作为图片块随消息发出，不再只看文件名有没有特殊字符。
- 图片块放在文字前面，让同一条里的文本附件照常展开。

不需要给主聊读文件的权限。补丁在 748d7e2dd 的独立副本里试过：上面的检查全部通过，插话、重开、压缩、连发、混发都能看到图。大图由 Claude Code 自动缩小，8 MB 的图缩到约 460 KB。类型检查通过。

聊天记录这一侧也核对过，不用改第二个文件：`ProviderTranscriptFile`、`SessionManager.turns`、`outsideTurns`、`turnAttachments` 四组测试共 32 条全部通过。用补丁副本写出的会话文件再导入，图片会被略去，文字与发出时一致。

合入时要处理：

- `claudeFileMentions.test.ts` 有 3 条测试按旧写法核对，需要更新：`Claude quotes only the attached files…`、`one message reports each attached file…`、`a moved folder and a space before @…`。
- 建议加一条测试：插话时，普通路径的图以图片块发出。

补丁没有解决的：

- **文本附件仍有同样的问题**：插话时，或空闲时文件太大（试了 400 KB），主聊只收到路径。可以让带非图片附件的消息不插话、等下一轮，但大文件仍要另想办法。建议单独决定。
- 超过 10 MB 的图仍只有路径，也没有提示，最好补一句。
- 路径没有空格时，空闲发送会带两份同样的图，只多花一点用量。粘贴的图存在 `Application Support` 下，路径有空格，只有一份。这是因为补丁里图片路径不加引号，Claude Code 在空格处就断开、打不开它；改的时候不要把引号加回去，否则每张图都会变成两份。

## 修好之前怎么用

- 设置 → General → Image paste quality 改成 **Compact**。上面那 4 张截图改后是 88–113 KB，都低于 256 KB。照片类或很花的图可能仍会超过。这个设置只管粘贴和拖入的图。
- 主聊忙的时候用 **Cmd+Enter** 排队发图，或等它停下再发。两条要一起用。

## 哪些是确认的，哪些是推断的

**确认的**：上面表格、原文、两个版本和两个 Claude Code 版本的结果，都是从发给模型接口的请求里直接读出来的。

**推断的**：今天三条实例各属于哪一种。我没有看用户的聊天记录和图片。

- 中文输入那张：符合“空闲、不超过 256 KB”。
- 灰框那张、“输入n之后的结果”那张：符合“超过 256 KB”或“忙时插话”，两种都会只剩路径。
- 256 KB 这条线是在断网、全新用户目录里测的。用户机器上的 Claude Code 可能收到远端开关，理论上会有差别。
- 主聊可以自己分辨：那条消息前面有 `The user sent a new message while you were working` 就是插话，没有就是图太大。

**没有做的**：

- 没有打开窗口实际粘贴和按键。输入框这一段是读代码，并直接调用它的 `composePrompt` 和 `queuedSend`。按 Enter 会走插话、Cmd+Enter 会走排队，是读代码得出的。
- 没有测自动压缩，只测了 `/compact`。
- 没有读到项目库里的《附件投递 PR #7 最新增量复审》：技能 `droidex-memory` 能打开，但它依赖的 `droidex-library` 工具没有接到这个会话，`read_team` 也不含项目库内容。关于 PR #7 的判断来自 PR 说明、提交和测试代码。

## 环境和临时文件

真实的 Claude Code 程序在沙箱里运行：独立的用户目录、假密钥，外网、钥匙串和用户的 `~/.claude` 都被挡住。没有花额度，没有碰 DROIDEX Dev。用了端口 4160-4169，都已释放。

各次输出在 `probe/*.out.txt`。

在 `/tmp` 的副本里跑 `tsc -p sidecar` 时，它的配置把 `sidecar/regression` 也算进去了，所以编译器读过那个目录。没有报错输出，我没有看到里面的任何内容。以后请只对改动的文件做类型检查。

没有删除的临时内容都在 `/tmp/t113`（显示 4.7 GB，依赖是克隆的，实际占用小得多）：

- `src56`、`src748`、`fix` 是三个 git 工作树，清理时用 `git worktree remove`。
- `run-*`、`out` 和日志可以重建。

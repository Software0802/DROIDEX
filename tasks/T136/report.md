# 被测试改写的资料 · 核对结果与恢复步骤

## 执行结果（2027-01-01 15:14–15:20，用户同意后完成）

正式版的 Bot 存档和 Bot 文件夹已经恢复，测试文件都移到了废纸篓，回读与备份一致。**正式版的资料已能正常读取，但现在仍不建议打开**：按代码，它启动后会自动接着跑没暂停的 Project，可能和 DROIDEX Dev 在同一批工作树上重复开工。平时继续用 DROIDEX Dev 就好。

备份在 `~/DROIDEX-backup-2027-01-01`，只有本人能打开。里面有已保存的登录信息，不要上传或分享。

| 步骤 | 结果 |
| --- | --- |
| 1. 复制 DROIDEX Dev 的 `bot.json` | 30,453 字节，校验值相同，逐字节一致 |
| 2. 整份备份 | 应用资料 10,405 个文件，历史资料 8 个文件；数量、大小、时间、权限全部一致。多占约 18 MB，还剩 2.7 GiB |
| 3. 恢复 `bot.json` | 只改了一个地址字段，其余内容与副本逐字节一致，是否暂停保持原样。现在 30,449 字节，权限 600 |
| 3. 恢复文件夹名 | `my-scout` 已改回 `bot`，是原来那个文件夹 |
| 4. 比对设置 | `mcp-switches.json`、`automations.json` 都与副本逐字节相同，没有损失 |
| 4. 检查历史索引 | `session-index.sqlite` 的备份完好，版本号正式版能接受 |
| 5. 清理测试文件 | 12 项移到废纸篓，每项都对上了创建时间、内容清单或测试代码。没有分不清的文件 |
| 回读 | 与备份相比，只少了这 12 项、改了 `bot.json` 和文件夹名，没有别的变化 |

和原计划不同的地方：
- 改名前发现 `bot` 已经存在，是测试新建的空文件夹。所以先在第 5 步把它移走，确认不存在后才改名。
- 历史索引是在备份的临时副本上检查的，备份本身没有动过。
- 废纸篓里还有我的 4 项临时文件：两个试验用的假链接（`t136-fake-…`）和两个临时文件夹（`t136-trashtest-…`、`t136-index-…`）。最后一个里有历史索引的副本。

仍然不确定：
- 恢复的 `bot.json` 来自导入后的副本，不是 03:16 之前的逐字节原件。
- 没有启动正式版，“能正常读取”来自格式核对和代码。
- 导入不包含的登录信息和浏览器数据，无法确认有没有文件被删。

以下是恢复前的核对记录。

有可用的旧版本，用户在用的 DROIDEX Dev 没有受影响：真正丢了内容的只有正式版 DROIDEX 的 Bot 存档 `bot.json`，DROIDEX Dev 里有一份 03:16 导入时留下的副本（30,453 字节）。本机 APFS 快照和 Time Machine 都没有。

核对时间 2027-01-01 15:04–15:14（JST）。全程只看文件名、大小、时间、权限和代码，没有打开用户资料的内容，没有改动任何资料。

## 现在要注意

1. **不要在 DROIDEX Dev 里再点 “Import from DROIDEX”。** 这一步最糟：它会用正式版的资料整个换掉 DROIDEX Dev 现在的资料，坏掉的 `bot.json` 也会一起进来。现有资料会被挪到旁边的文件夹，不会删除。
2. **先别打开正式版 DROIDEX（1.8.5）。** 它读到 2 字节的 `bot.json` 会报错，Bot 起不来。按代码它不会覆盖这个文件。更要紧的是，导入只暂停了副本里的 Project、自动化和 PR 自动修复，正式版里的原件没有暂停，打开后可能在同一批工作树上重复开工（推断，没有运行过）。
3. **尽早把 DROIDEX Dev 的 `bot.json` 复制一份，要赶在换 preview.8 之前。** 这是唯一的好副本，而且是正在用的文件，Bot 一有动作就会改写。15:13 时它是 30,453 字节，修改时间 2027-01-01 03:16:23，inode 161259392；复制前先对一下，三项都没变才是同一版。

## 1. 14:46–14:57 动过的文件

`~/.factory/droidex`

| 文件 | 大小 | 时间 | 判断 |
| --- | --- | --- | --- |
| `bot/bot.json` | 2 字节 | 14:47:43 | **原有，被改写，内容已丢** |
| `bot/0a1b2c3d-0000-0000-0000-000000000000.json` | 2 字节 | 14:47:43 | 测试新建 |
| `session-index.sqlite` | 446,464 字节 | 修改时间仍是 03:16:15，状态时间变为 14:56:14 | 分不清，很可能内容没变 |

`~/Library/Application Support/DROIDEX`

| 文件 | 大小 | 时间 | 判断 |
| --- | --- | --- | --- |
| `automations.json` | 108 字节 | 14:48:19 | 原有，被重写，应该没有损失 |
| `mcp-switches.json` | 191 字节 | 14:52:53 | 原有，被重写，很可能内容相同 |
| `bot/home/my-scout/` | 文件夹 | 14:48:19 改名 | **原有的 `bot/home/bot`，被测试改了名** |
| `bot/home/my-scout/notes.md` | 7 字节 | 14:48:19 | 测试新建 |
| `bot/home/my-scout/link.json`、`saved` | 链接 | 14:47:43 | 测试新建，指向真实的 Bot 存档文件夹 |
| `bot/home/bot/`、`bot/home/Two-0a1b2c3d/` | 空文件夹 | 14:48:25、14:47:43 | 测试新建 |
| `bot/droid-home/main/.factory/settings.json` | 29 字节 | 14:48:20 | 测试新建 |
| `canvas-tool-bindings/canvas-child-turn.jsonl` | 228 字节 | 14:47:41 | 测试新建 |
| `devin-config/devin/mcp_config.json`、`devin-config/.factory`（链接） | 74 字节 | 14:52:52 | 测试新建；之前有没有这个文件夹不清楚，它可以自动重建 |
| `droid-mcp-off/6c0d5bd44c1937ad.json` | 93 字节 | 14:52:52 | 测试新建；同上 |
| `provider-sessions/images/tool-625f04945e0157d8b9fa598961b34af0.png` | 11 字节 | 14:56:00 | 测试新建 |
| `provider-sessions/opencode-told/fake-*.txt`，共 11 个 | 各 199 字节 | 14:56:13–14:56:42 | 测试新建 |

14:57 之后到 15:07，两个目录都没有再变。

**已证实**
- `bot.json` 由 `sidecar/src/SessionInteractions.bot.test.ts:194-201` 写成 `{}`，正好 2 字节。
- 改名来自 `sidecar/src/bot/BotRuntime.test.ts:466` 起的用例：把 Bot 改名为 My Scout，并写入 `A draft`，正好 7 字节。`my-scout` 的创建时间是 12-29 20:38:29，和 DROIDEX Dev 里那份 `bot` 一致。
- 在导入过的范围内没有文件被删：复制到 DROIDEX Dev 的 8,309 个应用资料文件，按路径在正式版里全都还在；`~/.factory/droidex` 里导入过的 5 个文件和 `bot` 文件夹也都在。

**推断**
- `automations.json`：空的自动化文件按代码算正好 108 字节，DROIDEX Dev 在 03:16:22 写下的那份也是 108 字节。所以原来就没有自动化任务。
- `mcp-switches.json`：DROIDEX Dev 里是未经修改的原件副本（12-29 23:44:12），同为 191 字节。测试只是临时加开关再撤掉。
- 原来的 Bot 文件夹是空的：DROIDEX Dev 里那份没有文件，修改时间一直停在 12-29。
- `session-index.sqlite`：大小和修改时间都没变，也没有留下 `-wal` 文件。`~/.factory/droidex` 文件夹本身也在 14:56:14 变过，说明那一秒有文件被建了又删，或者被删。测试会用读写方式打开这个真实的历史库，最可能是打开时产生的临时 `-wal`、`-shm` 文件。

## 2. 两个应用各用哪些路径

| 应用 | 应用资料 | 历史和 Bot 存档 |
| --- | --- | --- |
| 正式版 DROIDEX 1.8.5 | `~/Library/Application Support/DROIDEX` | `~/.factory/droidex` |
| DROIDEX Dev 1.8.4-preview.7 | `~/Library/Application Support/DROIDEX Dev` | 同一文件夹下的 `history/` |

- 路径读自两个已安装应用包里的代码。DROIDEX Dev 固定使用自己的文件夹，只有导入时才读正式版的资料。
- DROIDEX Dev 从 03:16:22 一直开着，打开的资料都在它自己的文件夹里。那里也没有找到这批测试文件。
- 正式版没有在运行，最后一次写资料是 03:16:16。

## 3. 有没有旧版本

| 来源 | 结果 |
| --- | --- |
| 本机 APFS 快照 | 没有 |
| Time Machine | 没有设置备份盘 |
| 正式版自带备份 | 没有找到 `bot.json` 的备份 |
| DROIDEX Dev 的 `history/bot/bot.json` | **有**，30,453 字节，01-01 03:16:23 |
| DROIDEX Dev 的 `mcp-switches.json` | **有**，191 字节，12-29 23:44:12 |
| DROIDEX Dev 的 `automations.json` | **有**，108 字节，01-01 03:16:22 |
| `DROIDEX Dev.before-import-…` 里的 `bot.json` | 842 字节，是导入前的新装资料，不能用 |

DROIDEX Dev 的 `bot.json` 不是逐字节的原件。导入时改过文件夹地址，如果 Bot 当时有待办还会把它暂停；启动后应用又写过一次。两个版本的存档格式相同，可以改回来用。

## 4. 恢复步骤（每步都要用户先同意）

**第一步，备份。** 放到新文件夹 `~/DROIDEX-backup-2027-01-01`，用 APFS 克隆，几乎不占空间。备份里会带上已保存的登录信息，只留本机。它在同一块硬盘上，只防误操作，不防硬盘损坏。

```sh
S="$HOME/Library/Application Support"; B="$HOME/DROIDEX-backup-2027-01-01"
mkdir -m 700 "$B" "$B/from-dev" &&
cp -cp "$S/DROIDEX Dev/history/bot/bot.json" "$S/DROIDEX Dev/automations.json" "$S/DROIDEX Dev/mcp-switches.json" "$B/from-dev/" &&
cp -cRp "$HOME/.factory/droidex" "$B/factory-droidex" &&
cp -cRp "$S/DROIDEX" "$B/app-support-DROIDEX"
```

这组命令还没有运行过。前后各看一次 `df -h`：可用空间明显变少，说明没有走克隆，立即停下。做完核对文件数和大小。

**第二步，恢复。** 正式版保持关闭，DROIDEX Dev 可以继续用。
1. `bot.json`：用 `from-dev` 里的副本，把 `homeFolder`、`delegation.workspaces`、`removedWorkspaces` 里的地址改回正式版，权限保持 600。先把 `…/DROIDEX Dev/history` 换成 `~/.factory/droidex`，再把 `…/DROIDEX Dev` 换成 `…/DROIDEX`，顺序不能反。`paused` 设为 `true`，免得两个应用的 Bot 重复做同一件事。
2. `mcp-switches.json`：和副本比较，不同才换回。
3. `automations.json`：和副本比较，相同就不动。
4. `session-index.sqlite`：在备份上检查是否完好，正常就不动。

**第三步，清理测试文件。** 移到废纸篓，只动下面这些。
- 整个文件夹：`bot/droid-home`、`bot/home/Two-0a1b2c3d`、空的 `bot/home/bot`、`devin-config`、`droid-mcp-off`、`provider-sessions/opencode-told`。它们都是在误跑期间创建的。
- 单个文件：`~/.factory/droidex/bot/0a1b2c3d-0000-0000-0000-000000000000.json`、`canvas-tool-bindings/canvas-child-turn.jsonl`、`provider-sessions/images/tool-625f04945e0157d8b9fa598961b34af0.png`。
- `bot/home/my-scout` 里的 `notes.md`、`link.json`、`saved`。后两个是链接，只移走链接本身，路径末尾不能带 `/`，否则会动到真实的 Bot 存档。先用一个假链接试一次 `trash`。
- 最后把 `my-scout` 改名回 `bot`。

**第四步，回读。** 核对 `bot.json` 能按格式读出、地址正确，测试文件名都不在了，其余文件的大小和时间与备份一致。

## 5. 需要问用户能不能看的内容

| 文件 | 只看什么 |
| --- | --- |
| DROIDEX Dev 的 `history/bot/bot.json` | 版本号、是否暂停、上面三个地址字段；不看对话 |
| 两份 `mcp-switches.json`、两份 `automations.json` | 只比较是否相同，不显示内容 |
| `session-index.sqlite` 的备份 | 完整性、版本号、行数；不看标题 |

## 未证实

- 14:56:14 在 `~/.factory/droidex` 里消失的是哪个文件，没有记录可查。上面说的临时文件只是推断。
- 导入不复制的内容（保存的登录信息、浏览器数据、缓存）没有副本可比，无法排除其中有文件被删。保存登录信息的几个文件都还在，修改时间早于误跑。
- 修改时间如果被程序改回去，只看时间查不出来。
- 两个目录以外只粗看了几个工具的文件夹，没有逐一核对。`~/.gemini` 有 2 项在这段时间变过，来源没查。
- 没有运行测试或应用，“打开后会怎样”都来自代码。
- 项目库里的《语音输入 · 误跑 node --test 的影响核对》没有读到原文：这次会话没有接入 `droidex-library`，只能往项目库里存，不能读。只读了那项任务的交接摘要，所以没有和原文逐条对照。

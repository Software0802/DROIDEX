reproduced: yes

# 笔记名字从哪来

**给用户的一句话**：名字原本是模型起的，程序生成文件名时把中文丢了，只留下英文和编号；换新版之前写的笔记没有存下原标题，所以现在只能显示“Note 82”。新版写的笔记已经能显示完整中文标题，旧笔记改一处显示代码就能变得可读。

基线：fork `integration/droiedx` 的 `6378f525b`（1.8.4-preview.9 的源提交）。旧版对照：`56ffb3efd`（1.8.4-preview.7 的源提交）。

## 名字是怎么来的

| 步骤 | 谁做的 | 规则 | 位置 |
| --- | --- | --- | --- |
| 1. 起标题 | 模型 | 调用 `write_note` 时自己写 `title`，最多 80 字 | `sidecar/src/projects/workerTools.ts:358` |
| 2. 变成文件名 | 程序 | 转小写；`a-z0-9` 以外的连续字符换成一个 `-`；最多留 64 位，再去掉首尾的 `-`；什么都不剩就叫 `note` | `workerTools.ts:361-366` |
| 3. 避免重名 | 程序 | 已有同名文件就从 `-2` 往后，取第一个没被占用的编号 | `sidecar/src/projects/ProjectService.ts:2667-2671` |
| 4. 显示 | 程序 | 正文第一行是 `# 标题` 就用它；没有就把文件名的 `-` 换成空格、首字母大写 | `sidecar/src/projects/projectStartPack.ts:292-297` |
| 5. 画到页面 | 程序 | 原样显示第 4 步的结果 | `src/features/projects/ContextTab.tsx:144`、`ContextRow.tsx:52` |

中文在第 2 步丢掉。旧版只把正文写进文件，没写标题，所以第 4 步只能退回文件名。

提交 `157dd5a65`（2027-01-01 06:36）同时加了 Context 页和“把原标题写进正文第一行”（`workerTools.ts:368`）。preview.7 没有这个提交，preview.9 有。

## 合成笔记的结果

先用 preview.7 的代码写笔记，再用 preview.9 的代码读，和真实升级路径一致。标题和正文都是编的。

| 模型起的标题 | 程序给的文件名 | 页面显示 |
| --- | --- | --- |
| 升级后先看替换日志 | `note-82.md` | Note 82 |
| 替换前先等窗口退出 | `note-81.md` | Note 81 |
| PR 冲突先合目标分支（`pr` 到 `pr-4` 已被占用） | `pr-5.md` | Pr 5 |
| PR #5 已合入（标题自带 5） | `pr-5.md` | Pr 5 |
| Ubuntu：先别跑重活（`ubuntu` 到 `ubuntu-3` 已被占用） | `ubuntu-4.md` | Ubuntu 4 |
| 给 Ubuntu 限制并发 | `ubuntu-3.md` | Ubuntu 3 |
| Ubuntu 上给 DROIDEX 装 Codex | `ubuntu-droidex-codex.md` | Ubuntu droidex codex |
| PR 的 quality:deps 要在开 PR 前补跑 | `pr-quality-deps-pr.md` | Pr quality deps pr |
| Fix PR #51: Keep Notes | `fix-pr-51-keep-notes.md` | Fix pr 51 keep notes |

- “Note 82”说明标题里没有任何英文字母和数字，而且 `note` 到 `note-81` 都被占用了。
- “Pr 5”有两种来历，只看名字分不出来：重名后补的编号，或标题里本来就有 5。
- 编号不等于“第几条”。先写“PR #3 已合入”，再写三条只剩 `pr` 的标题，得到的是 `pr-3`、`pr`、`pr-2`、`pr-4`。
- 英文标题也会丢大小写和标点，只是还看得懂。

**没通过的检查**（当前代码，`noteNames.test.ts` 的 `WANTED` 一项）：

```
+ actual - expected
+ 'Note 82'
- '升级后先看替换日志，再打开项目。'
```

同一份代码里新写的笔记：标题“搬家后先核对版本”，文件名 `note-83.md`，页面标题完整显示中文。

## 已证实与推断

已证实：
- 上面两张表里的规则和结果。
- 旧版写完后，抽查的 3 个中文原标题在整个合成 Project 目录里都搜不到，光靠 Project 文件找不回来。
- 用户正在用的应用已经会保存标题：本任务写了一条全中文标题的笔记，返回 `notes/note-85.md`，只打开这一条，正文第一行是原标题。

推断：
- 用户看到的那 7 条都是换新版之前写的。依据是它们的名字全是文件名的样子；按要求没有打开真实笔记。核对方法：看 `notes/note-82.md` 第三行是不是以 `# ` 开头，不是就符合推断。
- “Ubuntu 4”更像重名编号：任务开头的笔记清单按时间排，`ubuntu` 到 `ubuntu-4` 依次出现。
- “Pr 5”也更像重名编号，但把握小一些：清单里 `pr-3` 比 `pr` 更早，应是标题自带的 3，`pr-5` 不能完全排除同样的情况。

## 最小改法

只改 `sidecar/src/projects/projectStartPack.ts` 一个文件，加一个 6 行的小函数、改 1 行：没有标题时，先取正文第一行（去掉 `#`、`-`、`1.`、`**` 和反引号，最多 24 字，再长就加“…”），第一行为空才退回文件名。补丁见同目录 `proposed-fix.patch`，没有应用到产品代码。

```diff
-    title: heading?.[1].trim() ?? slug.charAt(0).toUpperCase() + slug.slice(1),
+    title: heading?.[1].trim() ?? (opening(rest) || slug.charAt(0).toUpperCase() + slug.slice(1)),
```

写入端不用改。也不建议让文件名支持中文：路径格式在三处校验（`projectStartPack.ts:24`、`projectFolder.ts:14`、`bridge.ts:74`），旧版应用也读不了，而页面已经不靠文件名显示。

## 旧笔记怎么处理

- 不改文件名，不改内容，不做迁移，只在显示时换标题。
- 引用不会断：固定（`ProjectService.ts:1295-1303`）、打开（`workerTools.ts:374-378`）都按路径找，与标题无关。补丁副本里验证过：旧笔记内容逐字不变，固定仍有效，按 `notes/note-82.md` 仍能打开。
- 显示的是正文第一行，不是当年的原标题。原标题可能还在当时会话的工具调用记录里（会话页会显示它，`src/components/transcript/toolDetail.tsx:981-987`），为此回填不值得。

改之前要知道的两个代价：

1. **每个任务开头会变长。** 同一个标题也写进每个任务开头的笔记清单。300 条合成旧笔记、第一行都超长时，清单现在约 4.6k tokens，截到 24 字约 11.3k，截到 40 字约 16.1k（应用自己的估算公式，三个数都实跑过）。这个 Project 的清单就有三百多条，几乎都是旧笔记，所以建议截到 24 字。页面的提醒线是 20k，指令、记忆和清单共用。
2. **旧的英文标题也会换成正文第一行。** 例如“Fix pr 51 keep notes”会变成那条笔记第一行的前 24 个字符。

第一行是分隔线、表格或代码块时，名字仍然不好看，例如“---”或“sh”。真实笔记里有多少是这样没有查，补丁没有为此加规则。

## 怎么验证的

- `oldBuildNotes.test.ts`（preview.7 代码）：3 项通过，并导出合成笔记 `old-notes.json`。
- `noteNames.test.ts`（当前代码）：4 项里 3 项通过，`WANTED` 失败，就是上面那条。
- 打上补丁的副本：连同现有的 `projectStartPack`、`workerTools`、`projectTidy` 测试共 38 项，37 项通过。唯一失败的是 `REPRODUCED`，它断言旧名字“Note 82”，改好后本来就该失败。
- 补丁文件通过 Prettier，能直接应用到 `6378f525b`。类型检查没有报到这个文件；副本只导出了部分目录，其他文件因缺模块报错，所以完整类型检查和 lint 留给实装时跑。
- 没有打开页面看实际效果，页面显示是按代码第 5 步确认的。

重跑方法：把两个测试文件放进对应版本副本的 `sidecar/src/projects/`，设好临时 `HOME`、`TMPDIR` 和 `T147_OLD_NOTES`（指向 `old-notes.json`），再用 `node tools/run-tests.mjs sidecar/src/projects/<文件名>`。

## 其他会写笔记的地方

- 用户在 Context 页点“Add a note”：同样的文件名规则（最多 60 位），但一直保存标题，显示正常（`projectStartPack.ts:265-286`）。
- 记忆整理移出的内容：固定写到 `notes/from-memory.md`，标题是“Moved from memory”（`projectTidy.ts:246-252`）。
- 跨 Project 复制：目前只有测试在调用，没有入口。

## 临时文件

`/private/tmp/t147.OMmEpS`，约 71 MB，另有 `/private/tmp/t147-path.txt`。内容是三份代码副本和日志，可以整个重建；依赖是链接，指向修复 Bot 选图那个任务的工作树（`thread-project-6ae201b6-t139-w312`）里的 `sidecar/node_modules`，只读使用。那个工作树先被清理的话，重跑前要重新链接一份；清理本目录时只删链接，不动它指向的内容。等用户批准后再清理。没有安装依赖，没有推送，没有改产品代码，没有读取 `sidecar/regression`。

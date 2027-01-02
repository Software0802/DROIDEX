# 清理磁盘让开发继续 · 第一批执行结果

用户同意后，锁定命令在 15:14:29–15:18:02（JST）执行了一次。执行前只读复核：清单和脚本 SHA-256 一致，空跑应删 113 项、跳过 0。

| `df -k /System/Volumes/Data` | 可用 KiB | GiB |
| --- | ---: | ---: |
| 执行前 | 2,311,040 | 2.20 |
| 执行后 | 14,457,060 | 13.79 |
| 复测 | 14,507,828 | 13.84 |

移除 113 项（98 个目录、15 个软链），跳过 0，报错 0。实际腾出 11.58 GiB。**目标 15 GiB 未达到，差约 1.2 GiB**：本批预计到 15.5 GiB 时以 4.25 GiB 起算，执行前可用已降到 2.2 GiB。

## 该保留的都在

执行前后对照：本地分支 370 个、stash 1 条、工作树 99 棵，一个没少；原有 33 棵有改动的工作树仍有改动（本任务工作树多出 `result.json`）。agy 的 a3、a4、a5、b4 及其 `node_modules` 在。`~/DROIDEX-backup-2027-01-01`、换装前资料备份、旧版应用归档、`/Applications/DROIDEX Dev.app`、应用资料和各 agent 目录共 14 处路径都在（只查存在）。`droidex-agy-audit.bDQtS5` 的四棵代码副本和日志保留。

## 还能清什么（本次未清，需另行批准）

数字是删除前测的单独可回收量，按下限看待；证据是否入库、任务是否结案尚未核实。

- 旧复验整目录（均在 `/private/tmp`）：`queue-rereview-L7Gw1e` 849 MiB、`attachment-review.fQSRch` 778、`draft-review-incr.OdOq8g` 602、`infin-t121.A5vVgh` 559、`pr7-increment-review.9UqcZV` 508、`t113` 473、`droidex-ux` 465、`project-v2-r2-review.a670d502` 436、`t124-run3.CjESF5` 407。逐项核实后清两三项可补足缺口。
- `/private/tmp/droidex-t252-home` 的 npm 缓存约 335 MiB。
- 下一批先重测：`/private/tmp/t134-walk`、`study-view`、`droidex-member-proof.lc2L2t` 和 `t173-w360` 里同结构的副本。删除前单独可回收接近 0（共享块），现在可能已能回收。
- 不像本项目的目录：包名 `lunar-swarm` 的 `lol-*`、`tide-*`、`harbor-*` 等约 2–3 GiB；`pstack-upgrade.dDOdV0` 808 MiB（内有 `tide10` 和两份 `.git`，可能有未推送内容）。

## 14:00 后空间骤降的原因

约 14:00 时可用 4.25 GiB。负责人读到约 1.2 GiB；我从 15:02 到执行前实测为 2.2–2.3 GiB。

1. **主因是交换文件，约 2 GiB。** `swapfile1`、`swapfile3` 的创建时间是 14:59。现有 4 个各 1 GiB，01:50 时记录为 2 个。14:00 时的个数没有采样，这一项由创建时间推断，数量正好能解释 4.25 到 2.2 的下降。它们由系统管理，不要手动删；内存压力下降或重启后才回收。清理后仍是 4 个，已用从 3.2 GiB 降到 2.7 GiB。**风险**：内存再吃紧会继续建交换文件，每个 1 GiB，占的是同一个 APFS 容器。
2. **同期背景增长。** 14:00 后新建的文件约 1.1 GiB，其中一部分在读到 4.25 之前就已计入，不能全算进降幅：Chrome 缓存 `~/Library/Caches/Google` 444 MiB（可重建）、新派工作树的源码检出约 250 MiB、`/private/tmp/gr` 156 MiB（不像本项目）、Node 编译缓存 57 MiB（可重建）、DROIDEX Dev 资料约 90 MiB（应用资料，保留）。
3. 没有 APFS 本地快照；已删未关的大文件只有 63 MiB。

另：`~/.codex/thread_history_1.sqlite` 已有 1.1 GiB（今天 01:22 建立，Codex 进程在写），是聊天记录，不能重建，不要清。本时段涨了多少没法测出。清理前间隔 150 秒取样，没有发现仍在快速变大的文件（最大 +2.4 MiB）；清理后几次读数稳定在 13.8 GiB 上下。

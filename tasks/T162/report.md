reproduced: yes

Project 会把已经合入 fork 集成分支的文件算到当前成员头上。合成仓库里，成员零改动显示 `Changes 744`，只改一个文件的任务在合入最新目标后显示 `770 files`。

2027-01-01 · `Software0802/DROIDEX` 的 `integration/droiedx`，远端核对提交 `c500a3ed95584464d04619f82607c5db6e9be668`。在临时 Git 仓库和隔离 Project 资料中调用实际的 `ProjectService.report()`、项目设置和 Electron Git 差异模块。界面显示逻辑通过源码核对。

## 已证实

| 合成仓库场景 | 成员页 `Changes` 的数据 | 任务页 `files` 的数据 | Git 对照 |
| --- | ---: | ---: | --- |
| 从旧基点开工，干净检出到已含 744 个共享文件的 `fork/integration/droiedx` | 744 | 汇报后 744 | 以 fork 目标为基准，0 |
| 提交一个任务文件，Project 目标分支前进到含 769 个共享文件，成员尚未合入 | 1 | 1 | 共同祖先仍是开工提交，1 |
| 同一成员合入最新 Project 目标分支 | 770 | 再次汇报前仍是 1，汇报后 770 | 与合入的目标共同祖先对比，只有 `task.txt`，1 |
| 设置基准为指向当前 fork 的本地分支，已开工成员和新成员并存 | 旧成员 744，新成员 0 | 对应汇报为 744 和 0 | 新成员开工点已经包含这 744 个文件 |
| 同一新成员随后快进合入该基准分支新增的 25 个文件 | 25 | 再次汇报前仍是 0，汇报后 25 | 以快进后的共同祖先为基准，0 |
| 把同一批共享改动纳入 `origin/HEAD`，对比分叉合并和干净快进 | 分叉合并 1，干净快进 744 | 对应汇报为 1 和 744 | 分叉合并共同祖先在成员 `HEAD` 之前，干净快进时共同祖先就是 `HEAD` |

两条失败断言分别得到 `{ live: 744, reported: 744 }`（预期两者为 0）和 `{ live: 770, reported: 770 }`（预期两者为 1）。用例核对了工作树干净，第一例打开单文件 diff 也能看到别人的新增内容，第二例 `769 + 1` 的文件来自两段独立历史。其余 2 条合成对照和 29 条现有定向测试通过。表中的 0 表示该入口没有变更数标签。

## 对比基准在哪里决定

- 开工时，`ProjectRuntime` 为新成员用 `reviewBase`、项目设置 `baseBranch` 或项目工作树的 `HEAD` 切工作树。创建时把它解析为固定 SHA `baseCommit`，继续已有成员时复用原工作树和这个 SHA。项目有集成分支且允许联网时，自动更新只取 `origin/<项目分支>`，并在项目工作树位于对应分支时尝试快进。独立命名为 `fork` 的远端需要已有对应的本地引用或另行同步。[ProjectRuntime.ts 2436–2482](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/ProjectRuntime.ts#L2436-L2482) · [threadWorkspace.ts 145–173、233–242](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/threadWorkspace.ts#L145-L173) · [自动更新逻辑](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/threadWorkspace.ts#L233-L242)
- **任务行的 `files`** 来自 `ProjectService.report()` 存入的 `worker.changedFiles`。`countChangedFiles()` 默认用存下的 `baseCommit`，只有当它是 `refs/remotes/origin/HEAD` 的祖先、该默认分支与成员 `HEAD` 有共同祖先、而且共同祖先早于成员 `HEAD` 时，才切换到这个共同祖先。随后用该基准和当前工作树比较已跟踪文件，再计入未忽略的未跟踪文件。合成仓库里的 `origin/HEAD` 指向旧 `origin/main`，因此两条失败用例实际都从旧开工 SHA 算。任务行没有可展示的 PR 时，使用最后一个有非零汇报文件数的成员。负责人对话里的最新汇报卡片也读取该快照。[ProjectService.ts 2789–2818](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/ProjectService.ts#L2789-L2818) · [threadWorkspace.ts 251–278](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/threadWorkspace.ts#L251-L278) · [TasksHome.tsx 266–281、341–347](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/TasksHome.tsx#L266-L281) · [任务行文件标签](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/TasksHome.tsx#L341-L347) · [WorkerNotices.tsx 215–229](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/WorkerNotices.tsx#L215-L229)
- **成员详情的 `Changes`、文件列表和单文件 diff** 通过 `since: baseCommit` 调 Electron 的 `scopeRange()`，那里独立实现了同一条 `origin/HEAD` 规则。成员页直接显示实时列表的长度，打开文件仍用该基准。交接页里与变更文件匹配的行数和 diff 入口也读这份实时列表。[useWorkerCheckout.ts 15–34](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/useWorkerCheckout.ts#L15-L34) · [gitDiff.cjs 245–257](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/electron/gitDiff.cjs#L245-L257) · [WorkerChanges.tsx 29–47、95–100](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/WorkerChanges.tsx#L29-L47) · [单文件入口](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/WorkerChanges.tsx#L95-L100) · [PanelPreviews.tsx 59–81](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/PanelPreviews.tsx#L59-L81)

## 基准分支设置和旧任务

设置里的 `New tasks start from` 可以让新任务一开始就带上已经合入的文件。选 `The project branch` 时，项目工作树需已更新到正确提交。也可以选指向最新 fork 提交的本地分支。当前下拉只枚举本地分支和 `origin` 的远程追踪分支，`fork/integration/droiedx` 作为独立远端引用无法直接选择。这个设置只决定新工作树的开工点，PR 目标仍是 Project 分支。已开工成员继续保留原 `baseCommit`，以后再合入新提交仍可触发虚高。[ProjectEnvironmentPage.tsx 86–121](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/src/features/projects/ProjectEnvironmentPage.tsx#L86-L121) · [projectEnvironment.ts 40–66、116–138](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/projectEnvironment.ts#L40-L66) · [新任务起点解析](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/projectEnvironment.ts#L116-L138)

修复后，工作树还在、实际目标也能确认的旧任务可沿用原开工 SHA 重新计算。实时列表在刷新后更新，任务行的汇报快照在下次汇报时更新。已经清理工作树的旧任务只剩历史快照，无法用当前目标和已删除的工作树恢复当时的未提交文件。如果要更正已有完成项，应按可核实的 PR 或提交证据处理，缺少证据时可隐藏历史文件数。[projectStateHelpers.ts 906–929](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/projectStateHelpers.ts#L906-L929)

## 最小改法

给现有的两处 Project 差异计算传入成员实际跟随的目标 ref。默认用已有的 `ProjectView.integrationBranch` 对应的分支。若实际目标是单独的 fork 远端分支，使用已明确关联的上游或为该成员保留明确的目标 ref，一次向汇报计数、文件列表和单文件 diff 传同一个值。在干净切到 fork、Project 本地分支尚未更新的用例里，必须能解析到实际的 fork ref。保留原 `baseCommit` 作为回退和下限。[projectStateHelpers.ts 841–848](https://github.com/Software0802/DROIDEX/blob/c500a3ed95584464d04619f82607c5db6e9be668/sidecar/src/projects/projectStateHelpers.ts#L841-L848)

计算 `git merge-base <目标 ref> HEAD`，如果共同祖先等于开工 SHA 或是其后代，就从共同祖先比较工作树，包括共同祖先等于 `HEAD` 的情况。目标不可解析或共同祖先不满足上述条件时，回退到存下的开工 SHA。这样目标仅前进时基准仍停在成员已纳入的提交，真正合入时才前移，干净快进后显示 0，普通合并后只显示目标之外的净文件改动，未提交和未忽略的未跟踪文件继续计入。两套入口的用例应同时转绿。用户在 Git 中自行换到未登记的分支时，程序需要一个可确认的目标引用才能判定哪些提交已经纳入目标。

## 实际项目的待确认项

这套机制能生成报告里的两个确切数字。实际项目当时的 `baseCommit`、`origin/HEAD`、成员分支操作和汇报时间未检查，因此实际经过哪一种路径属于推断。新成员若确实从最新目标提交开工且工作树干净，合成对照返回 0。单靠任务列表上的数字无法判断是切分支、快进、合并还是其他改写提交历史的操作。

## 复验入口

`reproduce.test.ts` 是隔离复验脚本。在上述提交的独立源码副本中把它复制为 `sidecar/src/projects/reportFileCount.repro.test.ts`，通过下面的定向入口运行。依赖要与该提交的 lockfile 一致。全程使用合成 Git 数据和测试工具自己的临时 HOME。

```sh
node tools/run-tests.mjs sidecar/src/projects/reportFileCount.repro.test.ts sidecar/src/projects/threadWorkspace.test.ts sidecar/src/projects/ProjectService.test.ts electron/git.test.cjs --test-reporter=tap
```

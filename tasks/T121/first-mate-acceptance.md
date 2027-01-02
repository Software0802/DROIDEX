# T121：Infin 的 first mate 怎么验收

结论：Infin 的 first mate 不逐个验收成员的“完成”。它读成员报告和程序算出的 CI 绿灯；成员的 merge card 决定合并；项目开了自动合并（autonomy）时程序直接合并，合并后程序关任务；没有合并的工作由 first mate 用 `settle_task` done 关闭并附证据。独立复审只在 Careful 档强制，Quick/Default 及不经闸门的任务跳过。

来源：Infin 最新 `816e891b9`（起点 `4bba6f4b7` 是其祖先，领先 346 提交）。第 1–4 节为源码事实，第 5 节为对照。

## 1. 职责：成员、first mate、程序
- first mate 提示词 `src/core/pi/piResources.ts:819`（`FIRSTMATE_PROMPT_CORE`）：:835 关闭已报告完成的工作（`finished` 需核验结果）；:850 “Green: the crewmate's merge card decides, never you”；:858 档位、交付、自动合并由程序从仓库设置推导。
- first mate 工具与指南：`settle_task` 的 `finished`/`released` 必须有 evidence（`src/core/orchestrator/doneClose.ts:239–243`）；`spawn_crewmate` 的 `review_of` 启动复审（`src/core/prompts/firstmateGuides.ts:47`）。
- 程序：CI 绿灯计算（`src/core/orchestrator/changeChecks.ts:88`）；合并时重查（`docs/orchestrator-contract.md:42`）。

## 2. 成员说完成后谁查什么
- 成员自查：Default 档“在最终版本检查一次”，完成前所有当前检查必须通过（`docs/delivery-rigor.md`，“What Default asks”，约 :129–213）。
- first mate 读报告和 `crew_status` 里的 CI（`piResources.ts:850`）。
- 独立复审：只在 Careful 档（`docs/delivery-rigor.md:116–128`，:789–800）。由 first mate 用 `review_of` 启动，或用户在 merge card 上点 Review carefully；复审在构建者的电脑上另开副本。
- 跳过：Quick 档无复审；答案类、个人工作区、复审任务本身不定档（`delivery-rigor.md:214–222` 规则 0）。档位由程序按规则推导，first mate 不自选（:214–236）。
- 未找到：Default 的“检查一次”在代码里的执行点，只有文档描述。

## 3. 谁合并，谁关任务
- 谁批准合并：autonomy 开时程序批准（`src/core/orchestrator/mergeAuthorization.ts:980–989` `changedWorkDecider`；:887 “the host merges by itself once the gates pass”）；autonomy 关时等用户点 merge card（`docs/tasks-and-crewmates.md:291–299`）。
- 合并后关任务：程序自动，reason `landed`（`src/core/orchestrator/settleService.ts:307` `landTaskOnce`，:413）。
- 非合并任务：first mate 用 `settle_task` done（`docs/task-record.md:991–992`）；或程序每分钟把干净且已在默认分支的原地任务关为 finished（`docs/task-record.md:296`）。
- 程序不会自动把任务标完成，除了上面两条。

## 4. 必须等用户
- 关闭 autonomy 时的 merge card；跨分支的 merge 点击（`docs/the-first-mate.md:99–101`）。
- Discard（需确认）、Drop task、Close as done（`docs/tasks-and-crewmates.md`，“Closing a task”）。
- 登录、付费、真实数据、钥匙串（`docs/delivery-rigor.md`，“What Default asks” 的 consent 段）；Always allow 与设置类按钮。

## 5. 对照 DROIDEX integration/droiedx（2e0e9b045）
现状：
- 成员用 `report` 交工（`sidecar/src/projects/workerTools.ts:241`）。
- 负责人执行 `resolve_task`（`leadTools.ts:1130–1143`，描述“after verifying its done-when check”）。程序校验 `projectStateHelpers.ts:1294–1330`：无活跃 worker、依赖已解、绑定验收条件已满足、有 worker 启动过；`ProjectService.ts:1654–1692` 置 done。
- 验收条件只能由界面设置（`bridge.ts:185–188, 641–646`）；sidecar 内未找到负责人工具调用 `setConditions`。
- 复审：`review_of` 启动 reviewer（`leadTools.ts:510, 551–559`）；独立性与过期校验（`projectProofs.ts:137–290`，`:129/:193 REVIEW_STALE_AFTER_EDIT`）。
- 合并：到默认分支需 `merge-to-main` 用户闸门（`gateNet.ts:639–641, 685–687`）；到其他分支不需用户（`ProjectRuntime.ts:1137–1145`；`mergeBases.ts:17–19`，不确定时归用户）。projects 目录内未找到程序自动合并，合并由 agent 执行命令完成。

可交给成员或程序的步骤：
1. done-when 的核验：成员运行并附证据。done-when 现为自由文本，程序无法判断，要交程序须改为可运行的检查命令。
2. integration 分支的合并：done-when 通过且无未决条件后由成员或程序执行，需项目级开关，默认分支仍保留用户闸门。
3. `resolve_task`：条件全满足且证据齐时可由程序执行。
4. 复审：只对设了复审的任务派 reviewer。

不能省的检查：
- `validateTaskResolution` 的四项程序校验。
- 默认分支合并的用户闸门，及 `mergesElsewhere` 的保守兜底。
- 复审的作者链与模型族独立性，及新提交后失效（`projectProofs.ts:137–193`）。
- 合并前重查 CI（Infin `docs/orchestrator-contract.md:42`）。
- 用户绑定的验收条件。

未确定：
- DROIDEX 是否另有自动合并路径。`sidecar/src/bot/prMerge.ts` 是 Bot 的独立流程，未追踪。
- Infin 的 Default“检查一次”是否由程序强制，见第 2 节。
- 用户给的线索已核对：`piResources.ts:750/757` 现为 loadLine/CREWMATE_LOAD_LINE（:759），`taskTools.ts:528/1113` 分别是 create_task 末尾与 update_task 的 start_now 参数，均与验收无关。

临时目录：`/private/tmp/infin-t121.A5vVgh`（Infin 浅克隆，未删）。磁盘 99%，剩余约 2.8 GiB。

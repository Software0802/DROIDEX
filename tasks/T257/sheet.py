#!/usr/bin/env python3
"""Write approval.md from manifest.json: the command, sizes, reasons and every path."""
import json, os

from cleanup import HERE, MANIFEST, WORKTREES, free_kib, root_of, sha256

G = 2**30
PREFIX = "thread-project-6ae201b6-"
WHY = {
    "droidex-agy-audit.bDQtS5": "「核对 agy 批量开发的结果」（已结案）的依赖和下载缓存；四棵代码副本和日志保留",
    "queue-recheck.aYU9q8": "队列恢复旧复验的依赖（12-31）",
    "droidex-canvas-black-fix.Cto3eVya": "设计稿黑屏修复（已结案）的测试设计稿数据",
    "droidex-canvas-black-i8nu1Y2b": "设计稿黑屏复现（已结案）的依赖、Electron 副本、缓存和测试设计稿数据",
    "t250-w418": "打包 preview.12（已结案，工作树干净）的依赖和打包输出；preview.12 已装入 /Applications",
    "droidex-t225-before.NCkhO9": "改前对照副本的依赖",
    "droidex-lead-rotation-npm": "npm 下载缓存",
    "droidex-first-mate.krS8PBeL": "「Project 记忆单独存放方案」旧验证目录的依赖和 npm 缓存",
    "queue-delivery.oy8iuFOD": "队列恢复旧复验的依赖和编译输出",
    "continue-recheck.IHWiUSFv": "限额续聊旧复验的依赖（12-31）",
    "t227-w405": "「修好设计稿打开黑屏」（已合入，工作树干净）的依赖和编译输出",
    "t168-w351": "「打包新版 DROIDEX Dev」（已结案，工作树干净）里打包副本的依赖",
}
OTHER = "旧验证目录里可重建的依赖、编译输出、下载缓存或 Electron 副本"


def main():
    with open(MANIFEST) as f:
        m = json.load(f)
    dirs = [i for i in m["items"] if i["kind"] == "dir"]
    links = [i for i in m["items"] if i["kind"] == "link"]
    by = {}
    for item in dirs:
        by.setdefault(root_of(item["path"]), []).append(item)
    free = free_kib()
    gain = m["union"] / G
    drafts = sum(i["private"] for i in dirs if i["path"].endswith("/profile/canvases")) / G
    command = (f"/usr/bin/python3 -I -B {HERE}/cleanup.py --apply --manifest-sha256 {sha256(MANIFEST)}"
               f" --script-sha256 {sha256(os.path.join(HERE, 'cleanup.py'))}")
    out = [
        "# 清理磁盘让开发继续 · 第一批删除清单（待批准）", "",
        f"现在可用 {free / 2**20:.2f} GiB（`df -k` {free:,} KiB）。本批 {len(dirs)} 个目录和 {len(links)} 个软链，"
        f"分布在 {len(by)} 个位置。预计腾出约 {gain:.1f} GiB，可用约 {free / 2**20 + gain:.1f} GiB（目标 15 GiB）。"
        "实际以执行后 df 为准；有项目被跳过、或其他成员同时在写盘时会少一些。", "",
        "## 命令（只执行一次）", "", "```sh", command, "```", "",
        "脚本只删 `tasks/T257/manifest.json` 里的确切路径，清单或脚本改过就整体拒绝执行。逐项复查，"
        "出现任一情况就跳过：有进程打开该位置的文件或以它为工作目录；有进程的命令行点名它（包括写时复制取依赖）；"
        "审批后内容变过；工作树有改动或目录里有跟踪文件；清单外有软链指向它。", "",
        "## 请特别留意", "",
        f"- 除依赖和构建产物外，本批还含隔离测试实例里的设计稿测试数据（各 `profile/canvases`，单独可回收约 {drafts:.1f} GiB）。"
        "内容是脚本生成的画面，加上从两份已保存设计稿复制的源文件；那 100 个原件目录仍在 DROIDEX Dev 应用资料里，"
        "只核对了路径存在。验收截图和记录已在项目库。不想删就驳回，我去掉这部分重出清单。",
        "- 清单里每个 `node_modules` 都查过软链：没有其他工作树在用。"
        "`agy-a5-git-files-host` 的两个依赖正被「断线重连和同时输入」的工作树使用，"
        "`agy-b4-firstmate-mem` 的依赖正被「主会话记忆单独存放」的工作树使用，都不在清单里。",
        "- `agy-audit`、`continue-recheck`、`queue-recheck` 这些旧目录自己内部指向被删依赖的软链会失效。",
        "- 本批不删整棵工作树或源码副本。盘点没有进入 `sidecar/regression`；所列目录里若有这类副本会随目录删除，仓库和分支原件不变。",
        "- 不动分支、stash、agy 的 a3/a4/a5/b4、集成工作树、进行中任务的工作树、备份、旧版应用和应用资料。", "",
        "## 按位置汇总", "",
        "“单独可回收”是只删这个位置能腾出的空间。很多依赖是 APFS 写时复制，整批一起删才释放共享块，所以总数大于各行之和。", "",
        "| 位置 | 项数 | 单独可回收 MiB | 表面占用 MiB | 理由 |", "| --- | ---: | ---: | ---: | --- |",
    ]
    for root, items in sorted(by.items(), key=lambda kv: -sum(i["private"] for i in kv[1])):
        name = os.path.basename(root).replace(PREFIX, "")
        out.append(f"| `{root}` | {len(items)} | {sum(i['private'] for i in items) / 2**20:.0f} | "
                   f"{sum(i['alloc'] for i in items) / 2**20:.0f} | {WHY.get(name, OTHER)} |")
    out += [
        "", f"各行单独可回收之和 {sum(i['private'] for i in dirs) / G:.1f} GiB；整批一起删 {gain:.1f} GiB。", "",
        "## 全部路径", "", "| 单独可回收 MiB | 路径 |", "| ---: | --- |",
    ]
    out += [f"| {i['private'] / 2**20:.0f} | `{i['path']}` |" for i in dirs]
    out += ["", "下列软链只指向本批要删的依赖，目标删掉后一起移除（目标被跳过则保留）：", ""]
    out += [f"- `{i['path']}` → `{i['target']}`" for i in links]
    out += [
        "", "## 还在查，留到下一批", "",
        f"- `{WORKTREES}{PREFIX}t186-w402`、`t234-w408`、`t235-w409` 的依赖：任务是否结案未确认，三处单独可回收约 56 MiB。",
        "- `/private/tmp/droidex-t237-npm-cache`、`/private/tmp/droidex-t252-home`（npm 缓存约 335 MiB）：任务可能还在做。",
        "- `/private/tmp/droidex-member-proof.lc2L2t`：合成仓库做的成员依赖准备验证，归属任务没查实，单独约 80 MiB。",
        "- `/private/tmp/droidex-preview12-design-lh8gNdpx`：本批只含依赖；隔离资料约 175 MiB 还没核。",
        "- 旧复验整目录（`attachment-review.fQSRch`、`queue-rereview-L7Gw1e`、`draft-review-incr.OdOq8g`、`infin-t121.A5vVgh`、"
        "`pr7-increment-review.9UqcZV`、`t78-w254`、`t113`、`droidex-ux`、`project-v2-r2-review.a670d502`、`t124-run3.CjESF5` 等），"
        "单个约 0.4–0.9 GiB，证据是否入库未核。",
        "- `/private/tmp` 下包名为 `lunar-swarm` 的 `lol-*`、`tide-*`、`harbor-*`、`t1play`、`t3`：看起来不是本项目，合计约 2–3 GiB，要不要清请另行决定。",
        "- `thread-project-6ae201b6-t188-w434`、`t254-w435`：没有依赖和构建目录，不用清。", "",
    ]
    with open(os.path.join(HERE, "approval.md"), "w") as f:
        f.write("\n".join(out))
    print(command)
    print("free GiB", free / 2**20, "gain", gain, "drafts", drafts, "dirs", len(dirs), "links", len(links), "roots", len(by))


if __name__ == "__main__":
    main()

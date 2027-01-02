#!/bin/bash
# 三组各跑一个真实测试文件，比较假 HOME 和假资料目录前后的内容。在仓库根目录运行。
# 用法：check-real-tests.sh <新的结果目录>
set -u
source "$(dirname "$0")/outside-env.sh" "$1"
FILES=(electron/gitWorktrees.test.cjs tools/electron-builder-config.test.ts sidecar/src/providers/codex/CodexProvider.test.ts)
status=0
for mode in only_home with_outside_vars; do
  before=$(snapshot)
  $mode node tools/run-tests.mjs "${FILES[@]}" --test-reporter=dot > "$OUT/$mode.log" 2>&1
  echo "$mode: run-tests 退出码 $?"
  if changed=$(diff <(echo "$before") <(snapshot)); then
    echo "$mode: 通过，假 HOME 和假资料目录没有变化"
  else
    echo "$mode: 失败，有新增或改动："; echo "$changed" | grep '^[<>]'; status=1
  fi
done
echo "残留的临时 HOME：$(ls -d "${TMPDIR:-/tmp}"/droidex-test-home-* 2>/dev/null | wc -l | tr -d ' ')"
exit $status

#!/bin/bash
# 不套沙盒，用改前和改后的脚本各跑一遍指定文件。在仓库根目录运行。
# 用法：check-suspects.sh <新的结果目录> <测试文件...>
set -u
GUARD=off
source "$(dirname "$0")/outside-env.sh" "$1"; shift
for version in after before; do
  runner=tools/run-tests.mjs
  if [ $version = before ]; then runner=tools/run-tests.before.mjs; cp "$(dirname "$0")/run-tests.before.mjs" $runner; fi
  before=$(snapshot)
  only_home node $runner "$@" --test-reporter=spec > "$OUT/$version.log" 2>&1
  echo "$version：退出码 $?，$(grep -E '^ℹ (tests|pass|fail|duration_ms) ' "$OUT/$version.log" | tr '\n' ' ')"
  grep -E '^\s*✖' "$OUT/$version.log" | sort -u
  if changed=$(diff <(echo "$before") <(snapshot)); then echo "$version：假目录没有变化"; else echo "$changed" | grep '^[<>]'; fi
done
mv tools/run-tests.before.mjs "$OUT/"

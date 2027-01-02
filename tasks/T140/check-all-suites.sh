#!/bin/bash
# 三组全量在假 HOME 下各跑一遍，比较前后内容。在仓库根目录运行。
# 用法：check-all-suites.sh <新的结果目录>
set -u
source "$(dirname "$0")/outside-env.sh" "$1"
for suite in electron frontend sidecar; do
  before=$(snapshot)
  start=$SECONDS
  with_outside_vars node tools/run-tests.mjs $suite --test-reporter=spec > "$OUT/$suite.log" 2>&1
  echo "$suite: 退出码 $?，$((SECONDS - start)) 秒，$(grep -E '^ℹ (tests|pass|fail|skipped) ' "$OUT/$suite.log" | tr '\n' ' ')"
  if changed=$(diff <(echo "$before") <(snapshot)); then echo "$suite: 假 HOME 和假资料目录没有变化"
  else echo "$suite: 有新增或改动："; echo "$changed" | grep '^[<>]'; fi
done

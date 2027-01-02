#!/bin/bash
# 测试跑到一半收到中断时，临时 HOME 也要删掉。在仓库根目录运行。
# 用法：check-interrupt.sh <新的结果目录>
set -u
source "$(dirname "$0")/outside-env.sh" "$1"
mkdir -p "$OUT/tmp"
for signal in INT TERM HUP; do
  TMPDIR="$OUT/tmp" with_outside_vars node tools/run-tests.mjs electron --test-reporter=dot > "$OUT/$signal.log" 2>&1 &
  wrapper=$!
  until ls -d "$OUT"/tmp/droidex-test-home-* > /dev/null 2>&1; do sleep 0.2; done
  sleep 1
  kill -$signal "$(pgrep -P $wrapper)"
  wait $wrapper; code=$?
  echo "$signal：退出码 $code，残留临时 HOME $(ls -d "$OUT"/tmp/droidex-test-home-* 2>/dev/null | wc -l | tr -d ' ') 个"
done

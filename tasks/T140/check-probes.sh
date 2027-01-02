#!/bin/bash
# 在临时小仓库里用指定版本的 run-tests.mjs 跑探针：每组测试看到的 HOME 和外来变量，
# 以及某组一个测试文件都没有时，会不会改跑别处的测试。在仓库根目录运行。
# 用法：check-probes.sh <新的结果目录> <run-tests.mjs 的路径>
set -u
source "$(dirname "$0")/outside-env.sh" "$1"
MINI=$(cd "$OUT" && pwd -P)/mini
mkdir -p "$MINI"/{tools,electron,src} "$MINI"/sidecar/{src/testing,elsewhere}
cp "$2" "$MINI/tools/run-tests.mjs"
cp tools/related-tests.mjs tools/test-lock.mjs "$MINI/tools/"
cp sidecar/src/testing/isolatedTestEnv.ts "$MINI/sidecar/src/testing/"
ln -s "$PWD/node_modules" "$MINI/node_modules"
ln -s "$PWD/sidecar/node_modules" "$MINI/sidecar/node_modules"
for dir in "$MINI" "$MINI/sidecar"; do echo '{}' | tee "$dir/package.json" > "$dir/tsconfig.json"; done

probe() { # $1 组名
  cat <<JS
test('$1 probe', () => {
  const profile = process.env.DROIDEX_USER_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'DROIDEX');
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, '$1-probe.txt'), 'written by a test');
  const outside = Object.keys(process.env).filter((name) => /^(DROIDEX_|BRIDGE_|XDG_|CODEX_HOME|CLAUDE_CONFIG_DIR)/.test(name));
  appendFileSync('$OUT/seen.txt', '$1: HOME 是外层的=' + (homedir() === '$OUT/home') + '，外来变量=' + (outside.join(' ') || '无') + '\n');
});
JS
}
CJS="const test = require('node:test'); const { homedir } = require('node:os'); const { join } = require('node:path'); const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');"
ESM="import test from 'node:test'; import { homedir } from 'node:os'; import { join } from 'node:path'; import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';"
{ echo "$CJS"; probe electron; } > "$MINI/electron/probe.test.cjs"
{ echo "$ESM"; probe frontend; } > "$MINI/src/probe.test.ts"
{ echo "$ESM"; probe sidecar; } > "$MINI/sidecar/src/probe.test.ts"

status=0
before=$(snapshot)
cd "$MINI"
with_outside_vars node tools/run-tests.mjs electron frontend sidecar --test-reporter=dot > "$OUT/probes.log" 2>&1
echo "探针：run-tests 退出码 $?"; cat "$OUT/seen.txt"
if changed=$(diff <(echo "$before") <(snapshot)); then echo '探针：通过，没有新增或改动'
else echo '探针：失败，有新增或改动：'; echo "$changed" | grep '^[<>]'; status=1; fi

# sidecar 组一个测试都没有，别处放一个不该跑的测试。
mv sidecar/src/probe.test.ts "$OUT/"
echo "require('node:fs').writeFileSync('$OUT/decoy-ran.txt', 'ran')" > sidecar/elsewhere/decoy.test.cjs
with_outside_vars node tools/run-tests.mjs sidecar > "$OUT/empty.log" 2>&1
code=$?
if [ -e "$OUT/decoy-ran.txt" ]; then echo "空列表：失败，跑了别处的测试（退出码 $code）"; status=1
elif [ $code -eq 0 ]; then echo '空列表：失败，什么都没跑却报成功'; status=1
else echo "空列表：通过，退出码 $code：$(tail -1 "$OUT/empty.log")"; fi
exit $status

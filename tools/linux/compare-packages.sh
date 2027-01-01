#!/bin/bash
# The walkthrough only says something about the delivered package if the two
# differ in the entry file alone. compare-packages.sh <delivered.deb> <walk.deb>
set -euo pipefail
work=$(mktemp -d)
for side in delivered walk; do
  deb=$1
  [ "$side" = delivered ] || deb=$2
  dpkg-deb -R "$deb" "$work/$side"
  resources="$work/$side/opt/droidex-dev/resources"
  npx --no-install asar extract "$resources/app.asar" "$work/$side-app"
  rm "$resources/app.asar"
done

# The changelog carries the time of packaging.
diff -r --no-dereference -x md5sums -x control -x 'changelog*' "$work/delivered" "$work/walk"
diff <(grep -v '^Installed-Size' "$work/delivered/DEBIAN/control") \
  <(grep -v '^Installed-Size' "$work/walk/DEBIAN/control")
diff -r -x package.json -x walk.cjs "$work/delivered-app" "$work/walk-app"
[ -f "$work/walk-app/walk.cjs" ] && [ ! -e "$work/delivered-app/walk.cjs" ]
node - "$work/delivered-app/package.json" "$work/walk-app/package.json" <<'JS'
const assert = require('node:assert/strict');
const [delivered, walk] = process.argv.slice(2).map((file) => require(file));
assert.equal(walk.main, 'walk.cjs');
assert.deepEqual({ ...walk, main: delivered.main }, delivered);
JS
echo 'the packages differ only in the walkthrough entry'

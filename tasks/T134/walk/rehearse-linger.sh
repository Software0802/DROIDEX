#!/bin/bash
# A fake app whose child runs from outside the bundle and outlives it by 70s.
# The replacer must not swap until that child has gone.
set -u
fake="$(mktemp -d /private/tmp/t134-walk/linger-XXXXXX)"
root="$(cd "$(dirname "$0")/../../.." && pwd -P)"
app="$fake/DROIDEX Dev.app"
cp -c -R "/private/tmp/t134-walk/apps/p7/DROIDEX Dev.app" "$app"
mkdir -p "$fake/data"
echo x >"$fake/data/file"
# exec keeps the child, and argv0 makes the parent look like the bundle's process.
bash -c 'sleep 80 & exec -a "$1" sleep 10' _ "$app/Contents/MacOS/DROIDEX Dev" &
sleep 1
"$root/tools/preview/replace.sh" "$app" \
  "$root/release/stage-6378f525b-CIvZVJ/mac-arm64/DROIDEX Dev.app" \
  1.8.4-preview.9 6378f525b32d8a89d0d02bbad0c653b5b717db63 "$fake/data" "$fake/log"
echo "exit $?"
cut -c1-200 "$fake/log"
plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist"

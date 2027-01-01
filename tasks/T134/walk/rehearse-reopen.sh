#!/bin/bash
# The app is opened again while the data is being copied. The replacer must wait
# for the second quit, then swap.
set -u
fake="$(mktemp -d /private/tmp/t134-walk/reopen-XXXXXX)"
root="$(cd "$(dirname "$0")/../../.." && pwd -P)"
app="$fake/DROIDEX Dev.app"
cp -c -R "/private/tmp/t134-walk/apps/p7/DROIDEX Dev.app" "$app"
mkdir -p "$fake/data" "$fake/shim"
echo x >"$fake/data/file"
# A slow cp that, the first time, starts the fake app again before copying.
cat >"$fake/shim/cp" <<SHIM
#!/bin/bash
if [ ! -e "$fake/shim/done" ]; then
  : >"$fake/shim/done"
  bash -c 'exec -a "\$1" sleep 20' _ "$app/Contents/MacOS/DROIDEX Dev" >/dev/null 2>&1 &
  sleep 3
fi
exec /bin/cp "\$@"
SHIM
chmod +x "$fake/shim/cp"
bash -c 'exec -a "$1" sleep 8' _ "$app/Contents/MacOS/DROIDEX Dev" &
sleep 1
PATH="$fake/shim:$PATH" "$root/tools/preview/replace.sh" "$app" \
  "$root/release/stage-6378f525b-CIvZVJ/mac-arm64/DROIDEX Dev.app" \
  1.8.4-preview.9 6378f525b32d8a89d0d02bbad0c653b5b717db63 "$fake/data" "$fake/log"
echo "exit $?"
cut -c1-200 "$fake/log"
plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist"
ls "$fake"

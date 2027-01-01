# Shared by the replacer rehearsals: a fake app, fake data, and an lsappinfo that
# reports only the copies a rehearsal opens, never the user's running app.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
new="$root/release/stage-6378f525b-CIvZVJ/mac-arm64/DROIDEX Dev.app"

setup() {
  export fake="$(mktemp -d "/private/tmp/t134-walk/$1-XXXXXX")"
  export app="$fake/DROIDEX Dev.app"
  cp -c -R "/private/tmp/t134-walk/apps/p7/DROIDEX Dev.app" "$app"
  mkdir -p "$fake/data" "$fake/shim"
  echo x >"$fake/data/file"
  cat >"$fake/shim/lsappinfo" <<'SHIM'
#!/bin/bash
pid="$(cat "$fake/open" 2>/dev/null)"
if [ "$1" = find ]; then
  kill -0 "$pid" 2>/dev/null && echo 'ASN:0x0-0x1-"Fake":'
else
  echo "    pid = $pid type=\"Foreground\""
fi
SHIM
  chmod +x "$fake/shim/lsappinfo"
}

# A copy opened from somewhere else: only its identifier gives it away.
open_elsewhere() {
  sleep "$1" >/dev/null 2>&1 &
  echo $! >"$fake/open"
}

# A process that looks as if it runs from the installed bundle.
open_installed() {
  bash -c 'exec -a "$1" sleep "$2"' _ "$app/Contents/MacOS/DROIDEX Dev" "$1" >/dev/null 2>&1 &
}

replacer() {
  PATH="$fake/shim:$PATH" "$root/tools/preview/replace.sh" "$app" "$new" \
    1.8.4-preview.9 6378f525b32d8a89d0d02bbad0c653b5b717db63 "$fake/data" "$fake/log"
}

# What can still be opened as an app, and what the log says.
result() {
  cut -c1-220 "$fake/log"
  echo "installed: $(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")"
  codesign --verify --deep --strict "$app" && echo "installed signature ok"
  (cd "$fake" && echo "bundles:" && ls -d ./*/Contents 2>/dev/null; echo "closed copies:"; ls -d ./*/Contents.off 2>/dev/null)
  (cd "$fake" && ls -d data*)
}

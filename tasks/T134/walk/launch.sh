#!/bin/bash
# launch.sh <hidden test copy .app> <sandbox home> <debug port>
# Starts a packaged test copy in a sandbox, with the stand-in Codex and no network.
set -eu
app="$(cd "$1" && pwd -P)"; home="$2"; port="$3"
case "$home" in /private/tmp/droidex-preview-test-*) ;; *) echo "bad home" >&2; exit 2 ;; esac
test "$(plutil -extract LSUIElement raw -o - "$app/Contents/Info.plist")" = true
here="$(cd "$(dirname "$0")" && pwd -P)"
node=/opt/homebrew/Cellar/node@22/22.23.4_2/bin/node
real="$HOME"
mkdir -p "$home/tmp" "$home/bin"; cp "$here/fake-codex.mjs" "$home/bin/codex.mjs"; chmod +x "$home/bin/codex.mjs"
ln -sf codex.mjs "$home/bin/codex"
# The composer stays locked until a Droid CLI and key exist; a version-only stub does.
printf '#!/bin/sh\n[ "$1" = --version ] && echo 9.9.9\nexit 0\n' > "$home/bin/droid"; chmod +x "$home/bin/droid"; echo "$port" > "$home/walk"
mkdir -p "$home/.factory"; : > "$home/.factory/auth.v2.key"  # presence is all the sign-in check reads
# The app takes PATH from the login shell; keep the stand-ins ahead of any real gh.
printf 'PATH="$HOME/bin:$PATH"\n' > "$home/.profile"
cd "$home"
cat > test.sb <<'PROFILE'
(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny process-exec (literal "/usr/bin/security") (subpath "/opt/homebrew") (subpath "/usr/local"))
(allow process-exec (literal (param "NODE")))
(allow process-exec (with no-sandbox) (literal "/bin/ps"))
(deny mach-lookup (global-name-regex #"^com\.apple\.(securityd|secd)"))
(deny file-read* file-write* (subpath (param "PERSONAL")) (subpath "/Library/Keychains"))
(allow file-read* (subpath (param "PACKAGE")))
(deny file-write* (subpath (param "PACKAGE")))
PROFILE
params=(-D "PERSONAL=$real" -D "PACKAGE=$app" -D "NODE=$node")
parent="$(dirname "$app")"
while [[ "$parent" == "$real" || "$parent" == "$real/"* ]]; do
  key="PARENT${#params[@]}"; params+=(-D "$key=$parent")
  echo "(allow file-read-metadata (literal (param \"$key\")))" >> test.sb
  parent="$(dirname "$parent")"
done
( env -i HOME="$home" TMPDIR="$home/tmp/" SHELL=/bin/sh PATH="$home/bin:/usr/bin:/bin:/usr/sbin:/sbin" LANG=en_US.UTF-8 \
  CODEX_PATH="$home/bin/codex.mjs" DROID_PATH="$home/bin/droid" FACTORY_API_KEY=fk-stand-in \
  /usr/bin/sandbox-exec "${params[@]}" -f test.sb \
  "$app/Contents/MacOS/DROIDEX Dev" --use-mock-keychain --no-sandbox </dev/null >>"$home/app.log" 2>&1; echo "exit code $?" >>"$home/app.log" ) >/dev/null 2>&1 &
sleep 1; pgrep -n -f "$app/Contents/MacOS/DROIDEX Dev" > "$home/app.pid"; echo "pid $(cat "$home/app.pid") port $port"

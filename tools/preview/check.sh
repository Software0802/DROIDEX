#!/bin/bash
set -eu
# Run only the independently signed hidden test copy, never the candidate.
app="$(cd "$1" && pwd -P)"
test "$(plutil -extract LSUIElement raw -o - "$app/Contents/Info.plist")" = true
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = app.software0802.droidex.dev
codesign --verify --deep --strict "$app"
tmp=""
if [[ -n "${DROIDEX_PROJECT_CLEANUP_ROOT:-}" ]]; then
  tmp="$(node "$(dirname "$0")/../project-cleanup-resources.cjs")"
fi
if [[ -z "$tmp" ]]; then tmp="$(mktemp -d /private/tmp/droidex-preview-test-XXXXXXXX)"; fi
cd "$tmp"
echo "$tmp"
mkdir tmp
cat > test.sb <<'PROFILE'
(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny process-exec (literal "/usr/bin/security") (subpath "/opt/homebrew") (subpath "/usr/local"))
(deny mach-lookup (global-name-regex #"^com\.apple\.(securityd|secd)"))
(deny file-read* file-write* (subpath (param "PERSONAL")) (subpath "/Library/Keychains"))
(allow file-read* (subpath (param "PACKAGE")))
(deny file-write* (subpath (param "PACKAGE")))
PROFILE
# Resolving the helper executable needs metadata on the bundle's ancestors.
params=(-D "PERSONAL=$HOME" -D "PACKAGE=$app")
parent="$(dirname "$app")"
while [[ "$parent" == "$HOME" || "$parent" == "$HOME/"* ]]; do
  key="PARENT${#params[@]}"
  params+=(-D "$key=$parent")
  echo "(allow file-read-metadata (literal (param \"$key\")))" >> test.sb
  parent="$(dirname "$parent")"
done
launch() {
  local code=0
  log="$(mktemp "$tmp/launch-XXXXXXXX")"
  # Seatbelt denies fstat on inherited descriptors under the caller's HOME.
  env -i HOME="$tmp" TMPDIR="$tmp/tmp/" SHELL=/bin/sh PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 "$@" \
    /usr/bin/sandbox-exec "${params[@]}" -f test.sb \
    "$app/Contents/MacOS/DROIDEX Dev" --use-mock-keychain --no-sandbox \
    </dev/null >"$log" 2>&1 || code=$?
  cat "$log"
  echo "exit $code"
  return "$code"
}
healthy() {
  launch "$@"
  grep -q '^loaded DROIDEX Dev$' "$log"
  grep -q '^quit DROIDEX Dev$' "$log"
}
support="$tmp/Library/Application Support"
others=("DROIDEX" "DROIDEX Preview" "DROIDEX Preview 2" "DROIDEX Preview 3")
for name in "${others[@]}"; do mkdir -p "$support/$name"; echo "$name" > "$support/$name/sentinel"; done
mkdir -p .factory/droidex; echo mine > .factory/droidex/sentinel
# A linked data folder could lead into another DROIDEX.
ln -s DROIDEX "$support/DROIDEX Dev"
code=0; launch || code=$?
test "$code" -eq 1; grep -q 'refused startup' "$log"; rm "$support/DROIDEX Dev"
# An inherited data folder is ignored: the folder is fixed.
healthy DROIDEX_USER_DATA_DIR="$support/DROIDEX" DROIDEX_HISTORY_DIR="$tmp/.factory/droidex"
touch "$support/DROIDEX Dev/keep"
healthy
test -f "$support/DROIDEX Dev/keep"; test -d "$support/DROIDEX Dev/history"
for name in "${others[@]}"; do test "$(ls -A "$support/$name")" = sentinel; test "$(cat "$support/$name/sentinel")" = "$name"; done
test "$(ls -A .factory/droidex)" = sentinel
echo "check passed"

#!/bin/bash
set -eu
# Run only the independently signed hidden test copy, never the candidate.
app="$(cd "$1" && pwd -P)"
test "$(plutil -extract LSUIElement raw -o - "$app/Contents/Info.plist")" = true
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = app.software0802.droidex.preview4
codesign --verify --deep --strict "$app"
tmp="$(mktemp -d /private/tmp/droidex-preview-test-XXXXXXXX)"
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
    "$app/Contents/MacOS/DROIDEX Preview 4" --use-mock-keychain --no-sandbox \
    </dev/null >"$log" 2>&1 || code=$?
  cat "$log"
  echo "exit $code"
  return "$code"
}
healthy() {
  launch "$@"
  grep -q '^loaded DROIDEX Preview 4$' "$log"
  grep -q '^quit DROIDEX Preview 4$' "$log"
}
support="$tmp/Library/Application Support"
mkdir -p "$support/DROIDEX" "$support/DROIDEX Preview/Profile" "$support/DROIDEX Preview 2/Profile" "$support/DROIDEX Preview 3/Profile" "$support/DROIDEX Preview Smoke" .factory other
touch other/sentinel
ln -s "Library/Application Support/DROIDEX" alias
ln -s .factory factory-alias
for dir in relative "$support/DROIDEX" "$support/DROIDEX Preview/Profile" "$support/DROIDEX Preview 2/Profile" "$support/DROIDEX Preview 3/Profile" "$support/DROIDEX Preview Smoke" "$tmp/.factory" "$tmp/factory-alias/new" "$tmp/alias/new" "$tmp/other"; do
  code=0
  launch DROIDEX_USER_DATA_DIR="$dir" || code=$?
  if [ "$code" -gt 1 ]; then exit "$code"; fi
  test "$code" -eq 1
  grep -q 'Preview refused startup\.' "$log"
  test ! -e "$dir/onboarding.json"
done
test ! -e alias/new
test -z "$(ls -A .factory)"
test -z "$(ls -A "$support/DROIDEX Preview 2/Profile")"
test -z "$(ls -A "$support/DROIDEX Preview 3/Profile")"
test -z "$(ls -A "$support/DROIDEX Preview Smoke")"
test "$(ls -A other)" = sentinel
healthy
touch "Library/Application Support/DROIDEX Preview 4/Profile/keep"
healthy
test -f "Library/Application Support/DROIDEX Preview 4/Profile/keep"
healthy DROIDEX_USER_DATA_DIR="$tmp/custom profile" DROIDEX_HISTORY_DIR="$tmp/other"
test "$(ls -A other)" = sentinel
test -d "Library/Application Support/DROIDEX Preview 4/Profile/history"
test -d "custom profile/history"

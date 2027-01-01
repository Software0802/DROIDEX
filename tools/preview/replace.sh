#!/bin/bash
# Waits for an installed preview to quit, then puts a new build in its place.
# replace.sh <installed .app> <new .app> <version> <commit> <data folder> <log file>
# Every path is explicit, so a rehearsal can never reach the real app.
# It never starts the app and never deletes: the old app and a copy of the data stay.
set -u
[ "$#" -eq 6 ] || { echo "usage: replace.sh app new-app version commit data log" >&2; exit 2; }
app="$1" new="$2" version="$3" commit="$4" data="$5" log="$6"
id=app.software0802.droidex.dev
stamp="$(date +%Y%m%d-%H%M%S)"
# None of these end in .app, so macOS never sees two apps with one identifier.
incoming="$app.incoming-$stamp" previous="$app.previous-$stamp" failed="$app.failed-$stamp"
backup="$data.before-$version-$stamp"

say() { echo "$(date '+%F %T') $*" >>"$log"; }
stop() { say "STOPPED: $*"; exit 1; }

# Processes are matched by where they run from: test copies share the app's name.
running() {
  ps -axo pid=,command= | awk -v prefix="$app/Contents/" \
    '{ pid = $1; sub(/^ *[0-9]+ +/, ""); if (index($0, prefix) == 1) print pid }'
}

verified() {
  local bundle="$1" plist="$1/Contents/Info.plist"
  [ "$(plutil -extract CFBundleIdentifier raw -o - "$plist" 2>/dev/null)" = "$id" ] ||
    { say "wrong identifier in $bundle"; return 1; }
  [ "$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null)" = "$version" ] ||
    { say "wrong version in $bundle"; return 1; }
  grep -a -q "\"previewSource\": *\"$commit\"" "$bundle/Contents/Resources/app.asar" ||
    { say "wrong commit in $bundle"; return 1; }
  codesign --verify --deep --strict "$bundle" >>"$log" 2>&1 ||
    { say "bad signature in $bundle"; return 1; }
}

# Whatever ends this script, something must be left at the app's path.
restore() {
  if [ ! -e "$app" ] && [ -e "$previous" ]; then
    mv "$previous" "$app" && say "put the old app back" || say "COULD NOT put back $previous"
  fi
}
trap restore EXIT
trap 'exit 1' INT TERM HUP

say "waiting to replace $app with $version ($commit)"
[ -d "$app/Contents" ] || stop "no app at $app"
[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$id" ] ||
  stop "$app is another app"
verified "$new" || stop "the new build does not check out; nothing was changed"

# The user quits when it suits them. A day without that ends the wait.
waited=0
while :; do
  while [ -n "$(running)" ]; do
    [ "$waited" -lt 86400 ] || stop "the app was still running after a day; nothing was changed"
    sleep 2
    waited=$((waited + 2))
  done
  sleep 5 # a restart from inside the app comes back within this
  [ -n "$(running)" ] || break
done
say "the app has quit"

ditto "$new" "$incoming" >>"$log" 2>&1 || stop "could not copy the new build; nothing was changed"
verified "$incoming" || stop "the copy does not check out; the old app is untouched"
if [ -d "$data" ]; then
  # An APFS clone takes no room until either side changes.
  cp -c -R "$data" "$backup" >>"$log" 2>&1 || stop "could not back up the data; the old app is untouched"
  say "data copied to $backup"
fi
[ -z "$(running)" ] || stop "the app was opened again; the old app is untouched"
mv "$app" "$previous" >>"$log" 2>&1 || stop "could not move the old app; it is untouched"
if mv "$incoming" "$app" >>"$log" 2>&1 && verified "$app"; then
  say "DONE: $version is in place. Old app kept at $previous"
  exit 0
fi
[ ! -e "$app" ] || mv "$app" "$failed" >>"$log" 2>&1
restore
stop "the new app did not check out in place; the old one is back"

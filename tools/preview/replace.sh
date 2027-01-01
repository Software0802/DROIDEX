#!/bin/bash
# Waits for an installed preview to quit, then puts a new build in its place.
# replace.sh <installed .app> <new .app> <version> <commit> <data folder> <log file>
# Every path is explicit, so a rehearsal can never reach the real app.
# It never starts the app and never deletes: the old app and a copy of the data stay.
# Only the installed path ever holds Contents/. macOS may open the newest version of
# an identifier wherever it lies, so every other copy is kept as Contents.off.
set -u
[ "$#" -eq 6 ] || { echo "usage: replace.sh app new-app version commit data log" >&2; exit 2; }
app="$1" new="$2" version="$3" commit="$4" data="$5" log="$6"
id=app.software0802.droidex.dev
stamp="$(date +%Y%m%d-%H%M%S)"
incoming="$app.incoming-$stamp" previous="$app.previous-$stamp" failed="$app.failed-$stamp"

say() { echo "$(date '+%F %T') $*" >>"$log"; }
stop() { say "STOPPED: $*"; exit 1; }

# The running copies macOS knows by this identifier, wherever they were opened from.
open_copies() {
  local asn
  for asn in $(lsappinfo find bundleID="$id" | grep -oE 'ASN:0x[0-9a-f]+-0x[0-9a-f]+'); do
    lsappinfo info -only pid "$asn" | sed -n 's/.*pid = \([0-9]*\).*/\1/p'
  done
}

# "app <pid> <started>" for each process of a running copy or of the installed bundle,
# "left <pid> <started>" for their descendants. An agent's CLI runs from outside the
# bundle and can outlive the app, so descendants in $seen still count.
seen=""
processes() {
  LC_ALL=C ps -axo pid=,ppid=,lstart=,command= |
    APP="$app/Contents/" SEEN="$seen" OPEN="$(open_copies)" awk '
    BEGIN {
      n = split(ENVIRON["SEEN"], list, "\n"); for (i = 1; i <= n; i++) old[list[i]] = 1
      n = split(ENVIRON["OPEN"], list, "\n"); for (i = 1; i <= n; i++) app[list[i]] = 1
    }
    {
      parent[$1] = $2
      key[$1] = $1 " " $3 " " $4 " " $5 " " $6 " " $7
      if (key[$1] in old) mine[$1] = 1
      pid = $1
      for (i = 1; i <= 7; i++) sub(/^ *[^ ]+/, "")
      sub(/^ +/, "")
      if (index($0, ENVIRON["APP"]) == 1) app[pid] = 1
    }
    END {
      for (p in parent)
        for (q = p; q > 1; q = parent[q])
          if (q in app || q in mine) { print (p in app ? "app " : "left ") key[p]; break }
    }'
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

# Without a Contents folder nothing can open a copy by mistake.
hide() {
  [ ! -d "$1/Contents" ] || mv "$1/Contents" "$1/Contents.off" >>"$log" 2>&1 ||
    say "could not close $1; do not open it"
}

# The names of what is still running, such as "2 claude 1 zsh".
names() {
  ps -o comm= -p "$(printf '%s\n' "$1" | awk '{ print $2 }' | paste -sd, -)" |
    sed 's|.*/||' | sort | uniq -c | tr -s ' \n' ' '
}

# Returns once the app and what it started have gone. The user quits when it
# suits them; a day of waiting, across every attempt, ends it.
waited=0
wait_for_quit() {
  local found lingering=0
  while :; do
    found="$(processes)"
    seen="$(printf '%s\n' "$found" | cut -d' ' -f2-)"
    if [ -z "$found" ]; then
      sleep 5 # a restart from inside the app comes back within this
      [ -n "$(processes)" ] || break
      continue
    fi
    case "$found" in
      app\ * | *$'\n'app\ *) lingering=0 ;;
      *)
        [ $((lingering % 600)) -ne 60 ] || say "the app has quit; still waiting for:$(names "$found")"
        lingering=$((lingering + 2))
        ;;
    esac
    [ "$waited" -lt 86400 ] || stop "still running after a day:$(names "$found"); nothing was changed"
    sleep 2
    waited=$((waited + 2))
  done
  seen=""
}

say "asked to replace $app with $version ($commit)"
[ -d "$app/Contents" ] || stop "no app at $app"
[ -d "$data" ] || stop "no data folder at $data; nothing was changed"
[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = "$id" ] ||
  stop "$app is another app"
verified "$new" || stop "the new build does not check out; nothing was changed"
# Copying now leaves only the data copy and a few renames for after the quit.
mkdir "$incoming" && ditto "$new/Contents" "$incoming/Contents.off" >>"$log" 2>&1 &&
  diff -rq --no-dereference "$new/Contents" "$incoming/Contents.off" >>"$log" 2>&1 ||
  stop "could not copy the new build; the old app is untouched"
say "new build staged at $incoming"
say "waiting for the app to quit"

wait_for_quit
say "the app and its background processes have quit"
# An APFS clone takes no room until either side changes.
backup="$data.before-$version-$stamp"
cp -c -R "$data" "$backup" >>"$log" 2>&1 &
copy=$!
opened=""
while [ -z "$opened" ] && kill -0 "$copy" 2>/dev/null; do
  opened="$(processes)"
  sleep 0.2
done
[ -z "$opened" ] || kill "$copy" 2>/dev/null
wait "$copy"
copied=$?
[ -n "$opened" ] || opened="$(processes)"
if [ -n "$opened" ]; then
  [ ! -e "$backup" ] || mv "$backup" "$backup.not-clean" >>"$log" 2>&1
  stop "the app was opened during the data copy:$(names "$opened"); the old app is untouched. Start the replacement again"
fi
[ "$copied" -eq 0 ] || stop "could not back up the data; the old app is untouched"
say "data copied to $backup"
mv "$app" "$previous" >>"$log" 2>&1 || stop "could not move the old app; it is untouched"
if mv "$incoming/Contents.off" "$incoming/Contents" >>"$log" 2>&1 &&
  mv "$incoming" "$app" >>"$log" 2>&1 && verified "$app"; then
  hide "$previous"
  say "DONE: $version is in place. Old app kept at $previous"
  exit 0
fi
hide "$incoming"
if [ -e "$app" ] && mv "$app" "$failed" >>"$log" 2>&1; then hide "$failed"; fi
restore
stop "the new app did not check out in place; the old one is back"

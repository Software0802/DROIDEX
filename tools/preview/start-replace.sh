#!/bin/bash
# Hands replace.sh to launchd, so it outlives the app that asked for it.
# start-replace.sh <installed .app> <new .app> <version> <commit> <data folder> <log file> [asar-sha256]
# The log's folder also takes the job file. The job runs once.
set -eu
[ "$#" -eq 6 ] || [ "$#" -eq 7 ] || { echo "usage: start-replace.sh app new-app version commit data log [asar-sha256]" >&2; exit 2; }
for path in "$1" "$2" "$5" "$6"; do
  case "$path" in /*) ;; *) echo "paths must be absolute: $path" >&2; exit 2 ;; esac
done
here="$(cd "$(dirname "$0")" && pwd -P)"
label="app.software0802.droidex.dev.replace.$(date +%Y%m%d%H%M%S)"
job="$(dirname "$6")/$label.plist"
plutil -create xml1 "$job"
plutil -insert Label -string "$label" "$job"
plutil -insert RunAtLoad -bool true "$job"
plutil -insert ProgramArguments -array "$job"
i=0
for arg in /bin/bash "$here/replace.sh" "$@"; do
  plutil -insert "ProgramArguments.$i" -string "$arg" "$job"
  i=$((i + 1))
done
launchctl bootstrap "gui/$(id -u)" "$job"
echo "started $label; log: $6"
echo "cancel: launchctl bootout gui/$(id -u)/$label"

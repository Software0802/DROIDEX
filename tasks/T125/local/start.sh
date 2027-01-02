#!/bin/bash
# start.sh <scratch dir>: a hidden instance with its own HOME and profile, and
# stand-in agents only. Runs in the foreground.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
root=$1
mkdir -p "$root/home" "$root/data" "$root/bin"
ln -sf "$(node -p process.execPath)" "$root/bin/node"
printf '#!/bin/sh\n[ "$1" = --version ] && { echo 9.9.9; exit 0; }\nexit 1\n' >"$root/bin/stub"
chmod +x "$root/bin/stub"
stubs=()
for name in DROID CLAUDE DEVIN OPENCODE COPILOT_CLI GROK AGY; do stubs+=("${name}_PATH=$root/bin/stub"); done
cd "$root"
exec env -i HOME="$root/home" TMPDIR=/tmp USER="$USER" LANG=en_US.UTF-8 SHELL=/usr/bin/false \
  PATH="$root/bin:/usr/bin:/bin:/usr/sbin" DROIDEX_USER_DATA_DIR="$root/data" \
  CODEX_PATH="$repo/tools/linux/fake-codex.mjs" "${stubs[@]}" \
  "$repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" "$repo/tasks/T125/local/entry.cjs"

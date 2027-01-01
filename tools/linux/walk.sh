#!/bin/bash
# Installs the walkthrough package and drives it with Playwright, against the
# fake Codex. walk.sh <walk-package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
sudo apt-get install -y "$(realpath "$1")" 2>&1 | tee "$EVIDENCE_DIR/install.log"
start_desktop
start_tray_host
export DROIDEX_WALK_TRAY_ITEM=$tray_item

# A config folder of its own: the app has to follow XDG_CONFIG_HOME.
export XDG_CONFIG_HOME
XDG_CONFIG_HOME=$(mktemp -d)
export CODEX_PATH="$here/fake-codex.mjs"
export DROIDEX_WALK_PORT=4110

# Remote's two halves, on this machine: the relay, and the page a phone opens.
export DROIDEX_WALK_RELAY_URL=ws://127.0.0.1:4111
export DROIDEX_WALK_CLIENT_URL=http://localhost:4112
VITE_REMOTE_RELAY_URL="$DROIDEX_WALK_RELAY_URL" \
  npx vite build --config remote-web/vite.config.ts >"$EVIDENCE_DIR/web-client.log" 2>&1
npx vite preview --config remote-web/vite.config.ts --port 4112 \
  >>"$EVIDENCE_DIR/web-client.log" 2>&1 &
servers=($!)
servers+=("$tray_host_pid")
WRANGLER_SEND_METRICS=false npx --yes wrangler@4 dev --config relay/wrangler.jsonc \
  --ip 127.0.0.1 --port 4111 --var "WEB_ORIGIN:$DROIDEX_WALK_CLIENT_URL" \
  >"$EVIDENCE_DIR/relay.log" 2>&1 &
servers+=($!)
trap 'kill "${servers[@]}" 2>/dev/null || true' EXIT
until_ok 60 curl -fs "$DROIDEX_WALK_CLIENT_URL"
until_ok 120 curl -s http://127.0.0.1:4111

start_app app
npx playwright test -c "$here/playwright.config.mjs"

[ -d "$XDG_CONFIG_HOME/DROIDEX Dev" ] || fail 'the data is not under XDG_CONFIG_HOME'
[ ! -e "$HOME/Library" ] || fail 'the app created a macOS folder'
xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)"
xdotool key --clearmodifiers ctrl+q
expect_clean_exit
echo 'walkthrough passed' | tee "$EVIDENCE_DIR/result.txt"

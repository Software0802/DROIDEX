#!/bin/bash
# Installs the walkthrough package and drives it with Playwright, against the
# fake Codex. walk.sh <walk-package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
sudo apt-get install -y "$(realpath "$1")" 2>&1 | tee "$EVIDENCE_DIR/install.log"
start_desktop

# A config folder of its own: the app has to follow XDG_CONFIG_HOME.
export XDG_CONFIG_HOME
XDG_CONFIG_HOME=$(mktemp -d)
export CODEX_PATH="$here/fake-codex.mjs"
export DROIDEX_WALK_PORT=4110
start_app app
npx playwright test -c "$here/playwright.config.mjs"

[ -d "$XDG_CONFIG_HOME/DROIDEX Dev" ] || fail 'the data is not under XDG_CONFIG_HOME'
[ ! -e "$HOME/Library" ] || fail 'the app created a macOS folder'
xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)"
xdotool key --clearmodifiers ctrl+q
expect_clean_exit
echo 'walkthrough passed' | tee "$EVIDENCE_DIR/result.txt"

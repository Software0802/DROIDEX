#!/bin/bash
# Installs the walkthrough package and drives it with Playwright, against the
# fake Codex and Droid. walk.sh <walk-package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
sudo apt-get install -y "$(realpath "$1")" 2>&1 | tee "$EVIDENCE_DIR/install.log"
start_desktop

export CODEX_PATH="$here/fake-codex.mjs"
export DROIDEX_WALK_PORT=4110

# A config folder of its own: the app has to follow XDG_CONFIG_HOME.
new_profile() {
  export XDG_CONFIG_HOME
  XDG_CONFIG_HOME=$(mktemp -d)
}

# Starts the app, runs one spec against it and quits it. run <name> <spec>
run() {
  export DROIDEX_WALK_RUN=$1
  start_app "$1"
  npx playwright test -c "$here/playwright.config.mjs" "$2"
  xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)"
  xdotool key --clearmodifiers ctrl+q
  expect_clean_exit
}

export DROIDEX_WALK_REPOSITORY="$HOME/walk-repository"
git init -q -b main "$DROIDEX_WALK_REPOSITORY"
git -C "$DROIDEX_WALK_REPOSITORY" -c user.name=walk -c user.email=walk@example.invalid \
  commit -q --allow-empty -m first

new_profile
run app walk.spec.mjs
[ -d "$XDG_CONFIG_HOME/DROIDEX Dev" ] || fail 'the data is not under XDG_CONFIG_HOME'
[ ! -e "$HOME/Library" ] || fail 'the app created a macOS folder'
git -C "$DROIDEX_WALK_REPOSITORY" worktree list | tee "$EVIDENCE_DIR/worktrees.txt"
[ "$(wc -l <"$EVIDENCE_DIR/worktrees.txt")" = 2 ] || fail 'the new chat made no worktree'

# The Factory API key: saved and read back with the keyring, refused without one.
export DROID_PATH="$here/fake-droid.sh"
export DROIDEX_WALK_KEY=fk-walk-not-a-real-key
new_profile
key="$XDG_CONFIG_HOME/DROIDEX Dev/factory-api-key.bin"
DROIDEX_WALK_KEYS=save run keys-save keys.spec.mjs
[ -f "$key" ] || fail 'the key was not saved'
if grep -q "$DROIDEX_WALK_KEY" "$key"; then fail 'the key is on disk in plain text'; fi
DROIDEX_WALK_KEYS=saved run keys-saved keys.spec.mjs

# Chromium does not recognise this desktop, and so has no keyring to use.
unset XDG_CURRENT_DESKTOP
new_profile
key="$XDG_CONFIG_HOME/DROIDEX Dev/factory-api-key.bin"
DROIDEX_WALK_KEYS=refuse run keys-refuse keys.spec.mjs
[ ! -e "$key" ] || fail 'a key was written without a keyring'
echo 'walkthrough passed' | tee "$EVIDENCE_DIR/result.txt"

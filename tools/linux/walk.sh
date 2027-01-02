#!/bin/bash
# Installs the walkthrough package and drives it with Playwright, against the
# fake Codex and Droid. walk.sh <walk-package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
sudo apt-get install -y "$(realpath "$1")" 2>&1 | tee "$EVIDENCE_DIR/install.log"
start_desktop
start_tray_host
export DROIDEX_WALK_TRAY_ITEM=$tray_item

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

# A config folder of its own: the app has to follow XDG_CONFIG_HOME.
new_profile() {
  export XDG_CONFIG_HOME
  XDG_CONFIG_HOME=$(mktemp -d)
}

# The app's question: its one visible window that belongs to another.
quit_question() {
  local id
  for id in $(xdotool search --onlyvisible --class .); do
    if xprop -id "$id" WM_TRANSIENT_FOR | grep -q 'window id'; then
      echo "$id"
      return 0
    fi
  done
  return 1
}

# With a Bot reminder scheduled, quitting asks first. Quit is the right-hand of
# the two buttons.
answer_quit() {
  local asked WINDOW X Y WIDTH HEIGHT SCREEN
  (until_ok 20 quit_question) || fail 'quitting with a Bot reminder scheduled did not ask'
  asked=$(quit_question)
  sleep 2
  import -window root "$EVIDENCE_DIR/bg-9-quit-question.png"
  eval "$(xdotool getwindowgeometry --shell "$asked")"
  xdotool mousemove --window "$asked" $((WIDTH * 3 / 4)) $((HEIGHT - 17)) click 1
}

# Starts the app, runs one spec against it and quits it. A spec that fails is
# reported at the end, so one run shows every result. run <name> <spec>
failed=
run() {
  export DROIDEX_WALK_RUN=$1
  start_app "$1"
  local result=0
  npx playwright test -c "$here/playwright.config.mjs" "$2" || result=$?
  # What the fake Codex was asked and answered, to tell why a turn never came.
  cp "$HOME/walk-codex.jsonl" "$EVIDENCE_DIR/$1-codex.jsonl" 2>/dev/null || true
  if [ "$result" != 0 ]; then
    failed="$failed $1"
    # A spec that stopped midway may have left no window to quit from.
    pkill -f '^/opt/droidex-dev/' || true
    until_ok 30 no_leftovers
    return
  fi
  xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)"
  xdotool key --clearmodifiers ctrl+q
  [ "$1" != background ] || answer_quit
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
[ "$(wc -l <"$EVIDENCE_DIR/worktrees.txt")" = 2 ] || failed="$failed worktree"

# The Bot and an unattended Project, carried on with the window closed. A HOME
# of its own: some of what they keep is there, and would stay running into the
# launches after this one.
new_profile
HOME=$(mktemp -d) run background background.spec.mjs

# Reuse the installed app in another profile with two offline providers.
new_profile
allowance_home=$(mktemp -d)
allowance_repo="$allowance_home/repository"
HOME="$allowance_home" "$here/fake-grok.mjs" --prepare
HOME="$allowance_home" git init -q -b main "$allowance_repo"
HOME="$allowance_home" git -C "$allowance_repo" -c user.name=walk -c user.email=walk@example.invalid \
  commit -q --allow-empty -m first
HOME="$allowance_home" CODEX_HOME="$allowance_home/.codex" \
  XDG_DATA_HOME="$allowance_home/data" XDG_CACHE_HOME="$allowance_home/cache" \
  XDG_STATE_HOME="$allowance_home/state" DROIDEX_WALK_REPOSITORY="$allowance_repo" \
  GROK_PATH="$here/fake-grok.mjs" GROK_API_KEY= XAI_API_KEY= OPENAI_API_KEY= \
  run allowance allowance.spec.mjs

# The Factory API key: saved and read back with the keyring, refused without one.
export DROID_PATH="$here/fake-droid.sh"
export DROIDEX_WALK_KEY=fk-walk-not-a-real-key
new_profile
key="$XDG_CONFIG_HOME/DROIDEX Dev/factory-api-key.bin"
DROIDEX_WALK_KEYS=save run keys-save keys.spec.mjs
[ -f "$key" ] || failed="$failed key-not-saved"
if grep -qs "$DROIDEX_WALK_KEY" "$key"; then failed="$failed key-in-plain-text"; fi
DROIDEX_WALK_KEYS=saved run keys-saved keys.spec.mjs

# Chromium does not recognise this desktop, and so has no keyring to use.
unset XDG_CURRENT_DESKTOP
new_profile
key="$XDG_CONFIG_HOME/DROIDEX Dev/factory-api-key.bin"
DROIDEX_WALK_KEYS=refuse run keys-refuse keys.spec.mjs
[ ! -e "$key" ] || failed="$failed key-without-keyring"
# Last, on a HOME with no agent: install one from the window, from its real
# installer. Nothing is signed in.
export HOME XDG_CURRENT_DESKTOP=ubuntu:GNOME
HOME=$(mktemp -d)
unset CODEX_PATH DROID_PATH
new_profile
run install install.spec.mjs

[ -z "$failed" ] || fail "failed:$failed"
echo 'walkthrough passed' | tee "$EVIDENCE_DIR/result.txt"

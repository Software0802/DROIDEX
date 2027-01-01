#!/bin/bash
# Installs the delivered package on this machine and uses it the only way it
# allows: a display, a keyboard and screenshots. check-install.sh <package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
deb=$(realpath "$1")
data="$HOME/.config/DROIDEX Dev"

sudo apt-get install -y "$deb" 2>&1 | tee "$EVIDENCE_DIR/install.log"
[ "$(command -v droidex-dev)" = /usr/bin/droidex-dev ] || fail 'droidex-dev is not on PATH'

# The kernel restriction the installed AppArmor profile exists to satisfy.
restricted=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)
echo "kernel.apparmor_restrict_unprivileged_userns=$restricted" | tee "$EVIDENCE_DIR/system.txt"
[ "$restricted" = 1 ] || sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
[ -f /etc/apparmor.d/droidex-dev ] || fail 'no AppArmor profile was installed'

start_desktop

window() { xdotool search --onlyvisible --name DROIDEX | head -1 | grep .; }
ready() { grep -q '^SIDECAR_READY ' "$app_log"; }
shot() { import -window root "$EVIDENCE_DIR/$1.png"; }
open_app() {
  start_app "$1"
  until_ok 90 window
  until_ok 60 ready
  sleep 8 # For the first paint; nothing outside the page can ask it.
}
quit_with_keyboard() {
  xdotool windowfocus --sync "$(window)"
  xdotool key --clearmodifiers ctrl+q
  expect_clean_exit
}

first_run() {
  open_app first-run
  shot install-1-first-run
  # Recorded only: real desktops are matched by the Wayland app id checked below.
  xprop -id "$(window)" WM_CLASS | tee -a "$EVIDENCE_DIR/system.txt"
  grep -q '^StartupWMClass=droidex-dev$' /usr/share/applications/droidex-dev.desktop ||
    fail 'the launcher entry names another window class'

  # The app starts with Chromium's sandbox on, under the installed profile. The
  # window and browser pages turn it off for their own renderers in code, on
  # macOS too; those are recorded, not failed.
  ps -eo pid=,args= | grep '[/]opt/droidex-dev/' >"$EVIDENCE_DIR/processes.txt"
  main=$(awk 'NF == 2 && $2 == "/opt/droidex-dev/droidex-dev" { print $1; exit }' "$EVIDENCE_DIR/processes.txt")
  [ -n "$main" ] || fail 'no main process, or it was started with arguments'
  sudo cat "/proc/$main/attr/current" | tee -a "$EVIDENCE_DIR/system.txt" | grep -q '^droidex-dev ' ||
    fail 'the app does not run under its AppArmor profile'
  zygotes=$(grep -- '--type=zygote' "$EVIDENCE_DIR/processes.txt" | grep -v -- '--no-zygote-sandbox' || true)
  [ -n "$zygotes" ] || fail 'no sandboxing zygote'
  if grep -q -- '--no-sandbox' <<<"$zygotes"; then fail 'the zygote runs without the sandbox'; fi
  separated=0
  for pid in $(awk '{ print $1 }' <<<"$zygotes"); do
    [ "$(sudo readlink "/proc/$pid/ns/user")" = "$(readlink /proc/self/ns/user)" ] || separated=1
  done
  [ "$separated" = 1 ] || fail 'the sandbox has no user namespace of its own'
  echo "renderers without a sandbox: $(grep -- '--type=renderer' "$EVIDENCE_DIR/processes.txt" |
    grep -c -- '--no-sandbox' || true)" | tee -a "$EVIDENCE_DIR/system.txt"
  grep -q 'utility-sub-type=node.mojom.NodeService' "$EVIDENCE_DIR/processes.txt" ||
    fail 'the background service is not running'

  [ -d "$data" ] || fail "no data folder at $data"
  [ ! -e "$HOME/Library" ] || fail 'the app created a macOS folder'
  quit_with_keyboard
}

# Past the welcome page, then Settings, by keyboard alone.
settings() {
  echo '{"version":1,"completed":true}' >"$data/onboarding.json"
  open_app second-run
  # After a few idle seconds Bot introduces itself over the whole window: Escape
  # skips its film, and the first Tab stop after it is "Not now".
  sleep 5
  xdotool windowfocus --sync "$(window)"
  xdotool key Escape
  sleep 3
  xdotool key Tab Return
  sleep 3
  shot install-2-app
  xdotool key --clearmodifiers ctrl+comma
  sleep 3
  shot install-3-settings
  # Read the list of pages alone, dark on light: OCR misses pale words on an
  # all-black window.
  convert "$EVIDENCE_DIR/install-3-settings.png" -crop 288x900+0+0 +repage -negate -resize 200% png:- |
    tesseract - - >"$EVIDENCE_DIR/settings-words.txt" 2>/dev/null
  grep -q 'Keyboard shortcuts' "$EVIDENCE_DIR/settings-words.txt" || fail 'Ctrl+, did not open Settings'
  quit_with_keyboard
}

# The app's own key for closing its window, as a person would press it.
close_window() {
  xdotool windowfocus --sync "$(window)"
  xdotool key --clearmodifiers ctrl+shift+w
}
no_window() { ! window; }
service() { pgrep -f 'utility-sub-type=node[.]mojom[.]NodeService' | sort | tr '\n' ' '; }

# A second launch hands over to the running app, whose window comes back.
launch_again() {
  env DROIDEX_CHECK_MARK=1 timeout 60 droidex-dev >"$EVIDENCE_DIR/$1.log" 2>&1 ||
    fail 'the second launch did not exit cleanly'
  grep -q 'another instance already owns' "$EVIDENCE_DIR/$1.log" || fail 'a second app started'
  until_ok 30 window
  kill -0 "$app_pid" || fail 'the first app is gone'
}

# With a top bar, closing the window leaves the app running behind its icon.
tray() {
  start_tray_host
  trap 'kill "$tray_host_pid"' EXIT
  open_app tray
  until_ok 30 test -s "$tray_item"
  before=$(service)
  [ -n "$before" ] || fail 'the background service is not running'
  close_window
  until_ok 20 no_window
  sleep 40 # Longer than the wait before an idle background service is stopped.
  [ "$(service)" = "$before" ] || fail 'the background service did not survive the closed window'
  shot tray-1-closed

  launch_again tray-second
  close_window
  until_ok 20 no_window
  python3 "$here/tray-host.py" "$tray_item" click 'Open DROIDEX Dev'
  until_ok 30 window
  sleep 8
  shot tray-2-reopened
  [ "$(service)" = "$before" ] || fail 'reopening restarted the background service'
  close_window
  until_ok 20 no_window
  python3 "$here/tray-host.py" "$tray_item" click 'Quit DROIDEX Dev'
  expect_clean_exit
}

# The app's question: its one visible window that belongs to another.
dialog() {
  local id
  for id in $(xdotool search --onlyvisible --class .); do
    if xprop -id "$id" WM_TRANSIENT_FOR | grep -q 'window id'; then
      echo "$id"
      return 0
    fi
  done
  return 1
}
no_dialog() { ! dialog; }

# What the app logged about closing its window.
requests() { grep -c '^\[window\] close requested' "$app_log" || true; }
note_focus() {
  echo "$1: window=$(window) focus=$(xdotool getwindowfocus) active=$(xdotool getactivewindow)" |
    tee -a "$EVIDENCE_DIR/no-tray-close.txt"
}
# The close button openbox draws at the right of the window's title bar.
click_title_close() { xdotool mousemove 1428 9 click 1; }

# Clicks an answer with the mouse once the app has asked. GTK lays the three
# buttons in equal thirds along the bottom: 0 Cancel, 1 Minimize, 2 Quit.
answer() {
  local asked WINDOW X Y WIDTH HEIGHT SCREEN
  (until_ok 20 dialog) || {
    shot "no-tray-$2-missing"
    note_focus "$2, no question"
    grep '^\[window\]' "$app_log" || true
    fail "the app did not ask ($2), after $(requests) close requests"
  }
  asked=$(dialog)
  sleep 2
  shot "no-tray-$2"
  eval "$(xdotool getwindowgeometry --shell "$asked")"
  xdotool mousemove --window "$asked" $((WIDTH * (2 * $1 + 1) / 6)) $((HEIGHT - 17)) click 1
  until_ok 20 no_dialog
}

# Without one, closing asks: the window must never vanish with the app running.
no_tray() {
  openbox >"$EVIDENCE_DIR/openbox.log" 2>&1 &
  wm_pid=$!
  trap 'kill "$wm_pid"' EXIT
  for ((attempt = 0; attempt < 40; attempt++)); do
    if xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null |
      grep -Eq 'window id # 0x0*[1-9a-fA-F][0-9a-fA-F]*'; then
      break
    fi
    [ "$attempt" -lt 39 ] || fail 'Openbox did not publish a nonzero _NET_SUPPORTING_WM_CHECK within 20s'
    sleep 0.5
  done
  open_app no-tray
  main_window=$(window)
  before=$(service)

  note_focus 'first close'
  close_window
  answer 0 1-cancel
  sleep 3
  window >/dev/null || fail 'Cancel closed the window'
  kill -0 "$app_pid" || fail 'Cancel quit the app'

  close_window
  answer 1 2-minimize
  until_ok 20 no_window
  xprop -id "$main_window" WM_STATE | grep -q 'Iconic' || fail 'Minimize did not minimize the window'
  kill -0 "$app_pid" || fail 'Minimize quit the app'
  [ "$(service)" = "$before" ] || fail 'minimizing stopped the background service'
  launch_again no-tray-second

  # Closing again after being restored, first by key without touching the window.
  # A key the app never received is the desktop's focus; one it received must ask.
  sent=$(requests)
  note_focus 'key after restore'
  xdotool key --clearmodifiers ctrl+shift+w
  sleep 3
  if [ "$(requests)" -gt "$sent" ]; then
    echo 'key after restore: the app received the close' | tee -a "$EVIDENCE_DIR/no-tray-close.txt"
    answer 0 3-restored-key
  else
    echo 'key after restore: no close reached the app' | tee -a "$EVIDENCE_DIR/no-tray-close.txt"
  fi

  # Then by the title bar, as a person would.
  sent=$(requests)
  click_title_close
  sleep 3
  [ "$(requests)" -gt "$sent" ] || fail 'the title bar button sent no close request'
  answer 2 4-quit
  expect_clean_exit
}

# A packaged app must refuse to be driven through a debugging port.
debug_port() {
  start_app debug-port --remote-debugging-port=4111
  until_ok 30 app_exited
  if wait "$app_pid"; then fail 'the app accepted a debugging port'; fi
  grep -q 'remote debugging is disabled' "$app_log" || fail 'the app exited for another reason'
  until_ok 20 no_leftovers
}

# Real desktops run Wayland, which Xvfb is not.
wayland() {
  export XDG_RUNTIME_DIR
  XDG_RUNTIME_DIR=$(mktemp -d)
  (cd "$EVIDENCE_DIR" && exec weston --backend=headless --renderer=pixman --socket=droidex-wayland \
    --width=1440 --height=900 --idle-time=0 --debug >weston.log 2>&1) &
  weston_pid=$!
  until_ok 20 test -S "$XDG_RUNTIME_DIR/droidex-wayland"
  env -u DISPLAY WAYLAND_DISPLAY=droidex-wayland XDG_SESSION_TYPE=wayland WAYLAND_DEBUG=1 \
    DROIDEX_CHECK_MARK=1 droidex-dev >"$EVIDENCE_DIR/wayland.log" 2>&1 &
  app_pid=$!
  app_log="$EVIDENCE_DIR/wayland.log"
  until_ok 90 grep -q 'set_app_id("droidex-dev")' "$app_log"
  until_ok 60 ready
  sleep 8
  (cd "$EVIDENCE_DIR" && WAYLAND_DISPLAY=droidex-wayland weston-screenshooter)
  kill -TERM "$app_pid"
  expect_clean_exit
  kill "$weston_pid"
}

# A newer package replaces this one and keeps the data.
upgrade() {
  echo kept >"$data/check-sentinel"
  work=$(mktemp -d)
  dpkg-deb -R "$deb" "$work/package"
  sed -i 's/^Version: .*/&+upgrade/' "$work/package/DEBIAN/control"
  dpkg-deb --root-owner-group -Zgzip -b "$work/package" "$work/upgrade.deb"
  sudo apt-get install -y "$work/upgrade.deb" 2>&1 | tee "$EVIDENCE_DIR/upgrade.log"
  dpkg-query -W -f='${Version}\n' droidex-dev | grep -q '+upgrade$' || fail 'the upgrade did not apply'
  [ "$(cat "$data/check-sentinel")" = kept ] || fail 'the upgrade lost data'
  open_app upgraded
  quit_with_keyboard
}

removal() {
  sudo apt-get remove -y droidex-dev 2>&1 | tee "$EVIDENCE_DIR/remove.log"
  [ ! -e /opt/droidex-dev ] || fail 'the program is still installed'
  [ ! -e /usr/bin/droidex-dev ] || fail 'the command is still installed'
  [ ! -e /etc/apparmor.d/droidex-dev ] || fail 'the AppArmor profile file remains'
  if sudo grep -q '^droidex-dev ' /sys/kernel/security/apparmor/profiles; then
    fail 'the AppArmor profile is still loaded'
  fi
  [ "$(cat "$data/check-sentinel")" = kept ] || fail 'removing the package lost data'
}

# Each stage runs even after another failed, so one run shows every problem. A
# stage is a subshell of its own, so that `set -e` still stops inside it.
failed=()
for stage in first_run settings tray no_tray debug_port wayland upgrade removal; do
  echo "== $stage"
  set +e
  (
    set -e
    "$stage"
  )
  status=$?
  set -e
  [ "$status" = 0 ] || failed+=("$stage")
  # Whatever a failed stage left running would spoil the next one.
  leftovers | awk '{print $1}' | xargs -r kill -9 || true
done
[ "${#failed[@]}" = 0 ] || fail "stages: ${failed[*]}"
echo 'install check passed' | tee -a "$EVIDENCE_DIR/system.txt"

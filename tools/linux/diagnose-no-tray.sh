#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

if [ "$#" = 0 ]; then
  mkdir -p "$EVIDENCE_DIR"
  . /etc/os-release
  dpkg-query -W openbox xvfb xdotool wmctrl droidex-dev | tee "$EVIDENCE_DIR/versions.txt"
  run_trials() {
    local mode=$1 count=$2 screen=$3 trial profile status
    for ((trial = 1; trial <= count; trial++)); do
      profile=$(mktemp -d)
      trial_dir="$EVIDENCE_DIR/$mode-$trial"
      mkdir -p "$trial_dir" "$profile/.config/DROIDEX Dev" "$profile/runtime"
      chmod 700 "$profile/runtime"
      echo '{"version":1,"completed":true}' >"$profile/.config/DROIDEX Dev/onboarding.json"
      status=0
      timeout --kill-after=10 105 xvfb-run -a -s "-screen 0 $screen" \
        env -u WAYLAND_DISPLAY -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_CACHE_HOME -u XDG_STATE_HOME \
        HOME="$profile" XDG_RUNTIME_DIR="$profile/runtime" EVIDENCE_DIR="$trial_dir" \
        XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=ubuntu:GNOME \
        bash "$0" "$mode" >"$trial_dir/trial.log" 2>&1 || status=$?
      echo "$mode-$trial original_status=$status"
      grep -E '^first close:|^key after restore:|^title hit:|^recovery:|^FAILED:' "$trial_dir/trial.log" || true
    done
  }
  if [ "${PROBE_ORDER:-}" = 1 ]; then
    run_trials late 2 1440x900x24
    run_trials early 2 1440x900x24
    run_trials early-key-delay 2 1440x900x24
  elif [ "$VERSION_ID" = 26.04 ]; then
    run_trials original 8 1440x900x24
    run_trials wm-ready 4 1440x900x24
    run_trials larger-screen 4 1600x1000x24
  else
    run_trials original 4 1440x900x24
  fi
  exit 0
fi

mode=$1
source "$here/session.sh"
# Source the original window helpers and no_tray function, excluding its global
# setup and the unrelated install checks it invokes at the end of the script.
source <(sed -n '/^window() /,/^# A packaged app must refuse/{ /^# A packaged app must refuse/d; p; }' "$here/check-install.sh")
echo -n walkthrough | gnome-keyring-daemon --unlock --components=secrets >/dev/null

wm_ready() { xprop -root _NET_SUPPORTING_WM_CHECK | grep -Eq 'window id # 0x[1-9a-f]'; }
if [ "$mode" = wm-ready ]; then
  eval "$(declare -f open_app | sed '1s/open_app/original_open_app/')"
  open_app() {
    until_ok 20 wm_ready
    original_open_app "$1"
  }
fi
if [[ "$mode" = early* ]]; then
  openbox() {
    exec openbox --debug --startup "touch $EVIDENCE_DIR/openbox-ready" "$@"
  }
  eval "$(declare -f open_app | sed '1s/open_app/original_open_app/')"
  open_app() {
    until_ok 20 test -f "$EVIDENCE_DIR/openbox-ready"
    original_open_app "$1"
  }
elif [ "$mode" = late ]; then
  openbox() {
    until_ok 20 window
    xprop -root _NET_SUPPORTING_WM_CHECK >"$EVIDENCE_DIR/before-openbox.x11"
    xwininfo -id "$(window)" -stats -tree >>"$EVIDENCE_DIR/before-openbox.x11"
    exec openbox --debug "$@"
  }
fi

window_state() {
  local id
  id=$(window)
  {
    date +%s.%N
    xprop -root _NET_SUPPORTING_WM_CHECK _NET_ACTIVE_WINDOW _NET_CLIENT_LIST _NET_CLIENT_LIST_STACKING
    xprop -id "$id" WM_STATE WM_PROTOCOLS _NET_WM_STATE _NET_FRAME_EXTENTS _MOTIF_WM_HINTS
    xwininfo -id "$id" -stats -tree
    xdotool getwindowfocus
  } >"$EVIDENCE_DIR/$1.x11" 2>&1 || true
}

eval "$(declare -f note_focus | sed '1s/note_focus/original_note_focus/')"
note_focus() {
  original_note_focus "$1"
  if [ "$1" = 'first close' ]; then
    window_state first-close
    shot first-close
    if [[ "$mode" = early* || "$mode" = late ]]; then
      stdbuf -oL xev -id "$main_window" -event keyboard -event focus >"$EVIDENCE_DIR/input.x11" 2>&1 &
    fi
  elif [ "$1" = 'key after restore' ] && [ "$mode" = early-key-delay ]; then
    sleep 5
    original_note_focus 'key after 5-second delay'
  fi
}

click_at_frame() {
  local id left top right height info x y width
  id=$(window)
  info=$(xwininfo -id "$id" -stats)
  x=$(awk '/Absolute upper-left X:/{print $NF}' <<<"$info")
  y=$(awk '/Absolute upper-left Y:/{print $NF}' <<<"$info")
  width=$(awk '/Width:/{print $NF}' <<<"$info")
  read -r left right top height < <(xprop -id "$id" _NET_FRAME_EXTENTS | awk -F' = ' '{print $2}' | tr -d ',')
  [ "${top:-0}" -gt 0 ] || fail 'no title bar to click'
  echo "title hit: x=$((x + width + right - 11)) y=$((y - top / 2))"
  xdotool mousemove "$((x + width + right - 11))" "$((y - top / 2))" click 1
}

click_title_close() {
  window_state before-title-click
  shot before-title-click
  if [ "$mode" = larger-screen ]; then
    click_at_frame
  else
    xdotool mousemove 1428 9 click 1
  fi
}

fail() {
  echo "FAILED: $*" >&2
  if [ "$*" = 'the title bar button sent no close request' ]; then
    window_state failed-title-click
    shot failed-title-click
    xwininfo -root -tree >"$EVIDENCE_DIR/failed-root-tree.txt"
    sent=$(requests)
    if [ "$mode" = late ]; then
      wmctrl -ir "$(printf '0x%x' "$main_window")" -e 0,32,32,1300,800
      sleep 1
      window_state repositioned
      shot repositioned
      click_at_frame
      sleep 4
      if [ "$(requests)" -gt "$sent" ]; then
        echo 'recovery: title click arrived after repositioning the same window'
        answer 2 recovery-title
        expect_clean_exit
        exit 1
      fi
    fi
    timeout 5 xdotool windowfocus --sync "$main_window" && xdotool key --clearmodifiers ctrl+shift+w
    sleep 4
    if [ "$(requests)" -gt "$sent" ]; then
      echo 'recovery: focused key arrived'
      answer 2 recovery-key
      expect_clean_exit
    else
      echo 'recovery: focused key did not arrive'
      sent=$(requests)
      wmctrl -ic "$(printf '0x%x' "$main_window")" || true
      sleep 4
      if [ "$(requests)" -gt "$sent" ]; then
        echo 'recovery: EWMH close arrived'
        answer 2 recovery-ewmh
        expect_clean_exit
      else
        echo 'recovery: EWMH close did not arrive'
      fi
    fi
  fi
  exit 1
}

# Keep the app and helper processes scoped to this trial even if an assertion fails.
trap 'leftovers | awk '"'"'{print $1}'"'"' | xargs -r kill -9 || true' EXIT
(no_tray)

# Sourced by check-install.sh and walk.sh on a GitHub Ubuntu machine: a D-Bus
# session with an unlocked keyring, a virtual display, and how to start and stop
# the installed app.

# Runs the calling script again inside its own D-Bus session.
if [ -z "${DROIDEX_CHECK_SESSION:-}" ]; then
  DROIDEX_CHECK_SESSION=1 exec dbus-run-session -- bash "$0" "$@"
fi

mkdir -p "$EVIDENCE_DIR"

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

# Waits up to $1 seconds for the command after it to succeed.
until_ok() {
  local seconds=$1
  shift
  for ((i = 0; i < seconds * 2; i++)); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  fail "timed out after ${seconds}s waiting for: $*"
}

start_desktop() {
  export DISPLAY=:99 XDG_SESSION_TYPE=x11
  # Without it Chromium does not recognise the desktop and stores secrets in plain text.
  export XDG_CURRENT_DESKTOP=ubuntu:GNOME
  Xvfb "$DISPLAY" -screen 0 1440x900x24 >"$EVIDENCE_DIR/xvfb.log" 2>&1 &
  until_ok 20 xdpyinfo
  echo -n walkthrough | gnome-keyring-daemon --unlock --components=secrets >/dev/null
}

# The stand-in for the top bar. Its pid is in tray_host_pid.
start_tray_host() {
  tray_item=$(mktemp -u)
  python3 "$here/tray-host.py" "$tray_item" >"$EVIDENCE_DIR/tray-host.log" 2>&1 &
  tray_host_pid=$!
  until_ok 20 gdbus call --session --dest=org.kde.StatusNotifierWatcher \
    --object-path=/StatusNotifierWatcher --method=org.freedesktop.DBus.Peer.Ping
}

# Starts the installed command as a person would, marking everything it spawns.
# start_app <log name> [arguments]
start_app() {
  app_log="$EVIDENCE_DIR/$1.log"
  shift
  env DROIDEX_CHECK_MARK=1 droidex-dev "$@" >"$app_log" 2>&1 &
  app_pid=$!
}

# Every process the app started, however far it detached itself.
leftovers() {
  grep -lza '^DROIDEX_CHECK_MARK=1$' /proc/[0-9]*/environ 2>/dev/null |
    cut -d/ -f3 |
    while read -r pid; do ps -o pid=,args= -p "$pid" || true; done
  # Sandboxed processes hide their environment; their program path still shows.
  pgrep -af '^/opt/droidex-dev/' || true
}

no_leftovers() { [ -z "$(leftovers)" ]; }
app_exited() { ! kill -0 "$app_pid" 2>/dev/null; }

expect_clean_exit() {
  until_ok 60 app_exited
  wait "$app_pid" || fail "the app exited with status $?"
  until_ok 20 no_leftovers
}

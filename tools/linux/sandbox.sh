#!/bin/bash
# Whether a real Codex sandbox works, and still holds, when the installed app
# starts it. Codex is installed by its official script and never signed in.
# sandbox.sh <package.deb>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/session.sh"
sudo apt-get install -y "$(realpath "$1")" 2>&1 | tee "$EVIDENCE_DIR/install.log"

# What a real desktop has, whatever this machine was set to.
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
{
  grep PRETTY_NAME /etc/os-release
  sysctl kernel.apparmor_restrict_unprivileged_userns
  echo "apparmor profiles for bwrap: $(ls /etc/apparmor.d | grep -i bwrap | tr '\n' ' ')"
} | tee "$EVIDENCE_DIR/system.txt"

curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh 2>&1 | tee "$EVIDENCE_DIR/codex-install.log"
export PROBE_CODEX="$HOME/.local/bin/codex"
"$PROBE_CODEX" sandbox --help >"$EVIDENCE_DIR/codex-sandbox-help.txt" 2>&1 || true

# From a plain terminal, for comparison only.
bash "$here/sandbox-probe.sh" "$PROBE_CODEX" >"$EVIDENCE_DIR/sandbox-from-shell.txt" 2>&1 || true

start_desktop
export CODEX_PATH="$here/probe-codex.sh"
start_app app
until_ok 120 grep -qx done "$EVIDENCE_DIR/sandbox-from-app.txt"
kill -TERM "$app_pid"
until_ok 60 app_exited

tail -n +1 "$EVIDENCE_DIR"/sandbox-from-*.txt
from_app() { grep -q "^$1" "$EVIDENCE_DIR/sandbox-from-app.txt" || fail "from the app, expected $1"; }
from_app 'starts:workspace=yes'
from_app 'starts:read-only=yes'
from_app 'workspace-inside=written'
from_app 'workspace-outside=refused'
from_app 'read-only-inside=refused'
from_app 'read-only-outside=refused'
echo 'sandbox check passed' | tee -a "$EVIDENCE_DIR/system.txt"

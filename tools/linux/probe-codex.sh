#!/bin/bash
# CODEX_PATH for the sandbox check: the app's background service starts this as
# its Codex, so the probe runs exactly where a real Codex would. It then hands
# over to the fake Codex.
here=$(cd "$(dirname "$0")" && pwd)
if [[ " $* " == *" app-server "* ]] && mkdir "$EVIDENCE_DIR/probe.lock" 2>/dev/null; then
  # In the background and away from stdout, which carries the app-server protocol.
  bash "$here/sandbox-probe.sh" "$PROBE_CODEX" </dev/null >"$EVIDENCE_DIR/sandbox-from-app.txt" 2>&1 &
fi
exec "$here/fake-codex.mjs" "$@"

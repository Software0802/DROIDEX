#!/bin/bash
# stop one test copy by its own pid file, then wait for its processes to leave
set -u
pid=$(cat "$1/app.pid"); echo "{\"showMessageBox\":{\"response\":1}}" > "$1/dialogs.json"; kill -TERM $pid 2>/dev/null; for i in $(seq 30); do kill -0 $pid 2>/dev/null || exit 0; sleep 1; done; echo still running $pid; exit 1

#!/bin/sh
# run.sh <checkout> [scenario...]: runs the probe against one checkout in a new scratch folder.
set -e
here=$(cd "$(dirname "$0")" && pwd)
export ROOT=$1; shift
mkdir -p /private/tmp/t109-w302
export WORK=$(mktemp -d /private/tmp/t109-w302/run-XXXX)
export CODEX=$(readlink -f "$HOME/.local/bin/codex")
sed "s#@HOME@#$HOME#g" "$here/deny.sb.template" > "$WORK/deny.sb"
echo "$("$CODEX" --version), scratch $WORK" >&2
cd "$ROOT/sidecar"
exec node --import "$ROOT/node_modules/tsx/dist/loader.mjs" --import "$ROOT/sidecar/src/testing/isolatedTestEnv.ts" "$here/default-model.probe.ts" "$@"

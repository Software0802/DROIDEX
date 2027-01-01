#!/bin/sh
# run.sh <checkout> <probe> [args]: runs one probe against one checkout in a new scratch folder.
set -e
here=$(cd "$(dirname "$0")" && pwd)
export ROOT=$1; probe=$2; shift 2
mkdir -p /tmp/t113
export WORK=$(mktemp -d "/tmp/t113/run-$probe-XXXX")
export CLI=${CLI:-$(readlink -f "$HOME/.local/bin/claude")}
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL CLAUDECODE CLAUDE_CODE_ENTRYPOINT
echo "checkout $(git -C "$ROOT" rev-parse --short HEAD), $("$CLI" --version), scratch $WORK" >&2
cd "$ROOT/sidecar"
exec node --import "$ROOT/node_modules/tsx/dist/loader.mjs" --import "$ROOT/sidecar/src/testing/isolatedTestEnv.ts" "$here/$probe.probe.ts" "$@"

#!/bin/bash
# In a bare Ubuntu container with only the package and its dependencies, and so
# no npm, a new user installs every agent through the installed app's own
# background service. Runs as root. agents.sh <package.deb>
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends "$1"
if command -v npm node; then
  echo 'FAILED: this container has Node' >&2
  exit 1
fi
useradd --create-home --shell /bin/bash agents
# The packaged program refuses to run as Node, so the caller mounts a bare node
# binary to run the installed service with. It is not on PATH.
failed=
runuser -l agents -c '/driver/node /tools/agents-check.mjs' || failed=1
# The welcome page then asks for each sign-in to be typed into a terminal, which
# opens a login shell: every command has to be found there.
for command in droid claude codex devin opencode copilot grok agy; do
  runuser -l agents -c "bash -ic 'command -v $command'" ||
    { echo "FAILED: a terminal does not find $command" >&2; failed=1; }
done
[ -z "$failed" ] || exit 1
echo 'every agent installed, and a terminal finds every command'

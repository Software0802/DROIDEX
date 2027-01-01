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
runuser -l agents -c 'ELECTRON_RUN_AS_NODE=1 /opt/droidex-dev/droidex-dev /tools/agents-check.mjs'

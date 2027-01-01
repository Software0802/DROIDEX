#!/bin/bash
# Runs as root in a bare ubuntu container. GitHub's machines already carry curl,
# git and many libraries, so only here does installing prove the dependency list.
# check-container.sh <package.deb>
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update
# Without recommends, so that nothing but the dependencies is pulled in.
apt-get install -y --no-install-recommends "$1"

for command in droidex-dev curl gdbus git lsof pgrep ps xdg-open; do
  command -v "$command" >/dev/null || { echo "FAILED: $command is missing" >&2; exit 1; }
done

checked=0
missing=0
while IFS= read -r -d '' file; do
  [ "$(head -c4 "$file" | tr -d '\0')" = $'\x7fELF' ] || continue
  checked=$((checked + 1))
  # Static binaries such as esbuild make ldd fail, with nothing missing.
  if found=$(LD_LIBRARY_PATH=/opt/droidex-dev ldd "$file" 2>&1 | grep 'not found'); then
    printf 'FAILED: %s\n%s\n' "$file" "$found" >&2
    missing=1
  fi
done < <(find /opt/droidex-dev -type f -print0)
find /opt/droidex-dev -name pty.node | grep -q . || { echo 'FAILED: no terminal module' >&2; exit 1; }
[ "$missing" = 0 ] && [ "$checked" -gt 0 ]
echo "container check passed: $checked binaries resolve all their libraries"

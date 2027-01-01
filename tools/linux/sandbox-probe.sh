#!/bin/bash
# Runs the real Codex sandbox and prints what it allowed. The same script runs
# from a plain shell and as a child of the installed app, so the two can be
# compared. sandbox-probe.sh <codex>
codex=$1
# Under the home folder: Codex's workspace profile also allows writing to /tmp.
project=$(mktemp -d "$HOME/probe-project.XXXXXX")
outside=$(mktemp -d "$HOME/probe-outside.XXXXXX")

echo "codex=$("$codex" --version 2>&1)"
echo "bwrap=$(command -v bwrap || echo 'not on PATH')"
echo "label=$(tr -d '\0' </proc/self/attr/current)"

# attempt <name> <profile> <file>: whether a sandboxed command could create it.
attempt() {
  local out
  out=$(timeout 60 "$codex" sandbox -P "$2" -C "$project" -- touch "$3" 2>&1)
  if [ -e "$3" ]; then
    echo "$1=written"
  else
    echo "$1=refused: $(echo "$out" | tail -2 | tr '\n' ' ')"
  fi
  rm -f "$3"
}

# A sandbox that cannot start refuses everything, which must not read as safety.
for profile in :workspace :read-only; do
  if out=$(timeout 60 "$codex" sandbox -P "$profile" -C "$project" -- true 2>&1); then
    echo "starts$profile=yes"
  else
    echo "starts$profile=no: $(echo "$out" | tail -4 | tr '\n' ' ')"
  fi
done
echo "sandboxed-label=$(timeout 60 "$codex" sandbox -P :workspace -C "$project" -- cat /proc/self/attr/current 2>&1 | tr -d '\0' | tail -1)"
attempt workspace-inside :workspace "$project/new-file"
attempt workspace-outside :workspace "$outside/new-file"
attempt read-only-inside :read-only "$project/new-file"
attempt read-only-outside :read-only "$outside/new-file"
rmdir "$project" "$outside"
echo done

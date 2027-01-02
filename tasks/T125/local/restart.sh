#!/bin/bash
# Stops the local hidden instance (only its own processes) so it can start again.
root=$(cat /tmp/t125-root)
pkill -f "tasks/T125/local/entry.cjs" || true
sleep 4
pkill -9 -f "tasks/T125/local/entry.cjs" || true
sleep 2

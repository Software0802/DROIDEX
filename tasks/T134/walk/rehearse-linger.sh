#!/bin/bash
# A fake app whose child runs from outside the bundle and outlives it by 70s.
# The replacer must not swap until that child has gone.
set -u
. "$(dirname "$0")/rehearse-lib.sh"
setup linger
# exec keeps the child, and argv0 makes the parent look like the bundle's process.
bash -c 'sleep 80 & exec -a "$1" sleep 10' _ "$app/Contents/MacOS/DROIDEX Dev" &
sleep 1
replacer
echo "exit $?"
result

#!/bin/bash
# The app is opened while the data is being copied, from the installed path and
# from another path. Either way the replacer must stop with the old app in place.
set -u
. "$(dirname "$0")/rehearse-lib.sh"
for opened in installed elsewhere; do
  echo "=== opened from $opened during the copy"
  setup "reopen-$opened"
  declare -f open_installed open_elsewhere >"$fake/shim/functions"
  # A cp that copies, then has the app open while it is still running.
  cat >"$fake/shim/cp" <<SHIM
#!/bin/bash
. "$fake/shim/functions"
/bin/cp "\$@"
open_$opened 20
sleep 5
SHIM
  chmod +x "$fake/shim/cp"
  open_installed 6
  sleep 1
  replacer
  echo "exit $?"
  result
done

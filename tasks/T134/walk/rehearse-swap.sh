#!/bin/bash
# A plain swap, a swap held back by a copy running from another path, and a new
# app that fails its check in place. Only the installed path may stay openable.
set -u
. "$(dirname "$0")/rehearse-lib.sh"

echo "=== plain swap"
setup swap
open_installed 6
sleep 1
replacer &
sleep 5
echo "while waiting:"
(cd "$fake" && ls -d ./*/Contents ./*/Contents.off)
wait $!
echo "exit $?"
result

echo "=== another copy is running"
setup other
open_elsewhere 20
started=$SECONDS
replacer
echo "exit $? after $((SECONDS - started))s"
result

echo "=== the installed copy fails its check"
setup bad
cat >"$fake/shim/codesign" <<SHIM
#!/bin/bash
[ "\${!#}" != "$app" ] || exit 1
exec /usr/bin/codesign "\$@"
SHIM
chmod +x "$fake/shim/codesign"
replacer
echo "exit $?"
result

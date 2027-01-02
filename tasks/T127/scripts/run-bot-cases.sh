#!/bin/bash
# Runs the Bot-chat cases in one onboarded sandbox home, clearing the Bot draft between cases.
H=/private/tmp/droidex-preview-test-t127w303-ridIk2
cd /private/tmp/t127-drive2
pkill -f "test-06d98ed1f-Cat9UT"; sleep 3
./launch.sh "$H" 4160 >/dev/null; sleep 14
node clear-draft.cjs 4160
for c in "bot-paste-small small.png paste" "bot-pick-large large-src.png pick" "bot-paste-large large-src.png paste"; do
  set -- $c
  echo "== $1"
  node bot-case.cjs 4160 out "$H" "$1" "$H/fixtures/$2" "$3" 2>&1 | tail -8
  node clear-draft.cjs 4160
done
echo ALLDONE

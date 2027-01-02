#!/bin/bash
set -euo pipefail
sha="$1" number="$2"
version="$(node -p "require('./package.json').version")-preview.$number"
candidate=(release/stage-"${sha:0:9}"-*/mac-arm64/'DROIDEX Dev.app')
probe=(release/test-"${sha:0:9}"-*/mac-arm64/'DROIDEX Dev.app')
test "${#candidate[@]}" -eq 1 && test -d "${candidate[0]}"
test "${#probe[@]}" -eq 1 && test -d "${probe[0]}"
app="${candidate[0]}"
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = app.software0802.droidex.dev
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version"
test "$(plutil -extract LSMinimumSystemVersion raw -o - "$app/Contents/Info.plist")" = 13.0
test "$(lipo -archs "$app/Contents/MacOS/DROIDEX Dev")" = arm64
codesign --verify --deep --strict "$app"
codesign -dv "$app" 2>&1 | grep -F 'Signature=adhoc'
grep -a -q "\"previewSource\": *\"$sha\"" "$app/Contents/Resources/app.asar"
node tools/preview/check-delivery.cjs "$app"
mkdir -p release/cloud-delivery release/cloud-test
ditto -c -k --sequesterRsrc --keepParent "$app" release/cloud-delivery/candidate.zip
(cd release/cloud-delivery && shasum -a 256 candidate.zip > SHA256SUMS)
zip_sha="$(cut -d ' ' -f 1 release/cloud-delivery/SHA256SUMS)"
printf 'source_commit=%s\nversion=%s\nrun_id=%s\nzip_sha256=%s\nscan=passed\nsource_check=passed\nversion_check=passed\nbundle_id_check=passed\nsignature=adhoc-verified\narchitecture=arm64\nminimum_macos=13.0\n' "$sha" "$version" "$GITHUB_RUN_ID" "$zip_sha" > release/cloud-delivery/BUILD-INFO.txt
ditto -c -k --sequesterRsrc --keepParent "${probe[0]}" release/cloud-test/probe.zip
cp tools/preview/check.sh tools/preview/replace.sh tools/preview/cloud-rehearsal.sh release/cloud-test/

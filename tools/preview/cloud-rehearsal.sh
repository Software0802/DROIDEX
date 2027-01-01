#!/bin/bash
set -euo pipefail
sha="$1" number="$2"
root="$PWD"
version="$(node -p "require('./package.json').version")-preview.$number"
candidate=(release/stage-"${sha:0:9}"-*/mac-arm64/'DROIDEX Dev.app')
probe=(release/test-"${sha:0:9}"-*/mac-arm64/'DROIDEX Dev.app')
test "${#candidate[@]}" -eq 1 && test -d "${candidate[0]}"
test "${#probe[@]}" -eq 1 && test -d "${probe[0]}"
candidate="$root/${candidate[0]}"
probe="$root/${probe[0]}"
work="$(mktemp -d /private/tmp/droidex-cloud-rehearsal-XXXXXXXX)"
mkdir "$work/scripts" "$work/install" "$work/data"
cp tools/preview/check.sh tools/preview/replace.sh "$work/scripts/"
printf 'synthetic data\n' > "$work/data/sentinel"
cd "$work"
ditto -c -k --sequesterRsrc --keepParent "$candidate" candidate.zip
shasum -a 256 candidate.zip | tee SHA256SUMS
shasum -a 256 -c SHA256SUMS
mkdir unpacked
ditto -x -k candidate.zip unpacked
app="$work/unpacked/DROIDEX Dev.app"
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = app.software0802.droidex.dev
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version"
test "$(plutil -extract LSMinimumSystemVersion raw -o - "$app/Contents/Info.plist")" = 13.0
test "$(lipo -archs "$app/Contents/MacOS/DROIDEX Dev")" = arm64
codesign --verify --deep --strict "$app"
codesign -dv "$app" 2>&1 | grep -F 'Signature=adhoc'
grep -a -q "\"previewSource\": *\"$sha\"" "$app/Contents/Resources/app.asar"
bash "$work/scripts/check.sh" "$probe"
installed="$work/install/DROIDEX Dev.app"
ditto "$app" "$installed"
bash "$work/scripts/replace.sh" "$installed" "$app" "$version" "$sha" "$work/data" "$work/replace.log"
grep -q 'DONE:' "$work/replace.log"
test "$(cat "$work/data/sentinel")" = 'synthetic data'
previous=("$installed".previous-*)
backup=("$work/data".before-*)
test "${#previous[@]}" -eq 1 && test -d "${previous[0]}/Contents.off"
test "${#backup[@]}" -eq 1 && test "$(cat "${backup[0]}/sentinel")" = 'synthetic data'
printf 'changed after upgrade\n' > "$work/data/sentinel"
mv "$installed" "$installed.replaced"
mv "$installed.replaced/Contents" "$installed.replaced/Contents.off"
mv "${previous[0]}/Contents.off" "${previous[0]}/Contents"
mv "${previous[0]}" "$installed"
mv "$work/data" "$work/data.changed"
mv "${backup[0]}" "$work/data"
codesign --verify --deep --strict "$installed"
test "$(cat "$work/data/sentinel")" = 'synthetic data'
test "$(cat "$work/data.changed/sentinel")" = 'changed after upgrade'
node "$root/tools/preview/check-delivery.cjs" "$app"
mkdir -p "$root/release/cloud-delivery"
cp candidate.zip SHA256SUMS "$root/release/cloud-delivery/"
printf 'source_commit=%s\nversion=%s\nrun_id=%s\n' "$sha" "$version" "$GITHUB_RUN_ID" > "$root/release/cloud-delivery/BUILD-INFO.txt"
echo "Rehearsed $version at $sha; ZIP checksum above."

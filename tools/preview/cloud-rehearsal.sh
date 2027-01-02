#!/bin/bash
set -euo pipefail
delivery="$1" testfiles="$2" sha="$3"
work="$(mktemp -d /private/tmp/droidex-cloud-rehearsal-XXXXXXXX)"
mkdir "$work/install" "$work/data" "$work/unpacked" "$work/probe"
printf 'synthetic data\n' > "$work/data/sentinel"
cd "$delivery"
shasum -a 256 -c SHA256SUMS
grep -Fx "zip_sha256=$(cut -d ' ' -f 1 SHA256SUMS)" BUILD-INFO.txt
grep -Fx "source_commit=$sha" BUILD-INFO.txt
grep -Fx 'scan=passed' BUILD-INFO.txt
version="$(sed -n 's/^version=//p' BUILD-INFO.txt)"
test "$version" = '1.8.4-preview.0'
ditto -x -k candidate.zip "$work/unpacked"
ditto -x -k "$testfiles/probe.zip" "$work/probe"
app="$work/unpacked/DROIDEX Dev.app"
probe="$work/probe/DROIDEX Dev.app"
test "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = app.software0802.droidex.dev
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version"
test "$(plutil -extract LSMinimumSystemVersion raw -o - "$app/Contents/Info.plist")" = 13.0
test "$(lipo -archs "$app/Contents/MacOS/DROIDEX Dev")" = arm64
codesign --verify --deep --strict "$app"
codesign -dv "$app" 2>&1 | grep -F 'Signature=adhoc'
grep -a -q "\"previewSource\": *\"$sha\"" "$app/Contents/Resources/app.asar"
bash "$testfiles/check.sh" "$probe"
installed="$work/install/DROIDEX Dev.app"
ditto "$app" "$installed"
bash "$testfiles/replace.sh" "$installed" "$app" "$version" "$sha" "$work/data" "$work/replace.log"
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
echo "Rehearsed $version at $sha without a checkout."

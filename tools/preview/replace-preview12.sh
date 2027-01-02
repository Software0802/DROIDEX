#!/bin/bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
installed="/Applications/DROIDEX Dev.app"
data="$HOME/Library/Application Support/DROIDEX Dev"
archive="$HOME/Library/Application Support/.droidex-dev-replaced"
version="1.8.4-preview.12"
commit="f682351da47241873a20b6726c430639805589d4"
asar_sha256="e821b5a4beb3e73b27483ce71290ac904dc1ebec2d00b730232ae1f18a0f0371"
log="$repo/release/replace-preview12.log"

bundle_field() {
  plutil -extract "$2" raw -o - "$1/Contents/Info.plist"
}

verify_preview12() {
  local digest
  test "$(bundle_field "$1" CFBundleIdentifier)" = app.software0802.droidex.dev &&
    test "$(bundle_field "$1" CFBundleShortVersionString)" = "$version" &&
    grep -a -q "\"previewSource\": *\"$commit\"" "$1/Contents/Resources/app.asar" &&
    digest="$(shasum -a 256 < "$1/Contents/Resources/app.asar")" &&
    test "${digest%% *}" = "$asar_sha256" &&
    codesign --verify --deep --strict "$1"
}

case "${1:-}" in
  start)
    test "$#" -eq 2
    candidate="$2"
    case "$candidate" in
      /*/release/stage-"${commit:0:9}"-*/mac-arm64/DROIDEX\ Dev.app) ;;
      *) printf 'Pass the absolute path of the packaged preview.12 candidate.\n' >&2; exit 2 ;;
    esac
    test "$(bundle_field "$installed" CFBundleShortVersionString)" = '1.8.4-preview.11'
    test "$(bundle_field "$installed" CFBundleIdentifier)" = app.software0802.droidex.dev
    verify_preview12 "$candidate" || {
      printf 'The candidate does not match the verified preview.12 bundle.\n' >&2
      exit 1
    }
    if ! /bin/ps -axo comm= | awk -v executable="$installed/Contents/MacOS/DROIDEX Dev" '
      $0 == executable { running = 1 }
      END { exit !running }
    '; then
      printf 'Could not confirm that the installed DROIDEX Dev is still running.\n' >&2
      exit 1
    fi
    mkdir -p "$repo/release"
    if [ -e "$log" ]; then
      grep -q ' STOPPED:' "$log" || {
        printf 'A replacement log already exists at %s\n' "$log" >&2
        exit 1
      }
      saved="$log.stopped-$(date +%Y%m%d-%H%M%S)"
      test ! -e "$saved"
      mv "$log" "$saved"
    fi
    exec "$repo/tools/preview/start-replace.sh" "$installed" "$candidate" "$version" "$commit" "$data" "$log" "$asar_sha256"
    ;;
  readback)
    test "$#" -eq 1
    done_line="$(grep -F "DONE: $version is in place. Old app kept at " "$log" | tail -1)"
    previous="${done_line##*Old app kept at }"
    case "$previous" in
      "$installed.previous-"????????-??????) ;;
      *) printf 'Unexpected previous app path: %s\n' "$previous" >&2; exit 2 ;;
    esac
    backup_line="$(grep -F 'data copied to ' "$log" | tail -1)"
    backup="${backup_line##*data copied to }"
    case "$backup" in
      "$data.before-$version-"????????-??????) ;;
      *) printf 'Unexpected backup path: %s\n' "$backup" >&2; exit 2 ;;
    esac
    test -d "$backup"
    verify_preview12 "$installed"
    mkdir -p "$archive"
    destination="$archive/${previous##*/}"
    if [ -d "$previous" ]; then
      test -d "$previous/Contents.off"
      test ! -e "$destination"
      mv "$previous" "$destination"
    fi
    test -d "$destination/Contents.off"
    printf 'Installed %s (%s) at %s\n' "$version" "$commit" "$installed"
    printf 'Pre-upgrade data backup kept at %s\n' "$backup"
    printf 'Previous version kept at %s\n' "$destination"
    ;;
  *)
    printf 'Usage: %s start ABSOLUTE_CANDIDATE | readback\n' "$0" >&2
    exit 2
    ;;
esac

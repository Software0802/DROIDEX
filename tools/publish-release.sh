#!/usr/bin/env bash
# Only promote the bytes accepted from the signed candidate, never rebuild.
set -euo pipefail
OPERATION=publish
source tools/check-release-source.sh

: "${IMMUTABILITY_TOKEN:?Missing IMMUTABILITY_TOKEN}"
test "$(GH_TOKEN="$IMMUTABILITY_TOKEN" gh api "repos/$repo/immutable-releases" --jq .enabled)" = true
unset IMMUTABILITY_TOKEN

assets=(droidex-{arm64,x64}.{dmg,zip} SOURCE SHA256SUMS)
(
  cd release
  test "$(cat SOURCE)" = "Software0802/DROIDEX $SOURCE_SHA $version $version $CANDIDATE_RUN"
  sha256sum --check --strict SHA256SUMS
)
gh release verify-asset --help >/dev/null

if ! grep -Fxq "$tag" <<<"$tags"; then
  # Reserve a lightweight tag at the approved SHA. A failed attempt can leave
  # this tag behind. Never overwrite, move or delete an existing reference.
  refs="$(gh api "repos/$repo/git/matching-refs/tags/$tag" --jq '.[].ref')"
  if ! grep -Fxq "refs/tags/$tag" <<<"$refs"; then
    gh api --method POST "repos/$repo/git/refs" -f ref="refs/tags/$tag" -f sha="$SOURCE_SHA" >/dev/null
  fi
  test "$(gh api "repos/$repo/git/ref/tags/$tag" --jq .object.sha)" = "$SOURCE_SHA"
  gh release create "$tag" --draft --verify-tag --target "$SOURCE_SHA" --repo "$repo" \
    --title "DROIDEX $tag" --notes-file "docs/releases/$tag.md"
  gh release upload "$tag" "${assets[@]/#/release/}" --repo "$repo"
  remote="$(gh release view "$tag" --repo "$repo" --json assets,isDraft)"
  jq -e --argjson count "${#assets[@]}" '.isDraft and (.assets | length == $count)' <<<"$remote"
  for asset in "${assets[@]}"; do
    digest="$(sha256sum "release/$asset" | cut -d' ' -f1)"
    test "$(jq -r --arg name "$asset" '.assets[] | select(.name == $name) | .digest' <<<"$remote")" = "sha256:$digest"
  done
  test "$(gh api "repos/$repo/git/ref/tags/$tag" --jq .object.sha)" = "$SOURCE_SHA"
  gh release edit "$tag" --repo "$repo" --draft=false
fi

# Pre-existing drafts are never published by a retry.
OPERATION=appcast bash tools/check-release-source.sh
for attempt in {1..13}; do
  if gh release verify "$tag" --repo "$repo"; then break; fi
  if [[ "$attempt" == 13 ]]; then exit 1; fi
  sleep 5
done
for asset in "${assets[@]}"; do
  gh release verify-asset "$tag" "release/$asset" --repo "$repo"
  curl --proto '=https' --fail --location --silent --show-error --retry 3 \
    "https://github.com/$repo/releases/download/$tag/$asset" -o "$RUNNER_TEMP/$asset"
  cmp "release/$asset" "$RUNNER_TEMP/$asset"
done

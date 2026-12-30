#!/usr/bin/env bash
set -euo pipefail

repo=Software0802/DROIDEX
branch=integration/droiedx
[[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_REPOSITORY" == "$repo" ]] || exit 1
[[ "$GITHUB_REF" == "refs/heads/$branch" && "$SOURCE_SHA" =~ ^[a-f0-9]{40}$ ]] || exit 1
[[ "$SOURCE_SHA" == "$GITHUB_SHA" && "$SOURCE_SHA" == "$REVIEWED_SHA" ]] || exit 1
test "$(git rev-parse HEAD)" = "$SOURCE_SHA"
test "$(gh api "repos/$repo/branches/integration%2Fdroiedx" --jq .commit.sha)" = "$SOURCE_SHA"
if [[ "$GITHUB_JOB" != identity ]]; then
  # Approval may have been revoked since the workflow read its variables.
  : "${REVIEW_TOKEN:?Missing REVIEW_TOKEN}"
  test "$(GH_TOKEN="$REVIEW_TOKEN" gh api "repos/$repo/actions/variables/MACOS_REVIEWED_SHA" --jq .value)" = "$SOURCE_SHA"
fi
test "$(gh api "repos/$repo" --jq .visibility)" = public

version="$(node -p "require('./package.json').version")"
[[ "$version" =~ ^[1-9][0-9]{0,3}\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$ ]] || exit 1
tag="v$version"
test -s "docs/releases/$tag.md"
test -f electron/updateChannel.cjs

# Never serve an older build, even on a retry after a lengthy approval.
tags="$(gh api --paginate "repos/$repo/releases?per_page=100" --jq '.[].tag_name')"
newest="$(printf '%s\n' "$tags" "$tag" | sort -V | tail -1)"
if [[ "$newest" != "$tag" ]]; then
  echo "A newer or unrecognized release exists: $newest" >&2
  exit 1
fi

case "$OPERATION" in
  candidate)
    if grep -Fxq "$tag" <<<"$tags"; then
      echo "$tag already exists. Reuse the accepted candidate or bump the version." >&2
      exit 1
    fi
    ;;
  publish)
    [[ "$CANDIDATE_RUN" =~ ^[1-9][0-9]*$ && "$CANDIDATE_SHA256" =~ ^[a-f0-9]{64}$ ]] || exit 1
    gh api "repos/$repo/actions/runs/$CANDIDATE_RUN" |
      jq -e --arg sha "$SOURCE_SHA" --arg branch "$branch" --arg repo "$repo" '
        .head_repository.full_name == $repo and .head_branch == $branch and .head_sha == $sha
        and .path == ".github/workflows/release-macos.yml" and .event == "workflow_dispatch"
        and .conclusion == "success"'
    ;;
  appcast)
    test "$(gh api "repos/$repo/git/ref/tags/$tag" --jq .object.sha)" = "$SOURCE_SHA"
    gh api "repos/$repo/releases/tags/$tag" |
      jq -e '.immutable == true and .draft == false and .prerelease == false'
    ;;
  *) exit 1 ;;
esac

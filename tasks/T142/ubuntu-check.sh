#!/usr/bin/env bash
# Runs DROIDEX checks on the Ubuntu build machine and brings the logs back.
#
#   ubuntu-check.sh <commit|fork:branch> <check>...
#
# commit       anything git resolves here, pushed or not
# fork:branch  a branch of the public fork, fetched on the server
#
# typecheck         app and sidecar
# build             npm run build
# test:FILE[,FILE]  node tools/run-tests.mjs FILE...
# e2e:SPEC[,SPEC]   renderer build, then Playwright on those specs
# sh:COMMAND        any command in the checkout, under xvfb
#
# DROIDEX_UBUNTU_SSH  ssh arguments that reach the machine (required)
# DROIDEX_UBUNTU_OUT  where logs land (default: $TMPDIR/ubuntu-check)
#
# The exit status is 0 only when every check passed.
set -euo pipefail

FORK=https://github.com/Software0802/DROIDEX.git
BASE=agent-work/droidex # under the server's home

[ $# -ge 2 ] || { sed -n '2,19p' "${BASH_SOURCE[0]}" >&2; exit 2; }
[ -n "${DROIDEX_UBUNTU_SSH:-}" ] || { echo 'Set DROIDEX_UBUNTU_SSH.' >&2; exit 2; }
ref=$1
shift
# shellcheck disable=SC2086 # the variable holds several ssh arguments
remote() { ssh -o BatchMode=yes -o ServerAliveInterval=30 $DROIDEX_UBUNTU_SSH "$@"; }

id=$(date +%m%d-%H%M%S)-$$-$RANDOM
run=$BASE/runs/$id

# The mirror is shared by every run, so one run at a time changes it.
have=$(remote "mkdir -p $run/logs && cd $BASE && flock repo.lock sh -c '
  [ -d repo.git ] || git clone -q --bare $FORK repo.git
  git -C repo.git config gc.auto 0
  git -C repo.git config core.fsync all
  git -C repo.git fetch -q $FORK \"+refs/heads/*:refs/heads/*\"
' && git -C repo.git for-each-ref --format='%(objectname)'")

case $ref in
  fork:*)
    sha=$(remote "git -C $BASE/repo.git rev-parse --verify -q 'refs/heads/${ref#fork:}^{commit}'") ||
      { echo "The fork has no branch ${ref#fork:}." >&2; exit 2; }
    ;;
  *)
    sha=$(git rev-parse --verify "$ref^{commit}")
    if [ "$ref" = HEAD ] && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
      echo 'Warning: uncommitted changes are not sent, only the commit.' >&2
    fi
    if ! remote "git -C $BASE/repo.git cat-file -e '$sha^{commit}' 2>/dev/null"; then
      known=$(printf '%s\n' "$have" | git cat-file --batch-check='%(objectname) %(objecttype)' |
        awk '$2 == "commit" || $2 == "tag" { print "^" $1 }')
      tmp=refs/tmp/ubuntu-check/$id
      git update-ref "$tmp" "$sha"
      trap 'git update-ref -d "$tmp"' EXIT
      # shellcheck disable=SC2086 # one argument per excluded commit
      git bundle create -q - "$tmp" $known | remote "cat >$run/commits.bundle &&
        cd $BASE && flock repo.lock git -C repo.git fetch -q ../runs/$id/commits.bundle $tmp:refs/runs/$id"
    fi
    ;;
esac

printf '%s\n' "$@" | remote "cat >$run/checks"

remote "cat >$run/run.sh" <<'REMOTE'
#!/bin/bash
set -uo pipefail
id=$1 sha=$2
base=$HOME/agent-work/droidex
run=$base/runs/$id
logs=$run/logs

# Two checkouts, each on its own four threads, leaving half the machine for its
# other services. A run holds one from start to end.
waited=
while :; do
  for n in 1 2; do
    exec 9>"$base/slot$n.lock"
    flock -n 9 && break 2
  done
  [ -n "$waited" ] || echo 'Both checkouts are busy; waiting.'
  waited=1
  sleep 10
done
cores=$(((n - 1) * 4))-$((n * 4 - 1))
slot=$base/slots/$n
src=$slot/src

# Nothing is inherited: no agent login or profile of the real home is visible.
# /tmp keeps socket paths short.
tmp=/tmp/dx-$id
mkdir -p "$run/home" "$tmp/runtime" "$slot" "$base/cache"
chmod 700 "$tmp" "$tmp/runtime"
isolated=(env -i
  PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 CI=1
  HOME="$run/home" TMPDIR="$tmp" XDG_RUNTIME_DIR="$tmp/runtime"
  XDG_CONFIG_HOME="$run/home/.config" XDG_CACHE_HOME="$run/home/.cache"
  XDG_DATA_HOME="$run/home/.local/share" XDG_STATE_HOME="$run/home/.local/state"
  npm_config_cache="$base/cache/npm" npm_config_devdir="$base/cache/node-gyp"
  npm_config_audit=false npm_config_fund=false
  electron_config_cache="$base/cache/electron"
  ELECTRON_BUILDER_CACHE="$base/cache/electron-builder"
  PLAYWRIGHT_BROWSERS_PATH="$base/cache/ms-playwright" PLAYWRIGHT_SKIP_BROWSER_GC=1
  # Ubuntu forbids the user namespaces the unpackaged Electron needs.
  ELECTRON_DISABLE_SANDBOX=1
  DROIDEX_UBUNTU_RUN="$id")

# Electron, Xvfb and servers can outlive the check that started them.
kill_leftovers() {
  local environ pid
  for environ in /proc/[0-9]*/environ; do
    if grep -qzxF "DROIDEX_UBUNTU_RUN=$id" "$environ" 2>/dev/null; then
      pid=${environ#/proc/}
      kill -9 "${pid%/environ}" 2>/dev/null
    fi
  done
}
# A marker still there means the machine went down mid-run, which can leave
# half-written files, so that checkout is set aside.
if [ -e "$slot/busy" ]; then
  echo "Checkout $n was cut off by a crash; kept as $slot.broken-$id."
  mv "$slot" "$slot.broken-$id" && mkdir -p "$slot" || exit 2
fi
: >"$slot/busy"
finish() { kill_leftovers; rm -f "$slot/busy"; }
trap finish EXIT
trap 'exit 130' HUP INT TERM PIPE

failed=0
count=0
step() { # name command
  count=$((count + 1))
  local log started status
  log=$logs/$count-$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-60).log
  started=$SECONDS
  (cd "$src" && exec "${isolated[@]}" timeout -k 15 2400 taskset -c "$cores" nice -n 10 \
    bash -o pipefail -c "$2") >"$log" 2>&1 9>&-
  status=$?
  kill_leftovers
  printf '%-4s %5ss  %s\n' "$([ $status = 0 ] && echo ok || echo FAIL)" $((SECONDS - started)) "$1" |
    tee -a "$logs/summary.txt"
  if [ $status != 0 ]; then
    failed=1
    echo "--- last lines of ${log##*/} (exit $status)"
    tail -n 30 "$log"
    echo '---'
  fi
  return $status
}

echo "commit $sha, checkout $n, threads $cores" | tee "$logs/summary.txt"

if [ ! -d "$src/.git" ]; then
  git clone -q --no-checkout --shared "$base/repo.git" "$src" &&
    git -C "$src" sparse-checkout set --no-cone '/*' '!/sidecar/regression/' || exit 2
fi
git -C "$src" checkout -q --force --detach "$sha" || exit 2
if [ -e "$src/sidecar/regression" ]; then
  echo 'FATAL: the held-out directory was checked out.' >&2
  exit 2
fi

# Dependencies are reinstalled only when a lockfile or Node changes.
stamp=$( (node -v; cat "$src/package-lock.json" "$src/sidecar/package-lock.json") | sha256sum)
if [ "$stamp" != "$(cat "$slot/installed" 2>/dev/null)" ]; then
  : >"$slot/installed"
  step install 'npm ci && npm ci --prefix sidecar' || exit 1
  sync
  printf '%s\n' "$stamp" >"$slot/installed"
fi

while IFS= read -r check <&8; do
  case $check in
    typecheck) step "$check" 'npm run typecheck && npm run sidecar:typecheck' ;;
    build) step "$check" 'npm run build' ;;
    test:*) files=${check#test:}; step "$check" "node tools/run-tests.mjs ${files//,/ }" ;;
    e2e:*)
      specs=${check#e2e:}
      step "$check" "flock '$base/cache/browsers.lock' npx playwright install --only-shell chromium &&
        npm run build:renderer && xvfb-run -a npx playwright test --workers=4 ${specs//,/ }"
      ;;
    sh:*) step "$check" "xvfb-run -a bash -o pipefail -c $(printf '%q' "${check#sh:}")" ;;
    *) echo "FAIL     0s  unknown check: $check" | tee -a "$logs/summary.txt"; failed=1 ;;
  esac
done 8<"$run/checks"

# Playwright keeps its report in the checkout, which the next run reuses.
for report in playwright-report test-results; do
  [ -d "$src/$report" ] && [ -n "$(find "$src/$report" -newer "$run/checks" -print -quit)" ] &&
    cp -r "$src/$report" "$run/$report"
done
exit $failed
REMOTE

status=0
remote "bash $run/run.sh $id $sha" || status=$?
if [ $status = 255 ]; then
  echo "Lost the connection to the server. See ~/$run/logs there once it is back." >&2
  exit 255
fi

out=${DROIDEX_UBUNTU_OUT:-${TMPDIR:-/tmp}/ubuntu-check}/$id
mkdir -p "$out"
remote "tar -C $run/logs -cf - ." | tar -xf - -C "$out"
echo "logs: $out"
echo "on the server: ~/$run"
exit $status

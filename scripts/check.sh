#!/usr/bin/env bash
# Run everything a pull request must pass, for both languages. CI runs this too.
# Checks run at the same time, except that tests marked `containers` in pytest wait for the browser
# tests. Every failure is reported, and any failure exits non-zero.
# Usage: scripts/check.sh
set -euo pipefail
unset CDPATH

cd "$(dirname "$0")/.."

# A rebase can bring in new dependencies.
scripts/setup.sh

logs=$(mktemp -d)
names=()
pids=()

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  # Let a check that started containers remove them.
  [ ${#pids[@]} -eq 0 ] || kill "${pids[@]}" 2>/dev/null || true
  wait
  rm -rf "$logs"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start() {
  local name=$1
  shift
  "$@" >"$logs/${#names[@]}" 2>&1 &
  names+=("$name")
  pids+=($!)
}

start "Python lint" uv run --no-sync ruff check
start "Python format" uv run --no-sync ruff format --check
start "Python typecheck" uv run --no-sync mypy
start "TypeScript lint" pnpm run lint
start "TypeScript format" pnpm run format:check
start "TypeScript typecheck" pnpm run typecheck
start "TypeScript tests" pnpm run test
# Builds the board first.
start "Browser tests" scripts/with-services.sh pnpm run test:browser
browser_pid=$!
# Chromium can fail with ERR_NETWORK_CHANGED when containers start or stop, so these keep their
# services until the browser tests end.
start "Python tests" env WAYPOINT_KEEP_SERVICES_WHILE="$browser_pid" \
  scripts/with-services.sh uv run --no-sync pytest -m "not containers"

failed=0
i=0
while [ "$i" -lt ${#names[@]} ]; do
  if wait "${pids[$i]}"; then
    echo "pass  ${names[$i]}"
  else
    failed=$((failed + 1))
    echo "FAIL  ${names[$i]}"
    sed 's/^/      /' "$logs/$i"
  fi
  if [ "${pids[$i]}" = "$browser_pid" ]; then
    start "Python container tests" uv run --no-sync pytest -m containers
  fi
  i=$((i + 1))
done
pids=()

if [ "$failed" -gt 0 ]; then
  echo "$failed of ${#names[@]} checks failed"
  exit 1
fi
echo "all ${#names[@]} checks passed"

#!/usr/bin/env bash
# Start everything with the one command of README.md, and sign in as the sample people in a browser.
# Uses a name of its own and free ports, and removes the containers and their data again.
# Usage: scripts/try-test.sh [--screenshots]
#   --screenshots  take the pictures in docs/images instead. Needs a connection, for the map
set -euo pipefail
unset CDPATH

case $* in
  '') ;;
  --screenshots) export WAYPOINT_SCREENSHOTS=1 ;;
  *) echo "usage: scripts/try-test.sh [--screenshots]" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME="waypoint-try-$$" COMPOSE_FILE="$PWD/compose.try.yaml"
# Port 0 lets Docker pick a free one.
export WAYPOINT_PORT=0 WAYPOINT_GRAFANA_PORT=0
command_pid=

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [ -n "$command_pid" ]; then
    kill "$command_pid" 2>/dev/null || true
    wait "$command_pid" 2>/dev/null || true
  fi
  [ "$status" -eq 0 ] || docker compose logs --no-color --tail 100 server sample proxy >&2 || true
  docker compose down --volumes --rmi local --timeout 1 >&2 ||
    echo "try-test: could not remove $COMPOSE_PROJECT_NAME" >&2
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Runs a command in the background, because bash runs a trap only after one in front has ended.
run() {
  "$@" <&0 &
  command_pid=$!
  local status=0
  wait "$command_pid" || status=$?
  command_pid=
  return "$status"
}

run docker compose up --build --detach --wait >&2
run pnpm --filter @waypoint/board exec playwright test --config playwright.try.config.ts

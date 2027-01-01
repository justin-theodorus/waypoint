#!/usr/bin/env bash
# Measure how fast operations reach the other members, how many editors and trips the servers can
# take, and how much a trip stores. Starts servers of its own on free ports and removes them again.
# The report goes to stdout. docs/operating.md says how to read it.
# Usage: scripts/load-test.sh [--short] [other arguments, see --help]
set -euo pipefail
unset CDPATH

cd "$(dirname "$0")/.."

# Without starting anything first.
for argument in "$@"; do
  case $argument in -h | --help) exec uv run python -m server.loadtest --help ;; esac
done

export COMPOSE_PROJECT_NAME="waypoint-load-$$" COMPOSE_PROFILES=servers
# Port 0 lets Docker pick a free one.
export WAYPOINT_PORT=0 WAYPOINT_POSTGRES_PORT=0 WAYPOINT_REDIS_PORT=0
export WAYPOINT_SERVERS="${WAYPOINT_SERVERS:-2}"
export WAYPOINT_COMPARE_INTERVAL_SECONDS="${WAYPOINT_COMPARE_INTERVAL_SECONDS:-5}"
# Everyone arrives at once here, and every connection would add a step to every trace.
export WAYPOINT_CONNECTIONS_PER_SECOND=1000 WAYPOINT_TRACE_RATIO=0
command_pid=

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [ -n "$command_pid" ]; then
    kill "$command_pid" 2>/dev/null || true
    wait "$command_pid" 2>/dev/null || true
  fi
  [ "$status" -eq 0 ] || docker compose logs --no-color --tail 100 server proxy >&2 || true
  docker compose down --volumes --rmi local --timeout 1 >&2 ||
    echo "load-test: could not remove $COMPOSE_PROJECT_NAME" >&2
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

run docker compose up --build --detach --wait --wait-timeout 120 >&2
WAYPOINT_DATABASE_URL="postgresql://waypoint:waypoint@$(docker compose port postgres 5432)/waypoint"
export WAYPOINT_DATABASE_URL

run uv run python -m server.loadtest \
  --url "http://$(docker compose port proxy 80)" \
  --project "$COMPOSE_PROJECT_NAME" \
  --setting "Command=scripts/load-test.sh${*:+ $*}" \
  --setting "Sync servers=$WAYPOINT_SERVERS, behind Caddy in Docker Compose, on this machine" \
  --setting "WAYPOINT_COMPARE_INTERVAL_SECONDS=$WAYPOINT_COMPARE_INTERVAL_SECONDS" \
  --setting "WAYPOINT_CONNECTIONS_PER_SECOND=$WAYPOINT_CONNECTIONS_PER_SECOND" \
  --setting "WAYPOINT_TRACE_RATIO=$WAYPOINT_TRACE_RATIO" \
  "$@"

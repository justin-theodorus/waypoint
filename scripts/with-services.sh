#!/usr/bin/env bash
# Run a command with its own throwaway Postgres and Redis from compose.yaml, on free ports.
# The command finds them in WAYPOINT_DATABASE_URL and WAYPOINT_REDIS_URL.
# With WAYPOINT_KEEP_SERVICES_WHILE=<pid> they stay until that process has ended too.
# Usage: scripts/with-services.sh <command> [args...]
set -euo pipefail
unset CDPATH

[ $# -gt 0 ] || { echo "usage: scripts/with-services.sh <command> [args...]" >&2; exit 2; }

compose_file=$(cd "$(dirname "$0")/.." && pwd)/compose.yaml
project="waypoint-run-$$"
# Port 0 lets Docker pick a free one.
export WAYPOINT_POSTGRES_PORT=0 WAYPOINT_REDIS_PORT=0
command_pid=

compose() { docker compose --project-name "$project" --file "$compose_file" "$@"; }

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [ -n "$command_pid" ]; then
    kill "$command_pid" 2>/dev/null || true
    wait "$command_pid" 2>/dev/null || true
  fi
  compose down --volumes --timeout 1 >&2 || echo "with-services: could not remove $project" >&2
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose up --detach --wait --wait-timeout 90 >&2
postgres=$(compose port postgres 5432)
redis=$(compose port redis 6379)
export WAYPOINT_DATABASE_URL="postgresql://waypoint:waypoint@$postgres/waypoint"
export WAYPOINT_REDIS_URL="redis://$redis"

# In the background, because bash runs a trap only after a foreground command has ended.
"$@" <&0 &
command_pid=$!
status=0
wait "$command_pid" || status=$?
command_pid=
# Not in cleanup, so that an interrupt still removes them at once.
while [ -n "${WAYPOINT_KEEP_SERVICES_WHILE:-}" ] \
  && kill -0 "$WAYPOINT_KEEP_SERVICES_WHILE" 2>/dev/null; do
  sleep 1
done
exit "$status"

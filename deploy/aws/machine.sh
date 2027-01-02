#!/usr/bin/env bash
# Waypoint on its machine, as root. `stack.sh deploy` installs this as /usr/local/bin/waypoint.
# It works on the machine of the load generator too, except for what needs the servers.
#
#   waypoint up <commit>            build and start everything at a commit, branch or tag of the
#                                   public repository
#   waypoint checkout <commit>      only get that commit
#   waypoint lease 5h               stop this machine 5 hours from now (90m also works)
#   waypoint mail                   take over the mail server that stack.sh has saved
#   waypoint settings [NAME=VALUE]  run the servers with these settings and no others
#   waypoint load-test <url> [...]  run the load test against the servers at that address
#   waypoint compose <arguments>    run docker compose on what runs here
#   waypoint status                 show the lease, the services, memory and disk
set -euo pipefail
unset CDPATH

# Systems Manager sets no home.
export HOME=/root AWS_REGION=ap-southeast-1 AWS_PAGER=""
repository=https://github.com/justin-theodorus/waypoint.git
checkout=/opt/waypoint
state=/etc/waypoint
lease_pattern='^([1-9][0-9]{0,3})([hm])$'
longest_lease_minutes=$((23 * 60))

fail() { echo "waypoint: $1" >&2; exit 1; }

# fetch <file> <sha256> <url>
fetch() {
  [ ! -e "$1" ] || ! sha256sum --check --status <<<"$2  $1" || return 0
  curl --silent --show-error --fail --location --retry 3 --output "$1.new" "$3"
  sha256sum --check --quiet <<<"$2  $1.new"
  chmod 755 "$1.new"
  mv "$1.new" "$1"
}

install_tools() {
  dnf install --quiet --assumeyes docker git jq
  local plugins=/usr/local/lib/docker/cli-plugins
  mkdir -p "$plugins"
  fetch "$plugins/docker-compose" e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce \
    https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-linux-aarch64
  fetch "$plugins/docker-buildx" 05c88e0f9152825e609a1cdb391faf14d5f94d23d071eaecb87bae69d98da8b8 \
    https://github.com/docker/buildx/releases/download/v0.39.1/buildx-v0.39.1.linux-arm64
  fetch /opt/uv.tar.gz 88e800834007cc5efd4675f166eb2a51e7e3ad19876d85fa8805a6fb5c922397 \
    https://github.com/astral-sh/uv/releases/download/0.11.21/uv-aarch64-unknown-linux-gnu.tar.gz
  tar --extract --gzip --file /opt/uv.tar.gz --directory /usr/local/bin --strip-components 1

  if [ ! -e /etc/docker/daemon.json ]; then
    mkdir -p /etc/docker
    cat >/etc/docker/daemon.json <<'JSON'
{
  "log-opts": { "max-size": "20m", "max-file": "3" },
  "builder": { "gc": { "enabled": true, "defaultKeepStorage": "6GB" } }
}
JSON
  fi
  systemctl enable --quiet --now docker
  (umask 077 && mkdir -p "$state" && touch "$state"/{postgres,proxies,mail,settings}.env)
  [ -d "$checkout" ] || git clone --quiet "$repository" "$checkout"
}

check_out() {
  local commit
  cd "$checkout"
  git fetch --quiet --tags --force origin
  commit=$(git rev-parse --quiet --verify "origin/$1^{commit}" || git rev-parse --verify "$1^{commit}")
  git checkout --quiet --detach "$commit"
  echo "The checkout is at $(git log -1 --format='%h %s')"
}

compose() {
  cd "$checkout"
  docker compose --env-file "$state/postgres.env" --env-file "$state/proxies.env" \
    --env-file "$state/mail.env" --env-file "$state/settings.env" --file compose.yaml --file deploy/aws/compose.yaml \
    --profile servers --profile monitoring "$@"
}

# In Parameter Store, so that it is in neither the template nor the history of commands.
read_secret() {
  aws ssm get-parameter --with-decryption --name "$1" --query Parameter.Value --output text
}

# replace <file>: with what comes in, all at once and for root only.
replace() (
  umask 077
  cat >"$1.new"
  mv "$1.new" "$1"
)

read_postgres_password() {
  local password
  password=$(read_secret waypoint-postgres-password)
  echo "WAYPOINT_POSTGRES_PASSWORD=$password" | replace "$state/postgres.env"
}

# CloudFront connects from addresses of its own, not from its interfaces in our network. Without the
# current ones, Caddy would take every visitor for CloudFront, and believe nobody.
read_cloudfront_addresses() {
  local ranges
  ranges=$(curl --silent --show-error --fail --retry 3 https://ip-ranges.amazonaws.com/ip-ranges.json |
    jq --raw-output '[.prefixes[] | select(.service == "CLOUDFRONT_ORIGIN_FACING").ip_prefix] | unique | join(" ")')
  [[ $ranges =~ ^[0-9./\ ]+$ ]] || fail "AWS did not say where CloudFront connects from"
  echo "WAYPOINT_TRUSTED_PROXIES=$ranges" | replace "$state/proxies.env"
}

start_servers() { compose up --detach --wait --remove-orphans; }

up() {
  check_out "$1"
  read_postgres_password
  read_cloudfront_addresses
  compose build
  start_servers
  docker image prune --force >/dev/null
}

# In quotes, because a password may have a $, which Compose would take for a variable.
use_mail() {
  local url sender
  url=$(read_secret waypoint-smtp-url)
  sender=$(read_secret waypoint-email-from)
  [[ $url$sender != *[\'$'\n']* ]] || fail "the mail settings must not have quotes or more than a line"
  printf "WAYPOINT_SMTP_URL='%s'\nWAYPOINT_EMAIL_FROM='%s'\n" "$url" "$sender" |
    replace "$state/mail.env"
  start_servers
  echo "The servers send sign-in codes through $(sed -E 's|.*@||' <<<"$url")"
}

use_settings() {
  local each
  for each in "$@"; do
    [[ $each =~ ^WAYPOINT_(COMPARE_INTERVAL_SECONDS|CONNECTIONS_PER_SECOND|TRACE_RATIO)=[0-9.]+$ ]] ||
      fail "$each is not a setting that compose.yaml takes"
  done
  printf '%s\n' "$@" | replace "$state/settings.env"
  start_servers
}

lease() {
  [[ ${1:-} =~ $lease_pattern ]] || fail "a lease looks like 5h or 90m"
  local minutes=${BASH_REMATCH[1]}
  [ "${BASH_REMATCH[2]}" = m ] || minutes=$((minutes * 60))
  [ "$minutes" -le "$longest_lease_minutes" ] || fail "the longest lease is 23h"
  shutdown --poweroff "+$minutes"
}

load_test() {
  local url=$1 password
  shift
  cd "$checkout"
  password=$(read_secret waypoint-postgres-password)
  WAYPOINT_DATABASE_URL="postgresql://waypoint:$password@${url#http://}/waypoint" \
    uv run --quiet --locked python -m server.loadtest --url "$url" "$@"
}

status() {
  shutdown --show 2>&1 || true
  git -C "$checkout" log -1 --format='The checkout is at %h %s'
  docker ps --format 'table {{.Names}}\t{{.Status}}'
  free --human
  df --human-readable /
}

command=${1:-}
[ $# = 0 ] || shift
case $command in
  install) install_tools ;;
  up) up "${1:?which commit}" ;;
  checkout) check_out "${1:?which commit}" ;;
  lease) lease "$@" ;;
  mail) use_mail ;;
  settings) use_settings "$@" ;;
  load-test) load_test "${1:?which address}" "${@:2}" ;;
  compose) compose "$@" ;;
  status) status ;;
  *) fail "$(sed -n '2,/^set/s/^# \{0,1\}//p' "$0")" ;;
esac

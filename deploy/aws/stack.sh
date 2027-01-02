#!/usr/bin/env bash
# Waypoint on AWS, from your own computer. docs/aws.md explains it, with what it costs.
# Needs jq, python3, openssl, the AWS CLI 2 with its Session Manager plugin, and a signed-in
# profile. WAYPOINT_AWS_PROFILE names it, or else AWS_PROFILE.
#
#   stack.sh deploy [commit]       create or update everything and run Waypoint at a commit, branch
#                                  or tag that is on GitHub (main), for 3 hours. Takes about 20
#                                  minutes at first
#   stack.sh mail [sender] [...]   have SES send the sign-in codes from this address to these. Without
#                                  any, the addresses are the lines of deploy/aws/.env.mail
#   stack.sh smtp                  send them through another mail server, which it asks you for
#   stack.sh status                show the address, the leases, the services and the resources in use
#   stack.sh start [5h]            start the machine for 3 hours, or as long as you say
#   stack.sh lease 5h              stop everything 5 hours from now instead (90m also works, 23h at most)
#   stack.sh stop                  stop everything now
#   stack.sh connect               Grafana and Prometheus on this computer, until Ctrl-C
#   stack.sh shell [load]          a root shell on the machine, or on that of the load generator
#   stack.sh settings [NAME=VALUE] run the servers with these settings, or with the usual ones
#   stack.sh load up [5h]          create the second machine, for the load generator
#   stack.sh load down             delete it
#   stack.sh load-test [...]       run the load test from there, past CloudFront
#   stack.sh remove --yes          delete everything, with all trips
#   stack.sh left                  list what is left on AWS. Fails if there is anything
#
# A lease that ends after the daily stop at 04:00 in Singapore also needs --past-daily-stop.
set -euo pipefail
unset CDPATH

cd "$(dirname "$0")"
[ -z "${WAYPOINT_AWS_PROFILE:-}" ] || export AWS_PROFILE=$WAYPOINT_AWS_PROFILE
# Everything is named for one region, and CloudFront and IAM have none.
export AWS_REGION=ap-southeast-1 AWS_PAGER=""
stack=waypoint-stack
# What CloudFormation may do. It cannot use the session of `aws login`.
builder=waypoint-cloudformation
schedule=waypoint-daily-stop
cloudfront_role=AWSServiceRoleForCloudFrontVPCOrigin
# Not the ports of a stack on this computer.
grafana_port=13000 prometheus_port=19090

daily_stop_hour=4
# How long after the lease the daily stop comes, if it has to come later than usual.
grace_seconds=900
keep_alive_seconds=300
singapore_offset=$((8 * 3600)) day=86400

fail() { echo "stack.sh: $1" >&2; exit 1; }

# --- The stack ---------------------------------------------------------------

output() {
  aws cloudformation describe-stacks --stack-name "$stack" --output json |
    jq --raw-output --arg key "$1" '.Stacks[0].Outputs[]? | select(.OutputKey == $key).OutputValue'
}

# Stops here if there is none, because some commands of AWS take no name for all.
require_output() {
  local value
  value=$(output "$1")
  [ -n "$value" ] || fail "$2"
  echo "$value"
}

machine() { require_output MachineId "there is no machine; run stack.sh deploy"; }

# Assign this before using it: a failure inside an argument would go unnoticed, and without IDs some
# commands of AWS mean every machine of the account.
machines() {
  require_output MachineId "there is no machine; run stack.sh deploy"
  output LoadMachineId
}

account() { aws sts get-caller-identity --query Account --output text; }

# exists <command>: whether AWS finds what it asks for. Any other error ends the script.
exists() {
  local error
  ! error=$("$@" 2>&1 >/dev/null) || return 0
  [[ $error == *"does not exist"* || $error == *NoSuchEntity* || $error == *NotFoundException* ]] ||
    fail "$error"
  return 1
}

is_there() { exists aws cloudformation describe-stacks --stack-name "$stack"; }

has_builder() { exists aws iam get-role --role-name "$builder"; }

ensure_builder() {
  local account trust policy
  account=$(account)
  if ! has_builder; then
    trust=$(jq --null-input --arg account "$account" '{Version: "2012-10-17", Statement: [{
      Effect: "Allow", Principal: {Service: "cloudformation.amazonaws.com"}, Action: "sts:AssumeRole",
      Condition: {StringEquals: {"aws:SourceAccount": $account}}}]}')
    aws iam create-role --role-name "$builder" --assume-role-policy-document "$trust" \
      --tags Key=Project,Value=waypoint >/dev/null
    # A new role works only after a few seconds.
    sleep 15
  fi
  policy=$(sed "s/ACCOUNT/$account/g; s/REGION/$AWS_REGION/g" cloudformation-role.json)
  aws iam put-role-policy --role-name "$builder" --policy-name build --policy-document "$policy"
}

# apply [Parameter=value ...]: the others keep their values.
apply() {
  local stop_at=
  ! is_there || stop_at=$(read_daily_stop)
  aws cloudformation deploy --stack-name "$stack" --template-file stack.yaml \
    --role-arn "arn:aws:iam::$(account):role/$builder" --capabilities CAPABILITY_IAM \
    --tags Project=waypoint ${1:+--parameter-overrides "$@"}
  # A change to what it stops puts it back to the time in the template.
  [ -z "$stop_at" ] || [ "$(read_daily_stop)" = "$stop_at" ] || write_daily_stop "$stop_at"
}

# CloudFront makes this group with the VPC origin, so the rule for it takes a second round.
let_cloudfront_in() {
  local group
  group=$(aws ec2 describe-security-groups --output text --query 'SecurityGroups[].GroupId' --filters \
    "Name=vpc-id,Values=$(require_output VpcId "the stack has no VPC")" \
    'Name=group-name,Values=CloudFront-VPCOrigins-Service-SG*')
  [[ $group =~ ^sg-[0-9a-f]+$ ]] || fail "expected one security group of CloudFront, found '$group'"
  apply "CloudFrontGroup=$group"
}

# --- Secrets -----------------------------------------------------------------

# save_secret <name>: what comes in. Through a pipe, because every user of this computer can read the
# arguments of a command.
save_secret() {
  tr -d '\n' | aws ssm put-parameter --name "$1" --type SecureString --overwrite \
    --value file:///dev/stdin >/dev/null
  aws ssm add-tags-to-resource --resource-type Parameter --resource-id "$1" \
    --tags Key=Project,Value=waypoint
}

ensure_postgres_password() {
  # Postgres has the one that its data was created with.
  [ "$(aws ssm describe-parameters --query 'length(Parameters)' --output text \
    --parameter-filters Key=Name,Values=waypoint-postgres-password)" = 0 ] || return 0
  openssl rand -hex 32 | save_secret waypoint-postgres-password
}

# --- The machines ------------------------------------------------------------

start_machines() {
  local id
  aws ec2 start-instances --instance-ids "$@" >/dev/null
  aws ec2 wait instance-running --instance-ids "$@"
  for id in "$@"; do wait_for_connection "$id"; done
}

wait_for_connection() {
  local deadline=$((SECONDS + 300))
  until [ "$(aws ssm get-connection-status --target "$1" --query Status --output text)" = connected ]; do
    [ "$SECONDS" -lt "$deadline" ] || fail "$1 did not reach Systems Manager"
    sleep 3
  done
}

# on <machine> <command line>: as root, through Session Manager like everything else. Commands that
# Systems Manager runs by itself did not work with the session of `aws login`.
on() {
  local packed files status keep_alive
  files=$(mktemp -d)
  # In one piece, so that no shell in between takes it apart. The last line says how it ended.
  packed=$(gzip -9 <<<"$2" | base64 | tr -d '\n')
  packed="sudo bash -c \"bash <(base64 -d <<<$packed | gunzip) 2>&1 </dev/null; echo ended with \$?\""
  # The plugin stops when there is no more input, and this pipe never ends, because it is open for writing too.
  mkfifo "$files/open" "$files/silent"
  # Session Manager ends a session into which nobody has typed for 20 minutes. Without `sleep`, which
  # would outlive this and keep the output of the script open.
  until read -rt "$keep_alive_seconds"; do echo; done <>"$files/silent" >"$files/open" 2>/dev/null &
  keep_alive=$!
  disown
  aws ssm start-session --target "$1" --document-name AWS-StartNonInteractiveCommand \
    --parameters "$(jq --null-input --arg command "$packed" '{command: [$command]}')" <>"$files/open" |
    pass_on "$files/status"
  kill "$keep_alive" 2>/dev/null || true
  status=$(cat "$files/status" 2>/dev/null) || status="the session ended early"
  rm -r "$files"
  [ "$status" = 0 ] || fail "the command on the machine failed: $status"
}

# pass_on <file>: what the command says, line by line, and how it ended to the file.
pass_on() {
  local line
  while IFS= read -r line; do
    line=${line%$'\r'}
    case $line in
      'ended with '*) echo "${line#ended with }" >"$1" ;;
      # Around it, Session Manager has lines of its own.
      '' | 'Starting session with '* | 'Exiting session with '*) ;;
      *) echo "$line" ;;
    esac
  done
}

install_on() {
  on "$1" "set -e
echo $(gzip -9 <machine.sh | base64 | tr -d '\n') | base64 --decode | gunzip >/usr/local/bin/waypoint.new
chmod 755 /usr/local/bin/waypoint.new
mv /usr/local/bin/waypoint.new /usr/local/bin/waypoint
waypoint install"
}

# --- The lease and the daily stop --------------------------------------------

read_daily_stop() {
  aws scheduler get-schedule --name "$schedule" --query ScheduleExpression --output text
}

write_daily_stop() {
  local now
  now=$(aws scheduler get-schedule --name "$schedule" --output json)
  aws scheduler update-schedule --cli-input-json "$(jq --arg at "$1" '{Name, Description,
    ScheduleExpression: $at, ScheduleExpressionTimezone, FlexibleTimeWindow, Target}' <<<"$now")" >/dev/null
}

# plan_stop <lease> [--past-daily-stop]: sets `stop_at`, when the daily stop has to come.
plan_stop() {
  local seconds now until_stop end
  [[ $1 =~ ^([1-9][0-9]{0,3})([hm])$ ]] || fail "a lease looks like 5h or 90m, not '$1'"
  seconds=$((BASH_REMATCH[1] * 60))
  [ "${BASH_REMATCH[2]}" = m ] || seconds=$((seconds * 60))
  [ "$seconds" -le $((23 * 3600)) ] || fail "the longest lease is 23h; give another one before it ends"
  now=$((($(date +%s) + singapore_offset) % day))
  until_stop=$(((daily_stop_hour * 3600 - now + day) % day))
  stop_at="cron(0 $daily_stop_hour * * ? *)"
  [ "$seconds" -ge "$until_stop" ] || return 0
  [ "${2:-}" = --past-daily-stop ] ||
    fail "the daily stop at 0$daily_stop_hour:00 in Singapore comes before the end of $1; add --past-daily-stop"
  end=$(((now + seconds + grace_seconds) % day))
  stop_at="cron($((end % 3600 / 60)) $((end / 3600)) * * ? *)"
  echo "The daily stop comes 15 minutes after this lease, until the next lease or start"
}

# --- Commands ----------------------------------------------------------------

deploy() {
  local id image parameters=()
  plan_stop 3h "${2:-}"
  ensure_builder
  ensure_postgres_password
  # A stack that exists keeps its image: another one would replace the machine and its disk.
  if ! is_there; then
    image=$(aws ssm get-parameter --query Parameter.Value --output text \
      --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64)
    parameters+=("ImageId=$image")
  fi
  # A smaller one is enough to try something.
  [ -z "${WAYPOINT_MACHINE_TYPE:-}" ] || parameters+=("InstanceType=$WAYPOINT_MACHINE_TYPE")
  apply ${parameters[@]+"${parameters[@]}"}
  let_cloudfront_in
  write_daily_stop "$stop_at"
  id=$(machine)
  start_machines "$id"
  install_on "$id"
  on "$id" "waypoint lease 3h && waypoint up $(printf %q "${1:-main}")"
  echo "Waypoint is at $(output Address), for 3 hours"
}

start() {
  local id
  plan_stop "${1:-3h}" "${2:-}"
  id=$(machine)
  write_daily_stop "$stop_at"
  start_machines "$id"
  on "$id" "waypoint lease ${1:-3h}"
  echo "Waypoint is at $(output Address) in about a minute, for ${1:-3h}"
}

lease() {
  local id ids
  plan_stop "${1:-}" "${2:-}"
  write_daily_stop "$stop_at"
  ids=$(running_machines)
  for id in $ids; do on "$id" "waypoint lease $1"; done
}

running_machines() {
  local ids
  ids=$(machines)
  # shellcheck disable=SC2086 # IDs have no spaces
  aws ec2 describe-instances --instance-ids $ids --output text \
    --filters Name=instance-state-name,Values=running --query 'Reservations[].Instances[].InstanceId'
}

stop() {
  local ids
  ids=$(machines)
  # shellcheck disable=SC2086
  aws ec2 stop-instances --instance-ids $ids >/dev/null
  # shellcheck disable=SC2086
  aws ec2 wait instance-stopped --instance-ids $ids
  echo "Everything is stopped. The disks and the address stay"
}

status() {
  local id ids
  ids=$(machines)
  echo "Address: $(output Address)"
  echo "Daily stop, in Singapore: $(read_daily_stop)"
  # shellcheck disable=SC2016,SC2086
  aws ec2 describe-instances --instance-ids $ids --output text \
    --query 'Reservations[].Instances[].[Tags[?Key==`Name`]|[0].Value, InstanceType, State.Name, LaunchTime]'
  ids=$(running_machines)
  for id in $ids; do on "$id" "waypoint status"; done
}

forward() {
  aws ssm start-session --target "$1" --document-name AWS-StartPortForwardingSession \
    --parameters "portNumber=$2,localPortNumber=$3"
}

connect() {
  local id
  id=$(machine)
  echo "Grafana:    http://localhost:$grafana_port"
  echo "Prometheus: http://localhost:$prometheus_port"
  forward "$id" 3000 "$grafana_port" &
  forward "$id" 9090 "$prometheus_port" &
  wait
}

shell() {
  local id
  case ${1:-} in
    '') id=$(machine) ;;
    load) id=$(load_machine) ;;
    *) fail "there is no machine '$1'" ;;
  esac
  aws ssm start-session --target "$id" --document-name AWS-StartInteractiveCommand \
    --parameters 'command=["sudo -i"]'
}

settings() {
  local id command="waypoint settings"
  id=$(machine)
  # Without arguments, printf would make an empty one.
  [ $# = 0 ] || command+=$(printf ' %q' "$@")
  on "$id" "$command"
}

load_machine() { require_output LoadMachineId "there is no load generator; run stack.sh load up"; }

load() {
  local id commit
  case ${1:-} in
    up)
      plan_stop "${2:-3h}" "${3:-}"
      commit=$(on "$(machine)" "git -C /opt/waypoint rev-parse HEAD")
      apply LoadGenerator=yes
      id=$(load_machine)
      start_machines "$id"
      install_on "$id"
      on "$id" "waypoint checkout $commit"
      lease "${2:-3h}" "${3:-}"
      ;;
    down) apply LoadGenerator=no ;;
    *) fail "load up or load down" ;;
  esac
}

load_test() {
  local address type
  address=$(require_output MachineAddress "the stack has no machine")
  type=$(aws ec2 describe-instances --instance-ids "$(machine)" --output text \
    --query 'Reservations[0].Instances[0].InstanceType')
  on "$(load_machine)" "waypoint load-test http://$address$(printf ' %q' --setting \
    "Servers=2 sync servers behind Caddy on one $type with Postgres and Redis, in the same zone" "$@")"
}

# Asks SES to send a link to an address that it does not know yet.
ensure_identity() {
  ! exists aws sesv2 get-email-identity --email-identity "$1" || return 0
  aws sesv2 create-email-identity --email-identity "$1" --tags Key=Project,Value=waypoint >/dev/null
  echo "SES has sent a link to $1, which somebody has to open"
}

# Before anything changes, because the machine reads the mail settings only when it is told to.
require_running() {
  local id running
  id=$(machine)
  running=$(running_machines)
  [[ $running == *"$id"* ]] || fail "the machine is stopped; run stack.sh start"
}

mail() {
  local address user
  if [ $# = 0 ]; then
    [ -s .env.mail ] || fail "give the addresses, or write them to deploy/aws/.env.mail, the sender first"
    # shellcheck disable=SC2046 # an address has no spaces
    set -- $(grep --extended-regexp --invert-match '^ *(#|$)' .env.mail)
  fi
  for address in "$@"; do
    [[ $address =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]] || fail "'$address' is no email address"
  done
  require_running
  apply "MailSender=$1"
  for address in "$@"; do ensure_identity "$address"; done
  user=$(require_output MailUser "the stack has no user for SMTP")
  delete_keys "$user"
  # Only ever in a pipe.
  aws iam create-access-key --user-name "$user" --output json |
    python3 -I ses_smtp_url.py "$AWS_REGION" | save_secret waypoint-smtp-url
  save_secret waypoint-email-from <<<"$1"
  echo "Waiting for the new key to work"
  sleep 15
  on "$(machine)" "waypoint mail"
  for address in "$@"; do
    echo "$address: $(aws sesv2 get-email-identity --email-identity "$address" \
      --query VerificationStatus --output text)"
  done
}

smtp() {
  local url sender user
  require_running
  # Nobody sees it, and it gets into no history.
  read -rsp "Mail server, such as smtps://user:password@smtp.gmail.com:465, percent-encoded: " url && echo
  read -rp "Sender: " sender
  [[ $url =~ ^smtps://[^:@/]+:[^:@/]+@[^:@/]+(:[0-9]+)?$ ]] || fail "that is no smtps address with a user and a password"
  [[ $sender == *@* ]] || fail "the sender is no email address"
  save_secret waypoint-smtp-url <<<"$url"
  save_secret waypoint-email-from <<<"$sender"
  on "$(machine)" "waypoint mail"
  user=$(output MailUser)
  [ -z "$user" ] || delete_keys "$user"
}

delete_keys() {
  local key keys
  keys=$(aws iam list-access-keys --user-name "$1" --query 'AccessKeyMetadata[].AccessKeyId' --output text)
  for key in $keys; do
    aws iam delete-access-key --user-name "$1" --access-key-id "$key"
  done
}

names_of_parameters() {
  aws ssm describe-parameters --parameter-filters Key=Name,Option=BeginsWith,Values=waypoint- \
    --query 'Parameters[].Name' --output text
}

# Only those with our tag, because the account may send other email.
# shellcheck disable=SC2016
identities() {
  local each all project
  # It runs in command substitutions, in which an error does not end anything by itself.
  all=$(aws sesv2 list-email-identities --query 'EmailIdentities[].IdentityName' --output text) || return
  for each in $all; do
    project=$(aws sesv2 get-email-identity --email-identity "$each" --output text \
      --query 'Tags[?Key==`Project`]|[0].Value') || return
    [ "$project" != waypoint ] || echo "$each"
  done
}

remove() {
  local each user parameters addresses
  [ "${1:-}" = --yes ] || fail "this deletes the machines and every trip on them; add --yes"
  if is_there; then
    user=$(output MailUser)
    [ -z "$user" ] || delete_keys "$user"
    ensure_builder
    aws cloudformation delete-stack --stack-name "$stack" \
      --role-arn "arn:aws:iam::$(account):role/$builder"
    echo "Deleting the stack, which takes a while because CloudFront is slow"
    aws cloudformation wait stack-delete-complete --stack-name "$stack"
  fi
  parameters=$(names_of_parameters)
  for each in $parameters; do aws ssm delete-parameter --name "$each"; done
  addresses=$(identities)
  for each in $addresses; do aws sesv2 delete-email-identity --email-identity "$each"; done
  if has_builder; then
    aws iam delete-role-policy --role-name "$builder" --policy-name build
    aws iam delete-role --role-name "$builder"
  fi
  delete_cloudfront_role
  left
}

# CloudFront made it for itself. It is for all VPC origins of the account, and ours may be the only one.
delete_cloudfront_role() {
  local origins
  exists aws iam get-role --role-name "$cloudfront_role" || return 0
  origins=$(aws cloudfront list-vpc-origins --query 'VpcOriginList.Quantity' --output text)
  [ "$origins" = 0 ] || return 0
  aws iam delete-service-linked-role --role-name "$cloudfront_role" >/dev/null
  sleep 10
}

# Each line says what it is and its name. By the tag and by the name, because neither finds all.
# shellcheck disable=SC2016 # the backticks belong to the queries of the AWS CLI
find_left() {
  local region networks parameters addresses others each prefix="starts_with"
  # In a command substitution it is off, and then an error would look like nothing.
  set -e
  # Without machines and disks, which keep their tags for an hour after they are deleted. Below are
  # those that exist.
  for region in "$AWS_REGION" us-east-1; do
    aws resourcegroupstaggingapi get-resources --region "$region" --tag-filters Key=Project,Values=waypoint \
      --query 'ResourceTagMappingList[?!(contains(ResourceARN, `:instance/`) || contains(ResourceARN, `:volume/`))].[`tagged`, ResourceARN]' \
      --output text
  done
  aws ec2 describe-instances --filters Name=tag:Project,Values=waypoint \
    Name=instance-state-name,Values=pending,running,stopping,stopped \
    --query 'Reservations[].Instances[].[`machine`, InstanceId, State.Name]' --output text
  aws ec2 describe-volumes --filters Name=tag:Project,Values=waypoint \
    --query 'Volumes[].[`disk`, VolumeId]' --output text
  networks=$(aws ec2 describe-vpcs --filters Name=tag:Project,Values=waypoint --query 'Vpcs[].VpcId' --output text)
  # What CloudFront makes has no tag of ours, and keeps the network from being deleted.
  for each in $networks; do
    echo "network	$each"
    aws ec2 describe-security-groups --filters "Name=vpc-id,Values=$each" \
      --query 'SecurityGroups[?GroupName!=`default`].[`security group`, GroupName]' --output text
    aws ec2 describe-network-interfaces --filters "Name=vpc-id,Values=$each" \
      --query 'NetworkInterfaces[].[`network interface`, NetworkInterfaceId, Description]' --output text
  done
  aws cloudformation describe-stacks \
    --query "Stacks[?$prefix(StackName, 'waypoint-')].['stack', StackName, StackStatus]" --output text
  aws scheduler list-schedules --name-prefix waypoint- --query 'Schedules[].[`schedule`, Name]' --output text
  aws logs describe-log-groups --query "logGroups[?contains(logGroupName, 'waypoint')].['log', logGroupName]" --output text
  aws cloudfront list-distributions \
    --query "DistributionList.Items[?Comment=='waypoint'].['distribution', Id, Status]" --output text
  aws cloudfront list-vpc-origins \
    --query "VpcOriginList.Items[?Name=='waypoint'].['VPC origin', Id, Status]" --output text
  aws iam list-roles --output text \
    --query "Roles[?$prefix(RoleName, 'waypoint-')].['role', RoleName]"
  # Another project may need it too.
  others=$(aws cloudfront list-vpc-origins --output text --query "VpcOriginList.Items[?Name!='waypoint'].Id")
  [[ $others =~ ^vo_ ]] || aws iam list-roles --output text \
    --query "Roles[?RoleName=='$cloudfront_role'].['role of CloudFront', RoleName]"
  aws iam list-users --query "Users[?$prefix(UserName, 'waypoint-')].['user', UserName]" --output text
  aws iam list-instance-profiles --output text \
    --query "InstanceProfiles[?$prefix(InstanceProfileName, 'waypoint-')].['instance profile', InstanceProfileName]"
  parameters=$(names_of_parameters)
  for each in $parameters; do echo "parameter	$each"; done
  addresses=$(identities)
  for each in $addresses; do echo "address in SES	$each"; done
}

left() {
  local found
  # The CLI writes None for a list that is not there.
  found=$(find_left | { grep --invert-match '^None$' || true; } | sort --unique)
  [ -n "$found" ] || { echo "Nothing of Waypoint is left on AWS"; return 0; }
  # Without the number of the account, which is in every ARN.
  sed -E 's/:[0-9]{12}:/:ACCOUNT:/g' <<<"$found"
  return 1
}

command=${1:-}
[ $# = 0 ] || shift
case $command in
  deploy | mail | smtp | status | start | lease | stop | connect | shell | settings | load | remove | left)
    "$command" "$@" ;;
  load-test) load_test "$@" ;;
  *) fail "$(sed -n '2,/^set/s/^# \{0,1\}//p' stack.sh)" ;;
esac

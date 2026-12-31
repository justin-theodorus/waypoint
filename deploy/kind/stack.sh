#!/usr/bin/env bash
# Run the stack on Kubernetes, in a kind cluster of its own on this machine.
#
#   stack.sh up [--monitoring]     create the cluster, or bring it up to date with this checkout
#   stack.sh kubectl <arguments>   run kubectl on this cluster
#   stack.sh down                  delete the cluster with all of its data
#
# WAYPOINT_KIND_CLUSTER names the cluster (waypoint), and WAYPOINT_SERVERS says how many sync
# servers it has (2). WAYPOINT_PORT is the port on 127.0.0.1 (8080, or 0 for a free one). It is
# fixed when the cluster is created.
#
# kind and kubectl are downloaded to .kind in this checkout. Nothing is installed, and your own
# kubeconfig is neither read nor changed.
set -euo pipefail
unset CDPATH

root=$(cd "$(dirname "$0")/../.." && pwd)
manifests=$root/deploy/kind
cluster=${WAYPOINT_KIND_CLUSTER:-waypoint}
tools=$root/.kind/bin
state=$root/.kind/clusters/$cluster
# Compose may have an image called waypoint-server.
image=$cluster-kind-server
wait_seconds=300
# Your own settings of kubectl are not used either.
export KUBERC=off

fail() { echo "stack.sh: $1" >&2; exit 1; }

# has_checksum <file> <sha256>
has_checksum() { [ -e "$1" ] && [ "$(openssl dgst -sha256 -r "$1" | cut -d' ' -f1)" = "$2" ]; }

# fetch <file> <sha256> <url>
fetch() {
  ! has_checksum "$1" "$2" || return 0
  mkdir -p "$(dirname "$1")"
  curl --silent --show-error --fail --location --output "$1.$$" "$3"
  has_checksum "$1.$$" "$2" || { rm "$1.$$"; fail "$3 does not have the expected checksum"; }
  chmod 755 "$1.$$"
  mv "$1.$$" "$1"
}

get_tools() {
  local kind_version=v0.33.0 kubectl_version=v1.37.4 platform kind_sum kubectl_sum
  platform=$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
  case $platform in
    darwin-arm64)
      kind_sum=0c8c7dbe5e23594a198b786c4bc13dacc101fa6196b0cb0b23a1ca44e61f4b4f
      kubectl_sum=8d1fa50cc2f7d4bce004a0fd91c3e4d25cb4f8af4ba72c0ca2f6087c594b4e70 ;;
    darwin-amd64)
      kind_sum=5a99f26f57246dc9319dd294803313197a0f34d33c525b3ea8b655db5916ece0
      kubectl_sum=c05ca5243893c412800aae8f5fbec76408775bc4df5bff20c0d174cc8a51f410 ;;
    linux-arm64)
      kind_sum=20022bee6cfcd5086cb7234d218e3454e6090022f2a8f55d1fa7fcf42c3867a2
      kubectl_sum=266da77a984d697e61062c7e37ddfee81b95804913ea7e564a9188a04784d871 ;;
    linux-amd64)
      kind_sum=aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d
      kubectl_sum=dbb78632a3ce9f64c5dbe98bf4200d3063ef67f806745cdf95caf0e1497f4ca8 ;;
    *) fail "there is no kind for $platform" ;;
  esac
  kind=$tools/kind-$kind_version
  kubectl=$tools/kubectl-$kubectl_version
  fetch "$kind" "$kind_sum" \
    "https://github.com/kubernetes-sigs/kind/releases/download/$kind_version/kind-$platform"
  fetch "$kubectl" "$kubectl_sum" \
    "https://dl.k8s.io/release/$kubectl_version/bin/${platform/-//}/kubectl"
}

kubectl() { "${on_this_cluster[@]}" "$@"; }

# Fails if the cluster is there but belongs to another checkout, or to something else entirely.
is_there() {
  local clusters
  # It says on stderr when there are none.
  clusters=$("$kind" get clusters 2>/dev/null) || fail "kind does not work; is Docker running?"
  grep --quiet --line-regexp --fixed-strings "$cluster" <<<"$clusters" || return 1
  [ -d "$state" ] ||
    fail "this checkout did not create the cluster $cluster; name another one in WAYPOINT_KIND_CLUSTER"
}

ensure_cluster() {
  if is_there; then
    "$kind" export kubeconfig --name "$cluster" --kubeconfig "$state/kubeconfig" --quiet
    return
  fi
  (umask 077 && mkdir -p "$state")
  # The port goes last, into the mapping that the file ends with.
  { cat "$manifests/cluster.yaml" && echo "        hostPort: ${WAYPOINT_PORT:-8080}"; } |
    "$kind" create cluster --name "$cluster" --kubeconfig "$state/kubeconfig" --wait "${wait_seconds}s" --config -
}

ensure_password() {
  [ -z "$(kubectl get secret postgres --ignore-not-found --output name)" ] || return 0
  # Through a pipe, because every user of this machine can read the arguments of a command.
  openssl rand -hex 32 | tr -d '\n' |
    kubectl create secret generic postgres --from-file password=/dev/stdin
}

# Loads it under a tag of its content, so that the servers are replaced only when it has changed.
# Sets `tag`.
load_image() {
  local id
  # Without provenance, which holds the time and would make every build another image.
  docker build --provenance=false --file "$root/deploy/server.Dockerfile" --tag "$image:latest" "$root"
  id=$(docker image inspect --format '{{.Id}}' "$image:latest")
  tag=${id#sha256:}
  tag=${tag:0:12}
  docker tag "$image:latest" "$image:$tag"
  "$kind" load docker-image --name "$cluster" "$image:$tag"
}

# apply <stage>: apply that part of the stack and wait until it is ready.
apply() {
  local workload workloads
  kubectl apply --selector "stage=$1" --filename "$state/stack.yaml"
  workloads=$(kubectl get statefulsets,deployments --selector "stage=$1" --output name)
  for workload in $workloads; do
    kubectl rollout status "$workload" --timeout "${wait_seconds}s"
  done
}

migrate() {
  local ended deadline=$((SECONDS + wait_seconds))
  kubectl delete job migrate --ignore-not-found
  apply migrate
  # Not with `kubectl wait`, which would go on waiting when the job has failed.
  until ended=$(kubectl get job migrate --output 'jsonpath={.status.conditions[*].type}') &&
    [[ $ended =~ Complete|Failed ]]; do
    [ "$SECONDS" -lt "$deadline" ] || fail "the migrations did not end in time"
    sleep 1
  done
  [[ $ended != *Failed* ]] || {
    kubectl logs --selector job-name=migrate --tail 20 >&2
    fail "the migrations failed"
  }
}

# The port leads to the proxy only a moment after the proxy is ready.
wait_for_address() {
  local deadline=$((SECONDS + wait_seconds))
  until curl --silent --fail --noproxy '*' --max-time 5 --output /dev/null "$1/healthz"; do
    [ "$SECONDS" -lt "$deadline" ] || fail "nothing answers at $1"
    sleep 0.5
  done
  echo "The stack is up at $1"
}

up() {
  local with_monitoring= tag
  case $* in
    '') ;;
    --monitoring) with_monitoring=1 ;;
    *) fail "up does not know $*" ;;
  esac
  ensure_cluster
  load_image
  [ -n "$(kubectl get namespace waypoint --ignore-not-found --output name)" ] ||
    kubectl create namespace waypoint
  ensure_password

  {
    echo "resources: [../../../deploy/kind/base]"
    [ -z "$with_monitoring" ] || echo "components: [../../../deploy/kind/monitoring]"
    echo "images: [{ name: waypoint-server, newName: $image, newTag: \"$tag\" }]"
    echo "replicas: [{ name: server, count: ${WAYPOINT_SERVERS:-2} }]"
  } >"$state/kustomization.yaml"
  # Some of the files that it puts into ConfigMaps belong to Compose too.
  kubectl kustomize --load-restrictor LoadRestrictionsNone "$state" >"$state/stack.yaml"

  apply databases
  migrate
  [ -z "$with_monitoring" ] || apply monitoring
  apply servers
  wait_for_address "http://$(docker port "$cluster-control-plane" 30080/tcp | head -1)"
}

down() {
  local images
  is_there || echo "There is no cluster $cluster"
  "$kind" delete cluster --name "$cluster" --kubeconfig "$state/kubeconfig"
  images=$(docker image ls --filter "reference=$image" --format '{{.Repository}}:{{.Tag}}')
  # Without quotes, because it takes each as an argument.
  [ -z "$images" ] || docker image rm $images >/dev/null
  rm -rf "$state"
}

[[ $cluster =~ ^[a-z0-9][a-z0-9.-]*$ ]] || fail "$cluster is no name for a cluster"
command=${1:-}
[ $# = 0 ] || shift
case $command in
  up | kubectl | down) get_tools ;;
  *) fail "$(sed -n '2,/^set/s/^# \{0,1\}//p' "$0")" ;;
esac
# The only way in which this script reaches a cluster.
on_this_cluster=("$kubectl" --kubeconfig "$state/kubeconfig" --cache-dir "$state/cache" --namespace waypoint)
case $command in
  # In place of this script, so that a signal reaches it.
  kubectl) exec "${on_this_cluster[@]}" "$@" ;;
  *) "$command" "$@" ;;
esac

#!/usr/bin/env bash
# A ship that passes the guard writes a marker. No deploy command or network.
set -euo pipefail
cd "$(dirname "$0")/.."
source .tangled/ci/lib.sh
TANGLED_REPO_REPO_DID=did:plc:57rt2keveaeka644peo7xulb
TANGLED_PIPELINE_KIND=push TANGLED_REF=refs/heads/main TANGLED_PIPELINE_ID=b TANGLED_SHA=abc
TANGLED_INPUT_AFTER=
sleep() { exit 75; }
_pipelines() { printf '%s\n' "$fixture"; return "$http"; }

run() {
  jq -cn --arg repo "$TANGLED_REPO_REPO_DID" --arg id "$1" --arg status "$2" --arg kind "${3:-org.tangled.event.push}" \
    '{id:$id,repo:$repo,commit:"abc",trigger:{"$type":$kind,ref:"refs/heads/main"},workflows:[{name:"web.yml",status:$status}]}'
}
expect() {
  local expected=$1 fixture=$2 http=${3:-0} result status=0
  # Bash disables errexit inside a conditional. Explicitly propagate a failed guard.
  result="$( { ship web.yml || exit $?; echo passed; } 2>/dev/null)" || status=$?
  case "$expected:$status:$result" in
    pass:0:passed|wait:75:|stop:1:|skip:0:"a newer commit on main ships this") ;;
    *) echo "expected $expected, got $status ($result)" >&2; exit 1 ;;
  esac
}
current=$(run b running)
good="{\"pipelines\":[$current]}"
expect pass "$good"
expect stop "$good" 22
expect stop ''
expect stop 'not json'
expect stop '{"pipelines":[]}'
expect stop "$(jq '.pipelines[0].repo="copy"' <<<"$good")"
expect stop "$(jq '.pipelines[0].commit="stale"' <<<"$good")"
expect stop "$(jq '.pipelines[0].workflows=null' <<<"$good")"
expect wait "{\"pipelines\":[$current,$(run a pending)]}"
expect pass "{\"pipelines\":[$current,$(run a running org.tangled.event.pullRequest)]}"
TANGLED_INPUT_AFTER=a TANGLED_PIPELINE_KIND=manual
current=$(run b running org.tangled.ci.trigger.manual)
expect stop "{\"pipelines\":[$current]}"
expect pass "{\"pipelines\":[$current,$(run a success)]}"
expect skip "{\"pipelines\":[$current,$(run a success),$(run c success)]}"

# A continuation polls its original run on the selected spindle, even if
# that run is no longer visible in the queue's first page.
SPINDLE=https://spindle.invalid
curl() {
  [[ " $* " == *" -G $SPINDLE/xrpc/org.tangled.ci.getPipeline --data-urlencode repo=$TANGLED_REPO_REPO_DID --data-urlencode pipeline=$expected_id " ]] || return 64
  printf '%s\n' "$reply"
  return "$http"
}
sibling() {
  local expected=$1 reply=$2 http=${3:-0} result status=0
  result="$(sibling_status web.yml 2>/dev/null)" || status=$?
  if [[ $expected == reject ]]; then
    [[ $status != 0 ]] || { echo 'unexpected sibling accepted' >&2; exit 1; }
  else
    [[ $status == 0 && $result == "$expected" ]] || { echo "expected $expected, got $status ($result)" >&2; exit 1; }
  fi
}
expected_id=a
parent=$(run a success)
sibling success "$parent"
sibling reject "$parent" 22
sibling reject "$parent $parent"
sibling reject 'not json'
sibling reject "$current"
sibling reject "$(run a success org.tangled.event.pullRequest)"
for change in '.repo="copy"' '.commit="old"' '.trigger.ref="refs/heads/topic"' '.workflows=[]' '.workflows+=.workflows'; do
  sibling reject "$(jq "$change" <<<"$parent")"
done
TANGLED_INPUT_AFTER=
expected_id=b
sibling running "$current"
sibling pending "$(run b pending)"
sibling failed "$(run b failed)"

expect stop "{\"pipelines\":[$current,$current]}"
# Exercise the polling loop using the start time supplied by a container runner.
poll() {
  local expected=$1 reply=$2 http=0 status=0 PLYR_BOX_STARTED=$3
  (beside web.yml) 2>/dev/null || status=$?
  [[ $status == "$expected" ]] || { echo "expected poll $expected, got $status" >&2; exit 1; }
}
poll 0 "$(run b success)" 1
poll 75 "$(run b pending)" 1
poll 75 "$(run b running)" 1
poll 1 "$(run b failed)" 1
poll 1 "$(run b success)" invalid
TANGLED_INPUT_AFTER=a expected_id=a
poll 0 "$parent" 1
poll 1 "$current" 1

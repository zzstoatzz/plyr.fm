# Shared by the workflows in .tangled/workflows. `source .tangled/ci/lib.sh`.
#
# Spindle has no concurrency groups, no `needs` between workflows and no
# cancel-in-progress, so the parts plyr.fm relied on live here. They read the
# spindle's public pipeline list; no token involved.
set -euo pipefail

SPINDLE="${SPINDLE:-https://plyr-spindle.zzstoatzz.io}"

_pipelines() {
  curl -fsS --compressed --max-time 15 --retry 6 --retry-delay 5 --retry-max-time 60 --retry-all-errors -G "$SPINDLE/xrpc/org.tangled.ci.queryPipelines" \
    --data-urlencode "repo=$TANGLED_REPO_REPO_DID" --data-urlencode "limit=100" "$@"
}

# main of tangled.org/plyr.fm/plyr.fm, and not a copy of it. A manual run without
# --ref has no TANGLED_REF, so it doesn't count.
on_main() {
  [[ "$TANGLED_REPO_REPO_DID" == did:plc:57rt2keveaeka644peo7xulb && "$TANGLED_PIPELINE_KIND" != pull_request && "${TANGLED_REF:-}" == refs/heads/main ]]
}

# The run this one carries on for (see run-next in web.yml), or itself. Its id is its place in line.
run_id() { echo "${TANGLED_INPUT_AFTER:-$TANGLED_PIPELINE_ID}"; }

# A missing run can mean the wrong spindle, an incomplete response or an
# expired history window. None proves that it is safe to deploy.
queue_history() {
  _pipelines | jq -ces --arg id "$TANGLED_PIPELINE_ID" --arg sha "$TANGLED_SHA" \
    --arg repo "$TANGLED_REPO_REPO_DID" --arg original "$(run_id)" '
    def valid:
      .repo == $repo and (.id | type == "string" and length > 0)
      and (.trigger["$type"] | IN("org.tangled.event.push","org.tangled.event.pullRequest",
          "org.tangled.ci.trigger.manual","org.tangled.ci.trigger.schedule"))
      and (.workflows | type == "array" and length > 0)
      and all(.workflows[]; (.name | type == "string" and length > 0) and
        (.status | IN("pending","running","blocked","success","failed","timeout","cancelled")));
    def main_run($key):
      any(.pipelines[]; .id == $key and .commit == $sha and .trigger.ref == "refs/heads/main"
          and .trigger["$type"] != "org.tangled.event.pullRequest");
    if length == 1 and (.[0] | (.pipelines | type == "array") and all(.pipelines[]; valid)
        and (.pipelines | length == (unique_by(.id) | length))
        and main_run($id) and main_run($original))
    then .[0] else error("cannot verify deployment queue on this spindle") end'
}

# ahead <workflow>...: pipelines older than this one that are still running any
# of these workflows (ids sort by time).
ahead() { queue_history | older_runs "$@"; }

older_runs() {
  local names
  names="$(printf '%s\n' "$@" | jq -R . | jq -cs .)"
  jq -r --arg me "$(run_id)" --argjson names "$names" '
    .pipelines[] | select(.id < $me and .trigger["$type"] != "org.tangled.event.pullRequest")
    | .id as $id | .workflows[] | select(.name as $n | $names | index($n))
    | select(.status == "pending" or .status == "running" or .status == "blocked") | "\($id) \(.name)"'
}

# my_turn <workflow>...: wait until none are (a concurrency group). Only ever wait
# on older pipelines: the runner starts them first. Two workflows of one pipeline
# waiting on a third could hold every machine it needs. The runner stops a workflow after about
# 15 minutes, waiting included, so give up early rather than be stopped halfway through a deploy.
my_turn() { wait_for_turn "$@" > /dev/null; }

# Return the last successful snapshot so a continuation can check for
# newer pushes without a second request.
wait_for_turn() {
  local busy history
  while true; do
    history="$(queue_history)" || return 1
    busy="$(older_runs "$@" <<< "$history")" || return 1
    [[ -n "$busy" ]] || { echo "$history"; return 0; }
    (( SECONDS < 300 )) || { echo "gave up waiting for: $busy; start this again" >&2; exit 1; }
    echo "waiting for: $busy" >&2
    sleep 15
  done
}

# A sibling can fall out of the latest page while a continuation waits.
# Ask for its run directly, and reject ambiguous or unrelated responses.
sibling_status() {
  local id
  id="$(run_id)"
  curl -fsS --compressed --retry 3 --retry-max-time 45 --max-time 15 -G "$SPINDLE/xrpc/org.tangled.ci.getPipeline" \
    --data-urlencode "repo=$TANGLED_REPO_REPO_DID" --data-urlencode "pipeline=$id" |
    jq -ers --arg repo "$TANGLED_REPO_REPO_DID" --arg id "$id" --arg sha "$TANGLED_SHA" --arg name "$1" '
      select(length == 1) | .[0]
      | select(.repo == $repo and .id == $id and .commit == $sha and .trigger.ref == "refs/heads/main"
          and (.trigger["$type"] | IN("org.tangled.event.push","org.tangled.ci.trigger.manual")))
      | .workflows | arrays | map(select(.name == $name))
      | select(length == 1) | .[0].status
      | select(IN("pending","running","blocked","success","failed","timeout","cancelled"))'
}

# beside <workflow>: wait for that workflow of this run (or of the one it carries on for, which must
# be this commit on main), and fail unless it passes. 75 = not done, and waiting longer is no use: it
# has no machine yet, and this one may be holding the machine it needs, or this one's 15 minutes are
# nearly up. `box up` notes when they began; the machine itself can be older, they are restored from
# a saved one.
beside() {
  local status started
  started="${PLYR_BOX_STARTED:-}"
  if [[ -z "$started" ]]; then started="$(< /var/tmp/box/started)" || return 1; fi
  [[ "$started" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
  while true; do
    status="$(sibling_status "$1")" || { echo "cannot verify $1 of $(run_id)" >&2; return 1; }
    case "$status" in
      success) return 0 ;;
      pending) [[ -n "${TANGLED_INPUT_AFTER:-}" ]] || return 75 ;;
      running) ;;
      *) echo "$1 of $(run_id) is $status" >&2; return 1 ;;
    esac
    (( $(date +%s) - started < 660 )) || return 75
    echo "waiting for $1"
    sleep 15
  done
}

# superseded <workflow>: true when a newer push to main is already running this workflow.
# That run has everything this one does. One that only waits for a machine doesn't count:
# newer pushes kept joining the queue, so each deploy left it to the next and none shipped.
# A run that carries on for an older one also leaves it to a newer push that passed: that one
# shipped, or has a run of its own coming, and this one would put older code back.
superseded() {
  on_main && [[ "$TANGLED_PIPELINE_KIND" == push || -n "${TANGLED_INPUT_AFTER:-}" ]] || return 1
  _pipelines | newer_push "$1"
}

newer_push() {
  jq -e --arg me "$(run_id)" --arg name "$1" --arg after "${TANGLED_INPUT_AFTER:-}" '
    any(.pipelines[]; .id > $me and .trigger["$type"] == "org.tangled.event.push" and .trigger.ref == "refs/heads/main"
      and any(.workflows[]; .name == $name and (.status == "running" or ($after != "" and .status == "success"))))' > /dev/null
}

# caught_up <workflow>: true when a scheduled run waited so long for a machine that
# another run of this workflow started, and passed, after it was queued. A run that
# left through here passed without doing the work, so it can't excuse another one:
# `did` keeps only the runs that had no such run to leave to.
caught_up() {
  [[ ! "$TANGLED_PIPELINE_KIND" =~ ^(push|pull_request|manual)$ ]] || return 1
  _pipelines | jq -e --arg me "$TANGLED_PIPELINE_ID" --arg name "$1" '
    def after($did): .createdAt as $queued | any($did[]; .startedAt > $queued);
    [.pipelines[] | {id, createdAt, kind: .trigger["$type"]} + (.workflows[] | select(.name == $name) | {status, startedAt})]
    | (map(select(.id != $me and .status == "success")) | sort_by(.startedAt)
        | reduce .[] as $run ([]; . as $did
          | if $run.kind == "org.tangled.ci.trigger.schedule" and ($run | after($did)) then . else . + [$run] end)) as $did
    | any(.[] | select(.id == $me); after($did))' > /dev/null
}

# checked_on_branch <workflow> <path>...: true when this workflow already passed on a branch
# or a pull request, on the exact contents these paths have now. The workflow file and
# .tangled/ci always count as paths. Runs on main don't: they may have skipped for this reason.
checked_on_branch() {
  local history
  history="$(_pipelines)" || return 1
  _checked_in "$history" "$@"
}

_checked_in() {
  local history="$1" name="$2" want sha tree
  shift 2
  set -- "$@" .tangled/ci ".tangled/workflows/$name"
  want="$(git ls-tree HEAD -- "$@")" || return 1
  for sha in $(jq -r --arg name "$name" '
    [.pipelines[] | select(any(.workflows[]; .name == $name and .status == "success"))
      | select(.trigger["$type"] == "org.tangled.event.pullRequest"
        or (.trigger["$type"] == "org.tangled.ci.trigger.manual" and .trigger.ref != "refs/heads/main"))
      | .commit] | reduce .[] as $c ([]; if index($c) then . else . + [$c] end) | .[:10][]' <<< "$history"); do
    git cat-file -e "$sha^{commit}" 2> /dev/null || git fetch -q --no-tags --depth=1 --filter=blob:none origin "$sha" 2> /dev/null || continue
    tree="$(git ls-tree "$sha" -- "$@")" || continue
    [[ "$tree" == "$want" ]] && return 0
  done
  return 1
}

# site_checked: true when both halves of the site's checks passed on a branch, on these contents.
site_checked() {
  local half history
  history="$(_pipelines)" || return 1
  for half in web.yml web-checks.yml; do
    _checked_in "$history" "$half" apps/web packages/core package.json bun.lock packages/vendor scripts \
      lexicons/permission-sets services/api/src/internal/{account/terms,coordinator/preferences}.zig || return 1
  done
}

install_web() {
  # The root and core workspace are needed by the shared checks. Expo is not.
  bun install --frozen-lockfile --filter '!plyr-next'
}

# ship <workflow>: the start of every deploy. Only main ships, one deploy at a time, oldest
# first. A run that got this far always ships: a newer one waits for it in my_turn.
ship() {
  on_main || { echo "not main; nothing to deploy"; exit 0; }
  local history
  history="$(wait_for_turn "$1")" || return $?
  if [[ -n "${TANGLED_INPUT_AFTER:-}" ]]; then
    if newer_push "$1" <<< "$history"; then
      echo "a newer commit on main ships this"; exit 0
    else
      [[ $? == 1 ]] || return 1
    fi
  fi
}

# sign_in: lets git push to plyr.fm's repo, and the cli open pull requests, as plyr.fm.
sign_in() {
  local pds
  # the cli sends the password to the host this lookup names
  pds="$(curl -fsS "https://api.tangled.org/xrpc/blue.microcosm.identity.resolveMiniDoc?identifier=plyr.fm" | jq -r .pds)"
  [[ "${pds%/}" == https://pds.plyr.fm ]] || { echo "plyr.fm resolves to $pds" >&2; return 1; }
  curl -fsSL https://cli.tangled.org/install.sh | sh > /dev/null
  export PATH="$HOME/.local/bin:$PATH"
  TANGLED_PASSWORD="${PLYR_FM_APP_PASSWORD:?}" tangled auth login plyr.fm
  git remote set-url origin https://tangled.org/plyr.fm/plyr.fm
  tangled auth setup-git -R plyr.fm/plyr.fm
}

# open_pull <title>: commit what is staged on this branch, push it and open a pull
# request as plyr.fm, with the body from stdin.
open_pull() {
  local branch
  branch="$(git branch --show-current)"
  [[ -n "$branch" && "$branch" != main ]] || { echo "open_pull: not on a branch" >&2; return 1; }
  sign_in
  git -c user.name=plyr.fm -c user.email=noreply@plyr.fm commit -qm "$1"
  git push -q origin "$branch"
  tangled pull create -R plyr.fm/plyr.fm --from "$branch" -t "$1" -b -
}

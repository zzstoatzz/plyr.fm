# Shared by the workflows in .tangled/workflows. `source .tangled/ci/lib.sh`.
#
# Spindle has no concurrency groups, no `needs` between workflows and no
# cancel-in-progress, so the parts plyr.fm relied on live here. They read the
# spindle's public pipeline list; no token involved.
set -euo pipefail

SPINDLE="${SPINDLE:-https://spindle.tangled.network}"

_pipelines() {
  curl -fsS --retry 6 --retry-delay 5 --retry-all-errors -G "$SPINDLE/xrpc/org.tangled.ci.queryPipelines" \
    --data-urlencode "repo=$TANGLED_REPO_REPO_DID" --data-urlencode "limit=100" "$@"
}

# main of tangled.org/plyr.fm/plyr.fm, and not a copy of it. A manual run without
# --ref has no TANGLED_REF, so it doesn't count.
on_main() {
  [[ "$TANGLED_REPO_REPO_DID" == did:plc:57rt2keveaeka644peo7xulb && "$TANGLED_PIPELINE_KIND" != pull_request && "${TANGLED_REF:-}" == refs/heads/main ]]
}

# ahead <workflow>...: pipelines older than this one that are still running any
# of these workflows (ids sort by time).
ahead() {
  local names
  names="$(printf '%s\n' "$@" | jq -R . | jq -cs .)"
  _pipelines | jq -r --arg me "$TANGLED_PIPELINE_ID" --argjson names "$names" '
    .pipelines[] | select(.id < $me and .trigger["$type"] != "org.tangled.event.pullRequest")
    | .id as $id | .workflows[] | select(.name as $n | $names | index($n))
    | select(.status == "pending" or .status == "running") | "\($id) \(.name)"'
}

# my_turn <workflow>...: wait until none are (a concurrency group). Only ever wait
# on older pipelines: the runner starts them first. Two workflows of one pipeline
# waiting on a third could hold every machine it needs. The runner stops a workflow after about
# 15 minutes, waiting included, so give up early rather than be stopped halfway through a deploy.
my_turn() {
  local busy
  while busy="$(ahead "$@")" && [[ -n "$busy" ]]; do
    (( SECONDS < 300 )) || { echo "gave up waiting for: $busy; start this again" >&2; exit 1; }
    echo "waiting for: $busy"
    sleep 15
  done
}

# beside <workflow>: wait for that workflow of this same pipeline, and fail unless it passes. The
# machine is up for 15 minutes at most, and what comes after this needs the last few.
beside() {
  local status up
  while true; do
    status="$(_pipelines | jq -r --arg me "$TANGLED_PIPELINE_ID" --arg name "$1" '
      first(.pipelines[] | select(.id == $me) | .workflows[] | select(.name == $name) | .status) // "missing"')"
    case "$status" in
      success) return 0 ;;
      pending | running) ;;
      *) echo "$1 of this pipeline is $status" >&2; return 1 ;;
    esac
    read -r up _ < /proc/uptime
    (( ${up%.*} < 660 )) || { echo "gave up waiting for $1; start this again" >&2; return 1; }
    echo "waiting for $1"
    sleep 15
  done
}

# superseded <workflow>: true when a newer push to main is already running this workflow.
# That run has everything this one does. One that only waits for a machine doesn't count:
# newer pushes kept joining the queue, so each deploy left it to the next and none shipped.
superseded() {
  on_main && [[ "$TANGLED_PIPELINE_KIND" == push ]] || return 1
  _pipelines | jq -e --arg me "$TANGLED_PIPELINE_ID" --arg name "$1" '
    any(.pipelines[]; .id > $me and .trigger["$type"] == "org.tangled.event.push" and .trigger.ref == "refs/heads/main"
      and any(.workflows[]; .name == $name and .status == "running"))' > /dev/null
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
  local name="$1" want sha
  shift
  set -- "$@" .tangled/ci ".tangled/workflows/$name"
  want="$(git ls-tree HEAD -- "$@")"
  for sha in $(_pipelines | jq -r --arg name "$name" '
    [.pipelines[] | select(any(.workflows[]; .name == $name and .status == "success"))
      | select(.trigger["$type"] == "org.tangled.event.pullRequest"
        or (.trigger["$type"] == "org.tangled.ci.trigger.manual" and .trigger.ref != "refs/heads/main"))
      | .commit] | reduce .[] as $c ([]; if index($c) then . else . + [$c] end) | .[:10][]'); do
    git cat-file -e "$sha^{commit}" 2> /dev/null || git fetch -q --depth=1 origin "$sha" 2> /dev/null || continue
    [[ "$(git ls-tree "$sha" -- "$@")" == "$want" ]] && return 0
  done
  return 1
}

# site_checked: true when both halves of the site's checks passed on a branch, on these contents.
site_checked() {
  local half
  for half in web.yml web-checks.yml; do
    checked_on_branch "$half" apps/web packages/core package.json bun.lock packages/vendor scripts || return 1
  done
}

# ship <workflow>: the start of every deploy. Only main ships, one deploy at a time, oldest
# first. A run that got this far always ships: a newer one waits for it in my_turn.
ship() {
  on_main || { echo "not main; nothing to deploy"; exit 0; }
  my_turn "$1"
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

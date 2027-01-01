#!/usr/bin/env bash
# Exercise the real branch reuse checks with a local Git server and a pipeline fixture.
set -euo pipefail
cd "$(dirname "$0")/.."
source .tangled/ci/lib.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q -b main upstream
cd upstream
git config uploadpack.allowFilter true
mkdir -p apps/web .tangled/{ci,workflows}
echo web > apps/web/page
touch .tangled/workflows/{web,web-checks}.yml
commit() {
  git add .
  git -c user.name=test -c user.email=test@example.org commit -qm "$1"
  git rev-parse HEAD
}
echo unrelated > other
branch=$(commit branch)
blob=$(git rev-parse HEAD:other)
echo new > other
commit main >/dev/null
cd ..
git clone -q --depth=1 "file://$tmp/upstream" checkout
cd checkout
_pipelines() {
  echo query >> "$tmp/queries"
  jq -n --arg sha "$branch" --arg status "$second" '
    {pipelines:[{commit:$sha,trigger:{"$type":"org.tangled.event.pullRequest"},
      workflows:[{name:"web.yml",status:"success"},{name:"web-checks.yml",status:$status}]}]}'
}
second=success
site_checked || { echo "matching web inputs not reused" >&2; exit 1; }
[[ $(wc -l < "$tmp/queries") -eq 1 ]] || { echo "duplicate history query" >&2; exit 1; }
if ! git rev-list --objects --missing=print "$branch" | grep -Fx "?$blob" >/dev/null; then
  echo "unexpected file download for a tree comparison" >&2
  exit 1
fi
second=failed
if site_checked; then echo "failed sibling counted as passing" >&2; exit 1; fi
checked_on_branch web.yml apps/web || { echo "single workflow check failed" >&2; exit 1; }
second=success
# The core contracts read these files outside the web and core workspaces.
for file in lexicons/permission-sets/demo.json services/api/src/internal/{account/terms,coordinator/preferences}.zig; do
  mkdir -p "$(dirname "$file")"
  echo changed > "$file"
  commit contract >/dev/null
  if site_checked; then echo "stale result reused for $file" >&2; exit 1; fi
  git rm -q "$file"
  commit restored >/dev/null
  site_checked || exit 1
done
echo changed > apps/web/page
commit change >/dev/null
if site_checked; then echo "different web contents reused" >&2; exit 1; fi
_pipelines() { return 1; }
if checked_on_branch web.yml other; then echo "missing history reused" >&2; exit 1; fi

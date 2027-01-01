# plyr.fm dev workflows
mod backend 'services/api'

# show available commands
default:
    @just --list

# verify CI reuse and deployment ordering offline
check-ci:
    bash scripts/test-ci-fetches.sh
    bash scripts/test-ci-queue.sh

# check client boundaries, parity and conventions with CI's runtime
check-web-static:
    bash scripts/check-web-static.sh

# install the TypeScript packages the site and the iOS app share
install:
    bun install --frozen-lockfile

# run the site at http://127.0.0.1:5174
dev: install
    cd apps/web && bun run --bun dev

# build the iOS app and open it in the simulator
ios: install
    cd apps/ios && bun run ios

# check and test the site and the code it shares with the iOS app
check: check-shared
    cd apps/web && bun run --bun check && bun test ./tests

# check and test the iOS app
check-app: check-shared
    cd apps/ios && bun run check && bun run lint && bun run test

# check and test the api
check-api: backend::check

[private]
check-shared: install
    bash scripts/check-web-static.sh --bun
    cd packages/core && bun run --bun check && bun test --timeout 30000 ./tests

# older branches have no hook config, and worktrees share the hook
# verify the skill symlinks checked into git, and run the Zig hooks before each commit (needs prek)
setup:
    test -f AGENTS.md && test ! -L AGENTS.md
    test -d .agents/skills
    for skill in .agents/skills/*; do test -L ".claude/skills/$(basename "$skill")" && test -f ".claude/skills/$(basename "$skill")/SKILL.md" || exit 1; done
    prek install --allow-missing-config

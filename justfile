# plyr.fm dev workflows
mod frontend
mod backend
mod transcoder 'services/transcoder'
mod moderation 'services/moderation'
mod docs 'docs/site'
mod zig 'next/backend'


# show available commands
default:
    @just --list

# install the TypeScript packages the site and the iOS app share
install:
    cd next && bun install --frozen-lockfile

# run the site at http://127.0.0.1:5174
dev: install
    cd next/web && bun run --bun dev

# build the iOS app and open it in the simulator
ios: install
    cd next/app && bun run ios

# check and test the site and the code it shares with the iOS app
check: check-shared
    cd next/web && bun run --bun check && bun test ./tests

# check and test the iOS app
check-app: check-shared
    cd next/app && bun run check && bun run lint && bun run test

# check and test the api
check-api: zig::check

[private]
check-shared: install
    cd next && for name in boundaries type-scale play-controls like-state track-identity pagination error-copy parity motion; do bun run --bun "check:$name" || exit 1; done
    cd next/core && bun run --bun check && bun test ./tests

# verify shared agent entrypoints (skill symlinks are checked into git)
setup:
    test -f AGENTS.md && test ! -L AGENTS.md
    test -d .agents/skills
    for skill in .agents/skills/*; do test -L ".claude/skills/$(basename "$skill")" && test -f ".claude/skills/$(basename "$skill")/SKILL.md" || exit 1; done


# start dev services (redis)
dev-services:
    docker compose up -d
    @echo "redis running at localhost:6379"

# stop dev services
dev-services-down:
    docker compose down

# raise loq line limit for files that exceed it
loq-relax *FILES:
    uvx loq relax {{ FILES }}

# expose backend via ngrok tunnel
tunnel:
    ngrok http 8001 --domain tunnel.zzstoatzz.io

# mint a browserless dev token from an app-password (see scripts/mint_dev_token.py)
mint-dev-token *ARGS:
    uv run --project backend scripts/mint_dev_token.py {{ ARGS }}

# offline schema guard; the fixed dummy key is only for importing route definitions
check-client-contract:
    OAUTH_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= uv run --directory backend python ../scripts/check_client_contract.py

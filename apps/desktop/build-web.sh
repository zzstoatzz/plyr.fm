#!/bin/bash
set -eu
cd "$(dirname "$0")/../web"
node_modules/.bin/tsc -p ../desktop/tsconfig.json
bun run vite build --config ../desktop/vite.config.mts
grep -rl --include='*.js' 'sign-in was cancelled or could not start' build/_app >/dev/null

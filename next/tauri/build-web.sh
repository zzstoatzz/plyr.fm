#!/bin/bash
set -eu
cd "$(dirname "$0")/../web"
node_modules/.bin/tsc -p ../tauri/tsconfig.json
bun run vite build --config ../tauri/vite.config.mts
grep -rl --include='*.js' 'sign-in was cancelled or could not start' build/_app >/dev/null

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for check in boundaries type-scale play-controls like-state track-identity pagination error-copy parity motion; do
  bun run "$@" "check:$check"
done

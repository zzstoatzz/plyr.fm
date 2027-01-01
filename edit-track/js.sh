#!/bin/bash
# js.sh <commit> <built.app> <new.app>: that commit's JavaScript in the built app, with play counts and problem reports off
set -euo pipefail
cd "$RUNNER_TEMP/plyr"; git checkout -qf "$1"; bun install --frozen-lockfile >/dev/null; if [ "${FIX:-}" ]; then git apply "$GITHUB_WORKSPACE/edit-track/patch/fix.patch"; fi
cp "$GITHUB_WORKSPACE/edit-track/patch/pretend.ts" apps/ios/src/pretend.ts
node - <<'N'
const fs = require('fs');
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
edit('packages/core/src/api.ts', [
  ['recordPlay: async (play: PlayId): Promise<PlayReceipt> => {', "recordPlay: async (play: PlayId): Promise<PlayReceipt> => {\n\t\t\tif (origin) throw new Error('off in tests');"],
  ['const sendProblem = (uri: string | null, problem: PlaybackProblemReport) =>', 'const sendProblem = async (_uri: string | null, _problem: PlaybackProblemReport): Promise<unknown> => ({});\n\tconst _unsent = (uri: string | null, problem: PlaybackProblemReport) =>'],
]);
edit('apps/ios/src/api-client.ts', [['export async function reportCrash(crash: Crash) {', 'export async function reportCrash(crash: Crash) {\n  if (crash) return;']]);
edit('apps/ios/index.js', [["import './src/uncaught-errors';", "import './src/pretend';\nimport './src/uncaught-errors';"]]);
edit('apps/ios/src/auth.ts', [['if (!did) return clearAuth();', "if (!did) { const pretend = require('./pretend'), config = require('./auth-config'); return setAuth(pretend.DID, pretend.agent, [...config.SCOPE_PARTS, ...config.GRANULAR_SCOPE_PARTS].join(' ')); }"]]);
if (process.env.THEME) edit('apps/ios/src/saved-preferences.ts', [["theme: 'system', accent", `theme: '${process.env.THEME}', accent`]]);
N
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; codesign -f --preserve-metadata=entitlements,identifier -s - "$3"

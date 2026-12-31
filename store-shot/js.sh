#!/bin/bash
# js.sh <commit> <built.app> <new.app>: that commit's JavaScript in the built app, with play counts and problem reports off
set -eo pipefail
cd "$RUNNER_TEMP/plyr"; git checkout -qf "$1"; git clean -fdq apps/ios/src
if [ "${STAGED:-}" ]; then git apply "$GITHUB_WORKSPACE/store-shot/stage.patch"; fi
node - <<'N'
const fs = require('fs');
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
edit('packages/core/src/api.ts', [
  ['recordPlay: async (play: PlayId): Promise<PlayReceipt> => {', "recordPlay: async (play: PlayId): Promise<PlayReceipt> => {\n\t\t\tif (origin) throw new Error('off in tests');"],
  ['const sendProblem = (uri: string | null, problem: PlaybackProblemReport) =>', 'const sendProblem = async (_uri: string | null, _problem: PlaybackProblemReport): Promise<unknown> => ({});\n\tconst _unsent = (uri: string | null, problem: PlaybackProblemReport) =>'],
]);
edit('apps/ios/src/api-client.ts', [['export async function reportCrash(crash: Crash) {', 'export async function reportCrash(crash: Crash) {\n  if (crash) return;']]);
edit('apps/ios/src/selling/storefront.ts', [['if (!found || found === country) return;', 'if (found || !found) return;']]);
edit('packages/core/src/atlas/load.ts', [["if (!isAtlas(data)) throw new PlainError('could not read the atlas.');", `if (!isAtlas(data)) throw new PlainError('could not read the atlas.');
		const left = new Set([344164641, 1935086220, 3111846472, 3576007100]), key = (id: string) => { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
		data.points = data.points.filter(point => !left.has(key(point.id)));`]]);
N
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; codesign -f --preserve-metadata=entitlements,identifier -s - "$3"

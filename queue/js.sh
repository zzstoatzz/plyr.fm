#!/bin/bash
# js.sh <commit> <built.app> <new.app>: that commit's JavaScript in the built app, with play counts and problem reports off
set -euo pipefail
cd "$RUNNER_TEMP/plyr"; git checkout -qf "$1"
node - <<'N'
const fs = require('fs');
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
edit('packages/core/src/api.ts', [
  ['recordPlay: async (play: PlayId): Promise<PlayReceipt> => {', "recordPlay: async (play: PlayId): Promise<PlayReceipt> => {\n\t\t\tif (origin) throw new Error('off in tests');"],
  ['const sendProblem = (uri: string | null, problem: PlaybackProblemReport) =>', 'const sendProblem = async (_uri: string | null, _problem: PlaybackProblemReport): Promise<unknown> => ({});\n\tconst _unsent = (uri: string | null, problem: PlaybackProblemReport) =>'],
]);
edit('apps/ios/src/api-client.ts', [['export async function reportCrash(crash: Crash) {', 'export async function reportCrash(crash: Crash) {\n  if (crash) return;']]);
if (process.env.JAM) {
  // a made-up jam, with two official accounts in it
  const crew = "['did:plc:vs3hnzq2daqbszxlysywzy54', 'did:plc:z72i7hdynmk6r22z27h6tvur']";
  edit('apps/ios/src/playback.tsx', process.env.JAM === 'here' ? [
    ['  const value: PlaybackSource = {', `  const pretend = useMemo(() => ({ host: ${crew}[0], key: 'pretend', canSeek: true, phase: 'connected', here: { people: ${crew}, count: 2, away: [] }, state: { epoch: 'a', revision: 1, index: 0, occurrence: 0, playing: true, positionMs: 0, updatedAtMs: 0, queue: queue.map((_: unknown, at: number) => ({ key: \`\${${crew}[at % 2]}/\${at}\` })) } }) as any, [queue]);
  const value: PlaybackSource = {`],
    ['jam: accountVisible ? jam.jam : undefined,', 'jam: pretend,'],
    ['chunks: ownQueue ? undefined : chunks', 'chunks: undefined'],
  ] : [['jamElsewhere: accountVisible ? jamElsewhere : undefined,', `jamElsewhere: { host: ${crew}[0], key: 'pretend', people: ${crew}, count: 2, away: [] } as any,`]]);
}
N
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; codesign -f -s - "$3"

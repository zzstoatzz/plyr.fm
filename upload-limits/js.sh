#!/bin/bash
# js.sh <commit> <built.app> <new.app>: that commit's JavaScript in the built app, with play counts and problem reports off
set -euo pipefail
cd "$RUNNER_TEMP/plyr"; git checkout -qf "$1"
cp "$GITHUB_WORKSPACE/upload-limits/patch/pretend.ts" apps/ios/src/pretend.ts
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
edit('apps/ios/src/media-picker.ts', [
  ["export async function pickMedia(type: 'audio/*' | 'image/*'): Promise<MediaFile | null> {", "export async function pickMedia(type: 'audio/*' | 'image/*'): Promise<MediaFile | null> {\n  if (type === 'audio/*') return (await require('./pretend').pick())[0] ?? null;"],
  ['export async function pickAudioFiles(): Promise<MediaFile[]> {', "export async function pickAudioFiles(): Promise<MediaFile[]> {\n  if (DID_TEST) return require('./pretend').pick();"],
  ["import type { MediaFile } from './pds';", "import type { MediaFile } from './pds';\nconst DID_TEST = true;"],
]);
if (process.env.THEME) edit('apps/ios/src/saved-preferences.ts', [["theme: 'system', accent", `theme: '${process.env.THEME}', accent`]]);
N
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; python3 - "$3" <<'P'
import sys,wave,array,math
for name,size in (('big',102_000_000),('small',2_000_000),('refused',3_000_000)):
    one=array.array('h',[int(3000*math.sin(2*math.pi*441*i/44100)) for i in range(100)]).tobytes()
    two=b''.join(one[i:i+2]*2 for i in range(0,len(one),2))
    w=wave.open(f'{sys.argv[1]}/{name}.wav','wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(44100)
    w.writeframes((two*(size//len(two)+1))[:(size-44)//4*4]); w.close()
P
codesign -f --preserve-metadata=entitlements,identifier -s - "$3"

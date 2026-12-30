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
if (process.env.FINGER) {
  // the film can't see the finger: draw it
  edit('apps/ios/src/menu-slide.ts', [
    ['begin(point: Point) { lift(); from = point; },', 'begin(point: Point) { lift(); from = point; (globalThis as any).fingerAt = point; },'],
    ['  function over(point: Point) {\n', '  function over(point: Point) {\n    (globalThis as any).finger?.(point);\n'],
    ['  function lift(point?: Point) {\n', '  function lift(point?: Point) {\n    (globalThis as any).finger?.(undefined);\n'],
  ]);
  edit('apps/ios/src/Sheet.tsx', [['  </>;\n}\n\n/** A text button', `    <FingerDot />
  </>;
}

function FingerDot() {
  const [at, setAt] = useState<any>((globalThis as any).fingerAt);
  useEffect(() => { (globalThis as any).finger = setAt; return () => { (globalThis as any).finger = undefined; }; }, []);
  return at ? <View pointerEvents="none" style={{ position: 'absolute', left: at.x - 22, top: at.y - 22, width: 44, height: 44, borderRadius: 22, backgroundColor: '#ffffff66', borderWidth: 2, borderColor: '#ffffffcc' }} /> : null;
}

/** A text button`]]);
}
N
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; codesign -f -s - "$3"

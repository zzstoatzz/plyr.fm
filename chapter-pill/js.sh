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
// the film can't see the finger: draw it
edit('apps/ios/src/ChapterWheel.tsx', [
  ['handlers.current.lineBegin(); },', 'handlers.current.lineBegin(); (globalThis as any).finger?.(true); },'],
  ['onBegin: () => { lineActive', 'onTouchesDown: (event: any) => { const t = event.allTouches[0]; (globalThis as any).finger?.({ x: t.absoluteX, y: t.absoluteY }); }, onBegin: () => { lineActive'],
  ['lineActive.current = true; handlers', '(globalThis as any).finger?.({ x: event.absoluteX, y: event.absoluteY }); lineActive.current = true; handlers'],
  ['onFinalize: event => handlers.current.lineEnd(event.canceled && lineActive.current),', 'onFinalize: event => { (globalThis as any).finger?.(undefined); handlers.current.lineEnd(event.canceled && lineActive.current); },'],
  ['onUpdate: event => handlers.current.wheelMove(event.translationY, event.velocityY),', 'onUpdate: event => { (globalThis as any).finger?.({ x: event.absoluteX, y: event.absoluteY }); handlers.current.wheelMove(event.translationY, event.velocityY); },'],
  ['onFinalize: event => handlers.current.wheelEnd(event.y),', 'onFinalize: event => { (globalThis as any).finger?.(undefined); handlers.current.wheelEnd(event.y); },'],
]);
edit('apps/ios/src/NowPlaying.tsx', [
  ['<PullRoot>{sheet}</PullRoot>', '<PullRoot>{sheet}</PullRoot><FingerDot />'],
  ['/** the jam button while', `function FingerDot() {
  const [at, setAt] = useState<any>();
  useEffect(() => { (globalThis as any).finger = (next: any) => { if (next !== true) setAt(next); }; return () => { (globalThis as any).finger = undefined; }; }, []);
  return at ? <View pointerEvents="none" style={{ position: 'absolute', left: at.x - 22, top: at.y - 22, width: 44, height: 44, borderRadius: 22, backgroundColor: '#ffffff55', borderWidth: 2, borderColor: '#88888899' }} /> : null;
}
/** the jam button while`],
]);
if (process.env.PROBE) {
  // where does Apple's glass draw on this page?
  const box = (name, y) => `<GlassView glassEffectStyle="regular" colorScheme="dark" style={{ position: 'absolute', left: 60, width: 220, height: 36, borderRadius: 18, top: ${y} }}><Text style={{ color: 'red' }}>${name}</Text></GlassView>`;
  edit('apps/ios/src/NowPlaying.tsx', [
    ["import { Coachmark } from './Coachmark';", "import { Coachmark } from './Coachmark';\nimport { GlassView } from 'expo-glass-effect';"],
    ['<PullRoot>{sheet}</PullRoot><FingerDot />', '<PullRoot>{sheet}</PullRoot><FingerDot />' + box('A root', 130) + '{wheelActive && ' + box('H root late', 170) + '}'],
    ['<Animated.View {...dismiss.contentStartHandlers}', '<View pointerEvents="none" style={{ position: "absolute", zIndex: 9, left: 0, top: 0 }}>' + box('B content', 210) + '</View><Animated.View {...dismiss.contentStartHandlers}'],
    ['<Animated.View testID="now-playing-artwork" style={[styles.art, artCarried]}>', '<View pointerEvents="none" style={{ position: "absolute", zIndex: 9, left: 0, top: 180 }}>' + box('C scroll', 0) + '</View><Animated.View testID="now-playing-artwork" style={[styles.art, artCarried]}>'],
  ]);
  edit('apps/ios/src/ChapterWheel.tsx', [
    ["    {mode === 'browse' && <Pressable", '    ' + box('D anchor', -200) + "<Animated.View pointerEvents='none' style={{ position: 'absolute', left: 0, right: 0, top: 0, transform: [{ scale: 0.98 }] }}>" + box('E scaled', -240) + "</Animated.View>{open && " + box('F late', -280) + "}{open && <Animated.View pointerEvents='none' style={{ position: 'absolute', left: 0, right: 0, top: 0, transform: animated.pill }}>" + box('G late moved', -160) + "</Animated.View>}\n    {mode === 'browse' && <Pressable"],
  ]);
}
N
[ "${SIGNED:-}" ] && node "$GITHUB_WORKSPACE/chapter-pill/signed.mjs"
cd apps/ios; O="$RUNNER_TEMP/js"; rm -rf "$O"; mkdir -p "$O"
CI=1 npx expo export:embed --platform ios --dev false --minify false --entry-file index.js --bundle-output "$O/main.jsbundle" --assets-dest "$O" --reset-cache | tail -2
H=$(find "$RUNNER_TEMP/plyr/node_modules" -path '*hermesc/osx-bin/hermesc' | head -1)
"$H" -emit-binary -O -out "$O/main.hbc" "$O/main.jsbundle" 2>/dev/null
rm -rf "$3"; cp -R "$2" "$3"; cp "$O/main.hbc" "$3/main.jsbundle"; codesign -f -s - "$3"

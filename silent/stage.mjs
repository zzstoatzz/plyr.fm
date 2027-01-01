// every song plays a tone from this mac, and the app tells this mac how its player is doing
import fs from 'node:fs';
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
edit('packages/core/src/stream-url.ts', [['return stored.test(url) ? `${url}?stream` : url;', "return stored.test(url) ? 'http://localhost:8123/tone.mp3' : 'http://localhost:8123/tone.mp3';"]]);
edit('packages/core/src/playback-diagnostics.ts', [['  events.push({ at, event, fields });', "  events.push({ at, event, fields });\n  void fetch('http://localhost:8123/log', { method: 'POST', body: event + ' ' + JSON.stringify(fields) }).catch(() => {});"]]);
edit('apps/ios/src/playback.tsx', [['  const jam = useJamPlayback({', "  const said = useRef(''); said.current = `ready=${ready} loading=${resolving || starting !== null} error=${error}`;\n  useEffect(() => { const timer = setInterval(() => { void fetch('http://localhost:8123/log', { method: 'POST', body: `STATE at=${player.currentTime.toFixed(1)} playing=${player.playing} ${said.current}` }).then(answer => answer.text()).then(word => { if (word === 'fail') (globalThis as any).failNow = true; if (word.startsWith('mute')) { (globalThis as any).mute = true; (globalThis as any).waits = word === 'mute-waiting'; } }).catch(() => {}); }, 1000); return () => clearInterval(timer); }, [player]);\n  const jam = useJamPlayback({"]]);
// a song that was already playing fails the way it does when its connection is lost: the simulator's player waits instead
edit('apps/ios/src/playback.tsx', [["sourceEvents.current = player.addListener('playbackStatusUpdate', (event) => {", "sourceEvents.current = player.addListener('playbackStatusUpdate', (event) => {\n        if ((globalThis as any).failNow && !event.error) { (globalThis as any).failNow = false; player.pause(); event = { ...event, error: 'The network connection was lost.' } as typeof event; }"]]);

// the next play makes no sound, as a stuck player does; `waits` is a player that says it's waiting and not paused
edit('apps/ios/src/playback.tsx', [
  ["    player.play();\n  }\n  function stopAudio()", "    if ((globalThis as any).mute) { (globalThis as any).mute = false; recordPlayback('muted', {}); } else player.play();\n  }\n  function stopAudio()"],
  // signed in and just reconnected, the queue answers a press by playing what it thinks is loaded
  ["    pressed(playing ? 'resume' : 'pause');\n", "    pressed(playing ? 'resume' : 'pause');\n    if (playing && !ready) { startAudio(); return; }\n"],
]);
const file = 'apps/ios/src/playback.tsx', text = fs.readFileSync(file, 'utf8'), paused = "player.currentStatus.timeControlStatus === 'paused' })";
if (text.includes(paused)) fs.writeFileSync(file, text.replace(paused, "player.currentStatus.timeControlStatus === 'paused' && !(globalThis as any).waits })"));

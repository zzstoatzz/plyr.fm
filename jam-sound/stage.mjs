// a made-up host: the app joins a jam as its guest, plays a public track, and says how the sound went
import fs from 'node:fs';
const file = 'apps/ios/src/use-jam-playback.ts';
let text = fs.readFileSync(file, 'utf8');
const swap = (from, to) => { if (text.split(from).length !== 2) throw Error(from); text = text.replace(from, () => to); };
swap("import { useEffect", "import { Alert } from 'react-native';\nimport { useEffect");
swap('export function useJamPlayback(', `
const ROOM = { id: 'trk_xbtmt2zjwlrfegqvch7fboei.3n5rskys5jsjb', uri: 'at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3n5rskys5jsjb', cid: 'bafyreifyevqpluf6tcjckrigd432pytgvbs4wvyfurdwjbwqc4pbjquidy', durationMs: 829000 };
const room = { playing: true, positionMs: 100000, updatedAtMs: 0, revision: 1 };
const where = () => (room.positionMs + (room.playing ? time() - room.updatedAtMs : 0)) / 1000;
let slip = 0; const time = () => Date.now() + slip;
let wire: any, jumps: string[] = [], since = 0;
const tell = () => wire?.onmessage?.({ data: JSON.stringify({ type: 'state', serverTimeMs: time(), state: { epoch: 'e', occurrence: 1, index: 0, queue: [ROOM], ...room } }) });
const press = (playing: boolean) => { room.positionMs = Math.round(where() * 1000); room.updatedAtMs = time(); room.playing = playing; room.revision++; tell(); };
const madeUp = (): any => {
  wire = { readyState: 1, close() {}, send(value: string) { const said = JSON.parse(value); if (said.type === 'ping') setTimeout(() => wire.onmessage?.({ data: JSON.stringify({ type: 'pong', id: said.id, serverTimeMs: time() }) }), 40); } };
  setTimeout(() => { wire.onopen?.({}); tell(); }, 60);
  return wire;
};
async function listen(player: () => JamPlaybackTarget, seconds: number, name: string) {
  jumps = []; since = Date.now();
  let moved = 0, last = player().position(), then = Date.now(), worst = 0;
  while (Date.now() - since < seconds * 1000) {
    await new Promise(done => setTimeout(done, 100));
    const at = player().position(), now = Date.now(), step = at - last;
    if (step > 0 && step < (now - then) / 1000 + 0.3) moved += Math.min(step, (now - then) / 1000);
    if (now - since > 15000) worst = Math.max(worst, Math.abs(where() - at));
    last = at; then = now;
  }
  return name + ': heard ' + moved.toFixed(1) + ' of ' + seconds + ' s, ' + jumps.length + ' jumps [' + jumps.slice(0, 12).join(' ') + '], ends ' + (last - where()).toFixed(2) + ' s off, worst ' + worst.toFixed(2);
}
export function useJamPlayback(`);
swap('target: () => runtime.current, did, socket: openCoordinatorSocket,', 'target: () => Object.assign(Object.create(runtime.current), { seek: (to: number) => { jumps.push(((Date.now() - since) / 1000).toFixed(1)); return runtime.current.seek(to); } }), did, socket: madeUp,');
swap('  const playingHere =', `  useEffect(() => {
    const timer = setTimeout(async () => {
      room.updatedAtMs = time();
      controller.join({ host: 'did:plc:madeuphostmadeuphostmade', key: 'k', admit: async () => ({ ticket: '', websocketUrl: 'ws://made-up' }) });
      const first = await listen(() => runtime.current, 75, 'joined');
      press(false); await new Promise(done => setTimeout(done, 3000)); press(true);
      const again = await listen(() => runtime.current, 40, 'after a pause');
      slip = 4000; await new Promise(done => setTimeout(done, 1000));
      press(false); await new Promise(done => setTimeout(done, 3000)); press(true);
      const slipped = await listen(() => runtime.current, 40, 'after its clock slipped');
      Alert.alert('how it sounded', first + '\\n' + again + '\\n' + slipped);
    }, 8000);
    return () => clearTimeout(timer);
  }, [controller]);
  const playingHere =`);
fs.writeFileSync(file, text);

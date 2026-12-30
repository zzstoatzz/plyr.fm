// a made-up jam: the app joins as a guest, a made-up service keeps the queue, and real public tracks go in it
import fs from 'node:fs';
const file = 'apps/ios/src/use-jam-playback.ts';
let text = fs.readFileSync(file, 'utf8');
const swap = (from, to) => { if (text.split(from).length !== 2) throw Error(from); text = text.replace(from, () => to); };
swap('export function useJamPlayback(', `
const ROOM: any = { id: 'trk_xbtmt2zjwlrfegqvch7fboei.3n5rskys5jsjb', uri: 'at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3n5rskys5jsjb', cid: 'bafyreifyevqpluf6tcjckrigd432pytgvbs4wvyfurdwjbwqc4pbjquidy', durationMs: 829000 };
const HOST = 'did:plc:madeuphostmadeuphostmade', GUEST = 'did:plc:madeupguestmadeupguestma';
const room: any = { queue: [ROOM], index: 0, occurrence: 1, playing: true, positionMs: 100000, updatedAtMs: Date.now(), revision: 1 };
let wire: any;
const send = (message: any) => wire?.onmessage?.({ data: JSON.stringify(message) });
const tell = () => send({ type: 'state', serverTimeMs: Date.now(), state: { epoch: 'e', ...room } });
const at = () => room.positionMs + (room.playing ? Date.now() - room.updatedAtMs : 0);
const does = (said: any) => {
  const position = at(), was = room.queue[room.index]?.uri;
  if (said.action === 'play' || said.action === 'pause') room.playing = said.action === 'play';
  if (said.action === 'replaceQueue') { room.queue = said.queue; room.index = said.index; }
  if (said.action === 'selectTrack') room.index = said.index;
  if (said.playing !== undefined) room.playing = said.playing;
  const moved = room.queue[room.index]?.uri !== was;
  if (moved) room.occurrence++;
  room.positionMs = moved ? 0 : position; room.updatedAtMs = Date.now(); room.revision++;
  tell(); send({ type: 'result', id: said.id, outcome: 'applied' });
};
const madeUp = (): any => {
  wire = { readyState: 1, close() {}, send(value: string) { const said = JSON.parse(value); setTimeout(() => said.type === 'ping' ? send({ type: 'pong', id: said.id, serverTimeMs: Date.now() }) : said.action && does(said), 40); } };
  setTimeout(() => { wire.onopen?.({}); tell(); send({ type: 'people', people: [HOST, GUEST], count: 2, away: [] }); }, 60);
  return wire;
};
export function useJamPlayback(`);
swap('did, socket: openCoordinatorSocket,', 'did, socket: madeUp,');
swap('  const playingHere =', `  useEffect(() => {
    const timer = setTimeout(() => {
      room.updatedAtMs = Date.now();
      controller.join({ host: HOST, key: 'k', admit: async () => ({ ticket: '', websocketUrl: 'ws://made-up' }) });
    }, 6000);
    return () => clearTimeout(timer);
  }, [controller]);
  const playingHere =`);
fs.writeFileSync(file, text);

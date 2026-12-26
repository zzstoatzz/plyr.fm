import test from 'node:test';
import assert from 'node:assert/strict';
import { ListeningSession } from '../src/listening-session.ts';
import { createPersonalPlayback, type PersonalPlaybackTarget } from '../src/personal-playback.ts';
import { deviceLabel, deviceName } from '../src/device-label.ts';
import { playOnRows } from '../src/play-on.ts';
import type { Track } from '../src/api.ts';
import type { JamSocket, JamState } from '../src/jam-connection.ts';
import { trackIdFromUri } from '../src/record-ids.ts';

const uri = 'at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/a';
const track: Track = { object: 'track', id: trackIdFromUri(uri), record: { uri, cid: 'cid', revision: null, collection: 'fm.plyr.track', rkey: 'a' },
  metadata: { title: 'A', description: null, album: null, duration_seconds: 60, created_at: '' },
  artist: { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', profile: { handle: 'artist.test', display_name: 'Artist', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 } };
const first = { id: track.id, uri, cid: 'cid', durationMs: 60_000, key: 'first' };
const second = { ...first, key: 'second' };
const phone = { clientId: 'phone', connectionId: 'phone-socket', label: 'iPhone' };
const here = { clientId: 'tab', connectionId: 'tab-socket', label: 'Mac · Chrome' };
const playingOnPhone: JamState = { epoch: 'personal', revision: 3, occurrence: 1, queue: [first, second], index: 0, playing: true, positionMs: 10_000, updatedAtMs: Date.now(),
  personal: { explicitEnd: 2, tailKind: null, label: null, repeat: 'off', keepPlaying: false, cursor: null, output: { clientId: 'phone', connectionId: 'phone-socket' }, disconnected: false, devices: [phone, here] } };

class Socket implements JamSocket {
  readyState = 1;
  onopen: JamSocket['onopen'] = null;
  onmessage: JamSocket['onmessage'] = null;
  onclose: JamSocket['onclose'] = null;
  onerror: JamSocket['onerror'] = null;
  sent: Record<string, unknown>[] = [];
  send(value: string) { this.sent.push(JSON.parse(value)); }
  close() { this.readyState = 3; }
  receive(value: object) { this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify(value) })); }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function quietTab() {
  const socket = new Socket();
  const loads: number[] = [];
  const prepared: [number, number][] = [];
  const listening = new ListeningSession();
  let active = false;
  const target: PersonalPlaybackTarget = {
    ready: true, suspended: false, repeat: 'off', keepPlaying: false,
    position: () => 0, duration: () => 60, playing: () => active,
    listen: () => listening.listen, carry: listen => listening.carry(listen),
    load: async (_, index) => { loads.push(index); listening.begin(track.id, 'minted-here', 60); return true; }, loaded: async () => {}, seek: async () => {}, prepare: (_, index, seconds) => { prepared.push([index, Math.round(seconds)]); },
    play: () => { active = true; }, pause: () => { active = false; }, setQueue: () => {}, setRepeat: () => {}, error: assert.fail,
  };
  const model = createPersonalPlayback({
    target: () => target,
    account: () => ({ did: track.artist.did, ready: true, accountSync: true, join: async () => ({ ticket: 'test', websocketUrl: 'wss://test', connectionId: 'tab-socket' }) }),
    id: () => 'tab',
    storage: { load: async () => null, loadMutations: async () => [], saveMutations: async (_, entries) => entries, save: async () => {}, progress: async () => {} },
    consumeLogin: () => false, socket: () => socket,
    resolve: async () => ({ data: [track], missing: [] }),
    recent: async () => ({ object: 'list', data: [], has_more: false }),
  });
  return { model, socket, loads, prepared, listening, playing: () => active };
}
const sent = (socket: Socket, action: string) => socket.sent.filter(frame => frame.action === action);
/** The coordinator answers one command at a time; answer the last one so the next goes out. */
const answer = (socket: Socket) => socket.receive({ type: 'result', id: socket.sent.at(-1)?.id, outcome: 'applied' });

test('a quiet tab knows which device plays, and its clock runs instead of stepping', async () => {
  const { model, socket, playing } = quietTab();
  const stop = model.start();
  try {
    await tick();
    socket.receive({ type: 'state', state: playingOnPhone });
    await tick();
    const snapshot = model.getSnapshot();
    assert.deepEqual(snapshot.elsewhere, { clientId: 'phone', label: 'iPhone', playing: true });
    assert.equal(snapshot.devices.length, 2);
    assert.equal(snapshot.restoredPosition, undefined, 'a fixed position would hold the scrubber still between updates');
    assert.equal(model.hasRemoteClock(), true);
    assert.ok(model.position() >= 10);
    assert.equal(playing(), false);

    socket.receive({ type: 'state', state: { ...playingOnPhone, revision: 4, playing: false, positionMs: 12_000 } });
    await tick();
    assert.deepEqual(model.getSnapshot().elsewhere, { clientId: 'phone', label: 'iPhone', playing: false });
    assert.equal(model.getSnapshot().restoredPosition, 12);
  } finally { stop?.(); }
});

test('controls on a quiet tab steer the device that plays instead of taking the sound', async () => {
  const { model, socket, loads } = quietTab();
  const stop = model.start();
  try {
    await tick();
    socket.receive({ type: 'state', state: playingOnPhone });
    await tick();
    assert.equal(model.steer('pause'), true);
    assert.deepEqual(sent(socket, 'pause').map(frame => frame.moveOutput), [false]);
    answer(socket);
    void model.next();
    await tick();
    assert.equal(model.getSnapshot().state.index, 1, 'the skip shows before the phone answers');
    assert.deepEqual(sent(socket, 'selectTrack').map(frame => [frame.entryKey, frame.moveOutput]), [['second', false]]);
    assert.deepEqual(loads, [], 'nothing loads here while another device holds the sound');
  } finally { stop?.(); }
});

test('listen here and play on move the sound with one transfer', async () => {
  const { model, socket } = quietTab();
  const stop = model.start();
  try {
    await tick();
    socket.receive({ type: 'state', state: playingOnPhone });
    await tick();
    assert.equal(model.transfer(), true);
    assert.deepEqual(sent(socket, 'transfer').map(({ target, playing }) => ({ target, playing })), [{ target: undefined, playing: true }]);
    answer(socket);
    model.transfer('phone');
    assert.equal(sent(socket, 'transfer')[1].target, 'phone');
  } finally { stop?.(); }
});

test('a quiet tab has the sound ready where it plays, and follows it, until it is asked for', async () => {
  const { model, socket, loads, prepared } = quietTab();
  const stop = model.start();
  try {
    await tick();
    const updatedAtMs = Date.now();
    const moved = (change: Partial<JamState>, revision: number) => socket.receive({ type: 'state', serverTimeMs: updatedAtMs, state: { ...playingOnPhone, updatedAtMs, ...change, revision } });
    moved({}, 4);
    await tick();
    assert.deepEqual(prepared.at(-1), [0, 10]);
    moved({ positionMs: 15_000 }, 5);
    await tick();
    assert.deepEqual(prepared.at(-1), [0, 15], 'the place follows the sound');
    moved({ index: 1, occurrence: 2, positionMs: 0 }, 6);
    await tick();
    assert.deepEqual(prepared.at(-1), [1, 0], 'and so does the track');
    assert.deepEqual(loads, [], 'none of it is a load anyone sees');
    model.transfer();
    const asked = prepared.length;
    moved({ index: 1, occurrence: 2, positionMs: 5_000 }, 7);
    await tick();
    assert.equal(prepared.length, asked, 'a press on its way leaves what is ready alone');
    moved({ index: 1, occurrence: 2, positionMs: 6_000, personal: { ...playingOnPhone.personal!, output: { clientId: 'tab', connectionId: 'tab-socket' } } }, 8);
    await tick();
    assert.deepEqual(loads, [1]);
    assert.equal(prepared.length, asked);
  } finally { stop?.(); }
});

test('a device that dropped off holds no sound, so the tab looks and acts like its own player', async () => {
  const { model, socket } = quietTab();
  const stop = model.start();
  try {
    await tick();
    socket.receive({ type: 'state', state: { ...playingOnPhone, playing: false, personal: { ...playingOnPhone.personal!, disconnected: true, devices: [here] } } });
    await tick();
    assert.equal(model.getSnapshot().elsewhere, undefined);
    assert.equal(model.steer('play'), false);
  } finally { stop?.(); }
});

test('device labels name the system and the browser in a few words', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'Mac · Chrome');
  assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'), 'Mac · Safari');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Windows · Edge');
  assert.equal(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Linux · Firefox');
  assert.equal(deviceName(''), 'another device');
});

test('the play on list names every device apart and marks the one that plays', () => {
  const rows = playOnRows([phone, here, { clientId: 'tab-2', connectionId: 'tab-2-socket', label: 'Mac · Chrome' }, { clientId: 'tab-3', connectionId: 'tab-3-socket', label: 'Mac · Chrome' }],
    { clientId: 'tab', holder: 'phone', playing: true, self: 'this browser' });
  assert.deepEqual(rows.map(row => [row.name, row.holds, row.playing]), [['iPhone', true, true], ['this browser', false, false], ['Mac · Chrome', false, false], ['Mac · Chrome 2', false, false]]);
});

test('a device the sound left forgets its own pause, so sending the sound back plays', async () => {
  const { model, socket, playing } = quietTab();
  const stop = model.start();
  try {
    await tick();
    const mineOutput = { clientId: 'tab', connectionId: 'tab-socket' };
    socket.receive({ type: 'state', state: { ...playingOnPhone, playing: false, personal: { ...playingOnPhone.personal!, output: mineOutput } } });
    await tick();
    model.command({ action: 'pause' });
    answer(socket);
    socket.receive({ type: 'state', state: { ...playingOnPhone, revision: 5 } });
    await tick();
    const before = sent(socket, 'pause').length;
    socket.receive({ type: 'state', state: { ...playingOnPhone, revision: 6, updatedAtMs: Date.now(), personal: { ...playingOnPhone.personal!, output: mineOutput } } });
    await tick(); await tick();
    assert.equal(sent(socket, 'pause').length, before, 'the tab must not pause the sound it was just handed');
    assert.equal(playing(), true);
  } finally { stop?.(); }
});

test('a device paused here plays when another device presses play on it', async () => {
  const { model, socket, playing } = quietTab();
  const stop = model.start();
  try {
    await tick();
    const mine = { ...playingOnPhone.personal!, output: { clientId: 'tab', connectionId: 'tab-socket' } };
    socket.receive({ type: 'state', state: { ...playingOnPhone, personal: mine } });
    await tick(); await tick();
    model.command({ action: 'pause' });
    answer(socket);
    socket.receive({ type: 'state', state: { ...playingOnPhone, revision: 4, playing: false, personal: mine } });
    await tick();
    const pauses = sent(socket, 'pause').length;
    // the phone's play button steers this tab: the queue says play, and the tab must not pause it right back
    socket.receive({ type: 'state', state: { ...playingOnPhone, revision: 5, playing: true, updatedAtMs: Date.now(), personal: mine } });
    await tick(); await tick();
    assert.equal(sent(socket, 'pause').length, pauses, 'the tab paused the play another device asked for');
    assert.equal(playing(), true);
  } finally { stop?.(); }
});

test('the sound arriving here goes on with the listen it began elsewhere, and reports it from here', async () => {
  const { model, socket, listening } = quietTab();
  const stop = model.start();
  try {
    await tick();
    const listen = { id: 'f0e1d2c3-0000-4000-8000-000000000001', startedAtMs: 1_000, heardMs: 20_000 };
    const mine = { clientId: 'tab', connectionId: 'tab-socket' };
    socket.receive({ type: 'state', state: { ...playingOnPhone, personal: { ...playingOnPhone.personal, listen } } });
    await tick();
    assert.equal(listening.listen, undefined);
    const here = { ...playingOnPhone, revision: 4, personal: { ...playingOnPhone.personal, output: mine, listen } };
    socket.receive({ type: 'state', state: here });
    for (let turn = 0; turn < 5; turn++) await tick();
    assert.deepEqual(listening.listen, listen);
    assert.deepEqual(sent(socket, 'progress').at(-1)?.listen, listen);

    // repeat one starts a new listen here; the queue still echoes the old one until the next report
    listening.begin(track.id, 'second-time-round', 60);
    socket.receive({ type: 'state', state: { ...here, revision: 5, positionMs: 0 } });
    for (let turn = 0; turn < 5; turn++) await tick();
    assert.equal(listening.listen?.id, 'second-time-round');
  } finally { stop?.(); }
});

test('a queue with no listen, or one this app cannot read, starts its own', async () => {
  for (const listen of [undefined, null, { id: 'later', shape: 2 }]) {
    const { model, socket, listening, playing } = quietTab();
    const stop = model.start();
    try {
      await tick();
      socket.receive({ type: 'state', state: { ...playingOnPhone, personal: { ...playingOnPhone.personal, output: { clientId: 'tab', connectionId: 'tab-socket' }, listen } } });
      for (let turn = 0; turn < 5; turn++) await tick();
      assert.equal(listening.listen?.id, 'minted-here');
      assert.equal(playing(), true);
    } finally { stop?.(); }
  }
});

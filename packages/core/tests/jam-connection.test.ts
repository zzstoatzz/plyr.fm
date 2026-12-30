import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JamClock, JamConnection, isJamState, jamPosition, type JamSocket, type JamState } from '../src/jam-connection.ts';

const base: JamState = { epoch: 'room_epoch', revision: 1, queue: [{ id: 'track', uri: 'at://did:plc:artist/fm.plyr.track/one', cid: 'cid', durationMs: 60_000 }],
  index: 0, occurrence: 1, playing: true, positionMs: 1_000, updatedAtMs: 10_000 };

class Socket implements JamSocket {
  readyState = 0;
  onopen: JamSocket['onopen'] = null;
  onmessage: JamSocket['onmessage'] = null;
  onclose: JamSocket['onclose'] = null;
  onerror: JamSocket['onerror'] = null;
  sent: Record<string, unknown>[] = [];
  send(text: string) { this.sent.push(JSON.parse(text) as Record<string, unknown>); }
  close() { this.readyState = 3; this.onclose?.call(this as unknown as WebSocket, new Event('close') as CloseEvent); }
  open() { this.readyState = 1; this.onopen?.call(this as unknown as WebSocket, new Event('open')); }
  receive(value: object) { this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify(value) })); }
}

function setup() {
  const socket = new Socket();
  const updates: { state: JamState; force: boolean }[] = [];
  const errors: string[] = [];
  const connection = new JamConnection({ admit: async () => ({ ticket: 'fixture', websocketUrl: 'wss://fixture.test/socket' }), socket: () => socket,
    now: () => 10_000, onState: (state, force) => updates.push({ state, force }), onPhase: () => {}, onError: error => errors.push(error) });
  return { socket, updates, errors, connection };
}

test('room timeline freezes while paused and clamps the playing position to duration', () => {
  assert.equal(jamPosition(base, 12_000), 3_000);
  assert.equal(jamPosition(base, 100_000), 60_000);
  assert.equal(jamPosition({ ...base, playing: false }, 100_000), 1_000);
  assert.equal(isJamState({ ...base, occurrence: 'bad' }), false);
});

test('the server\'s time is told by every message, closest by the quickest answers', () => {
  let now = 1000;
  const clock = new JamClock(() => now);
  const real = () => now + 5000;
  const off = () => clock.serverNow() - real();
  const old = real(); now += 3000; clock.observe(old);
  assert.ok(off() <= 0 && !clock.sure(), 'a message that waited three seconds to be read says little');
  let sent = now; now += 20; let answer = real(); now += 3000; clock.observe(answer, sent);
  assert.ok(off() >= -3000 && off() <= 100 && !clock.sure());
  sent = now; now += 40; answer = real(); now += 40; clock.observe(answer, sent);
  assert.ok(Math.abs(off()) <= 40 && clock.sure());
  now += 9000; sent = now; now += 5000; clock.observe(real(), sent);
  assert.ok(Math.abs(off()) <= 40, 'a slow answer takes nothing away');
});

test('a clock that stood still while the device slept is right again with the first message', () => {
  let now = 1000, slept = 0;
  const clock = new JamClock(() => now), real = () => now + slept + 5000;
  const sent = now; now += 80; clock.observe(real() - 40, sent);
  slept = 60_000; now += 500;
  const stamped = real(); now += 40; clock.observe(stamped);
  assert.ok(Math.abs(clock.serverNow() - real()) <= 100);
});

test('rapid seeks retain only the latest pending position and advance after own acknowledgement', async () => {
  const { connection, socket, updates } = setup();
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    connection.command({ action: 'seek', positionMs: 5_000 });
    connection.command({ action: 'seek', positionMs: 10_000 });
    connection.command({ action: 'seek', positionMs: 20_000 });
    const commands = () => socket.sent.filter(frame => frame.action);
    assert.equal(commands().length, 1);
    const first = commands()[0];
    socket.receive({ type: 'result', id: first.id, outcome: 'applied', state: { ...base, revision: 2, positionMs: 5_000 }, serverTimeMs: 10_000 });
    assert.equal(commands().length, 2);
    assert.equal(commands()[1].positionMs, 20_000);
    assert.equal(commands()[1].expectedRevision, 2);
    assert.equal(updates.at(-1)?.force, true);
  } finally { connection.close(); }
});

test('explicit pause remains pause and stale room frames cannot move playback backward', async () => {
  const { connection, socket, updates } = setup();
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    connection.command({ action: 'pause' });
    assert.equal(socket.sent.at(-1)?.action, 'pause');
    const sent = socket.sent.at(-1)!;
    socket.receive({ type: 'result', id: sent.id, outcome: 'applied', state: { ...base, revision: 2, playing: false }, serverTimeMs: 10_000 });
    const count = updates.length;
    socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    assert.equal(updates.length, count);
    assert.equal(connection.state?.playing, false);
  } finally { connection.close(); }
});

test('two pending Jam queue additions build on their acknowledged predecessors', async () => {
  const { connection, socket, errors } = setup();
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    const second = { ...base.queue[0], id: 'second' };
    const third = { ...base.queue[0], id: 'third' };
    connection.appendQueue([second]);
    connection.appendQueue([third]);
    const commands = () => socket.sent.filter(frame => frame.action === 'replaceQueue');
    assert.equal(commands().length, 1);
    socket.receive({ type: 'result', id: commands()[0].id, outcome: 'applied',
      state: { ...base, revision: 2, queue: [...base.queue, second] }, serverTimeMs: 10_000 });
    assert.equal(commands().length, 2);
    assert.equal(commands()[1].expectedRevision, 2);
    assert.deepEqual(commands()[1].queue, [...base.queue, second, third]);
    assert.deepEqual(errors, []);
  } finally { connection.close(); }
});

test('only leaving closes without a code; a connection given up to come back says so, and people who are away are named', async () => {
  const codes: (number | undefined)[] = [], heard: unknown[] = [];
  class Coded extends Socket { override close(code?: number) { codes.push(code); super.close(); } }
  const sockets: Socket[] = [];
  const connection = new JamConnection({ admit: async () => ({ ticket: 't', websocketUrl: 'wss://jam.invalid' }), socket: () => { sockets.push(new Coded()); return sockets.at(-1)!; },
    onState: () => {}, onPhase: () => {}, onPeople: here => heard.push(here), onError: () => {} });
  await connection.connect(); sockets[0].open(); sockets[0].receive({ type: 'state', state: base, serverTimeMs: 10_000 });
  sockets[0].receive({ type: 'people', people: ['a', 'b'], count: 2, away: ['b'] });
  sockets[0].receive({ type: 'people', people: ['a'], count: 1 });
  assert.deepEqual(heard, [{ people: ['a', 'b'], count: 2, away: ['b'] }, { people: ['a'], count: 1 }]);
  sockets[0].onerror?.call(sockets[0] as unknown as WebSocket, new Event('error'));
  assert.deepEqual(codes, [4000]);
  await connection.connect(); sockets[1].open();
  connection.close();
  assert.deepEqual(codes, [4000, undefined]);
});

test('an account hears which jam it is in, on any device, and can leave it from there', async () => {
  const heard: unknown[] = [], sockets: Socket[] = [];
  const connection = new JamConnection({ admit: async () => ({ ticket: 't', websocketUrl: 'wss://jam.invalid' }), socket: () => { sockets.push(new Socket()); return sockets.at(-1)!; },
    onState: () => {}, onPhase: () => {}, onJam: jam => heard.push(jam), onError: () => {} });
  await connection.connect(); sockets[0].open(); sockets[0].receive({ type: 'state', state: base, serverTimeMs: 10_000 });
  const jam = { host: 'did:plc:host', key: 'k', people: ['did:plc:host', 'did:plc:me'], count: 2, away: ['did:plc:me'] };
  sockets[0].receive({ type: 'jam', jam });
  sockets[0].receive({ type: 'jam', jam: { host: 'did:plc:host' } });
  sockets[0].receive({ type: 'jam', jam: null });
  assert.deepEqual(heard, [jam, undefined]);
  connection.leaveJam();
  assert.deepEqual(sockets[0].sent.at(-1), { type: 'leave' });
  connection.close();
});

test('an index edit cannot remove a different track after the queue changes', async () => {
  const { connection, socket, errors } = setup();
  try {
    const initial = { ...base, queue: ['one', 'two', 'three', 'four'].map(id => ({ ...base.queue[0], id })) };
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: initial, serverTimeMs: 10_000 });
    const remove = (at: number) => connection.editQueue((queue, index) => ({ queue: queue.filter((_, offset) => offset !== at), index }));
    remove(1);
    remove(2);
    const commands = () => socket.sent.filter(frame => frame.action === 'replaceQueue');
    assert.equal(commands().length, 1);
    const queue = initial.queue.filter(track => track.id !== 'two');
    socket.receive({ type: 'result', id: commands()[0].id, outcome: 'applied',
      state: { ...initial, revision: 2, queue }, serverTimeMs: 10_000 });
    assert.deepEqual(connection.state?.queue, queue);
    assert.equal(commands().length, 1);
    assert.deepEqual(errors, ['the jam queue changed. try that action again.']);
  } finally { connection.close(); }
});

test('reconnect refreshes admission, discards unsent commands and accepts the new authoritative epoch', async () => {
  const sockets: Socket[] = [];
  let admissions = 0;
  const connection = new JamConnection({ admit: async () => ({ ticket: String(++admissions), websocketUrl: 'wss://fixture.test/socket' }),
    socket: () => { const socket = new Socket(); sockets.push(socket); return socket; }, onState: () => {}, onPhase: () => {}, onError: () => {} });
  try {
    await connection.connect(); sockets[0].open(); sockets[0].receive({ type: 'state', state: base, serverTimeMs: Date.now() });
    connection.command({ action: 'seek', positionMs: 5_000 });connection.command({ action: 'seek', positionMs: 25_000 });
    sockets[0].close();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(admissions, 2);
    sockets[1].open(); sockets[1].receive({ type: 'state', state: { ...base, epoch: 'new_epoch', revision: 0 }, serverTimeMs: Date.now() });
    assert.equal(connection.state?.epoch, 'new_epoch');
    assert.equal(sockets[1].sent.some(frame => frame.action), false);
  } finally { connection.close(); }
});


test('late command acknowledgement still settles after a newer broadcast without rebasing over it', async () => {
  const { connection, socket, errors } = setup();
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    connection.command({ action: 'seek', positionMs: 5_000 });
    connection.command({ action: 'seek', positionMs: 20_000 });
    const first = socket.sent.find(frame => frame.action)!;
    socket.receive({ type: 'state', state: { ...base, revision: 3, positionMs: 8_000 }, serverTimeMs: 10_000 });
    socket.receive({ type: 'result', id: first.id, outcome: 'applied', state: { ...base, revision: 2, positionMs: 5_000 }, serverTimeMs: 10_000 });
    assert.equal(connection.state?.revision, 3);
    assert.equal(socket.sent.filter(frame => frame.action).length, 1);
    assert.ok(errors.some(error => error.includes('jam changed')));
    connection.command({ action: 'pause' });
    assert.equal(socket.sent.filter(frame => frame.action).length, 2);
    assert.equal(socket.sent.at(-1)?.expectedRevision, 3);
  } finally { connection.close(); }
});

test('captured pause retains its original revision and may noop after a peer already paused', async () => {
  const { connection, socket, errors } = setup();
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    socket.receive({ type: 'state', state: { ...base, revision: 2, playing: false }, serverTimeMs: 10_000 });
    connection.command({ action: 'pause' }, base);
    assert.equal(socket.sent.at(-1)?.action, 'pause');assert.equal(socket.sent.at(-1)?.expectedRevision, 1);
    const pause = socket.sent.at(-1)!;
    socket.receive({ type: 'result', id: pause.id, outcome: 'noop', state: { ...base, revision: 2, playing: false }, serverTimeMs: 10_000 });
    socket.receive({ type: 'state', state: { ...base, revision: 3, playing: true }, serverTimeMs: 10_000 });
    const count = socket.sent.length;
    connection.command({ action: 'pause' }, base);
    assert.equal(socket.sent.length, count, 'A captured old Pause cannot be restamped over a newer Play');
    assert.ok(errors.some(error => error.includes('jam changed')));
  } finally { connection.close(); }
});

test('personal prepared headers remain identical behind an acknowledged progress sample', async () => {
  const { connection, socket } = setup();
  const state: JamState = { ...base, queue: [{ ...base.queue[0], key: 'one' }], personal: {
    explicitEnd: 1, tailKind: null, label: null, repeat: 'off', keepPlaying: false,
    cursor: null, output: { clientId: 'device', connectionId: 'connection' }, disconnected: false,
  } };
  const prepared = { action: 'enqueue' as const, id: 'durable-edit', epoch: state.epoch,
    expectedRevision: state.revision, occurrence: state.occurrence, expectedOutput: 'connection',
    entry: { ...base.queue[0], key: 'two' } };
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state, serverTimeMs: 10_000 });
    connection.command({ action: 'progress', positionMs: 1_500 });
    const progress = socket.sent.find(frame => frame.action)!;
    connection.enqueuePrepared({ ...prepared });
    socket.receive({ type: 'result', id: progress.id, outcome: 'applied',
      state: { ...state, revision: 2, positionMs: 1_500 }, serverTimeMs: 10_000 });
    assert.deepEqual(socket.sent.filter(frame => frame.action)[1], prepared);
  } finally { connection.close(); }
});

for (const [pause, away] of [[25_000, false], [45_000, true]] as const) {
  test(`${pause / 1000} seconds of silence ${away ? 'ends the connection at once, before the other end agrees it is closed' : 'keep the connection'}`, async context => {
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let now = 10_000;
    const sockets: Socket[] = [], phases: string[] = [], closes: string[] = [];
    class Unanswered extends Socket { override close() { this.readyState = 2; } }
    const connection = new JamConnection({ admit: async () => ({ ticket: 'fixture', websocketUrl: 'wss://fixture.test/socket' }),
      socket: () => { const socket = new Unanswered(); sockets.push(socket); return socket; }, now: () => now,
      onState: () => {}, onPhase: phase => phases.push(phase), onClose: (_, reason) => closes.push(reason), onError: () => {} });
    try {
      await connection.connect(); sockets[0].open(); sockets[0].receive({ type: 'state', state: base, serverTimeMs: 10_000 });
      now += pause; // a phone in the background runs no timers: the first one to run is after it is back
      context.mock.timers.tick(10_000);
      assert.deepEqual([phases.at(-1), closes], away ? ['reconnecting', ['silent']] : ['connected', []]);
      if (!away) return;
      assert.equal(connection.command({ action: 'play' }), false);
      context.mock.timers.tick(300);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(sockets.length, 2, 'back without waiting for the old one');
      sockets[0].onclose?.call(sockets[0] as unknown as WebSocket, new Event('close') as CloseEvent);
      sockets[1].open(); sockets[1].receive({ type: 'state', state: base, serverTimeMs: now });
      context.mock.timers.tick(300);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual([phases.at(-1), sockets.length, closes.length], ['connected', 2, 1], 'the old one closing late changes nothing');
    } finally { connection.close(); }
  });
}

test('a command on a socket already closing says so at once instead of being refused by the room', async () => {
  const phases: string[] = [], errors: string[] = [];
  const socket = new Socket();
  const connection = new JamConnection({ admit: async () => ({ ticket: 'fixture', websocketUrl: 'wss://fixture.test/socket' }), socket: () => socket,
    now: () => 10_000, onState: () => {}, onPhase: phase => phases.push(phase), onError: error => errors.push(error) });
  try {
    await connection.connect(); socket.open(); socket.receive({ type: 'state', state: base, serverTimeMs: 10_000 });
    socket.readyState = 2;
    assert.equal(connection.command({ action: 'play' }), false);
    assert.deepEqual([phases.at(-1), errors], ['reconnecting', ['the jam is reconnecting']]);
  } finally { connection.close(); }
});

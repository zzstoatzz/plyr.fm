// Two coordinators on one Redis: every device ends on the newest state of its own queue when changes arrive faster
// than they are passed on, when devices reconnect to the other machine, and when a machine is killed mid-change.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { identity, serviceToken, startQueueFixture } = require('./queue-fixture.cjs');

const cid = 'bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae';
const until = async (test, what, limit = 8000) => { for (const end = Date.now() + limit; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 5))) if (test()) return; throw Error('timed out: ' + what); };

async function device(base, account, clientId) {
  const uri = `at://${account.did}/fm.plyr.track/one`;
  const track = { id: 'trk_' + Buffer.from(uri).toString('base64url'), uri, cid, durationMs: 200_000, key: 'current' };
  const response = await fetch(base + '/v1/playback/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceToken: serviceToken(account), clientId, initial: { queue: [track], personal: { explicitEnd: 1 } } }) });
  assert.equal(response.status, 200, await response.clone().text());
  const ws = new WebSocket(base.replace('http', 'ws') + '/v1/jams/socket?ticket=' + (await response.json()).ticket);
  const self = { ws, track, state: undefined, results: new Map(), strangers: 0, closed: false };
  ws.addEventListener('message', event => {
    const frame = JSON.parse(event.data);
    if (frame.state && frame.state.queue.some(entry => !entry.uri.includes(account.did))) self.strangers++;
    if (frame.type === 'result') self.results.set(frame.id, frame.outcome);
    if (frame.state && (self.state?.epoch !== frame.state.epoch || frame.state.revision >= self.state.revision)) self.state = frame.state;
  });
  ws.addEventListener('close', () => { self.closed = true; });
  await once(ws, 'open');
  await until(() => self.state, 'the first state');
  self.send = (id, action, fields = {}) => {
    const press = JSON.stringify({ id, epoch: self.state.epoch, expectedRevision: self.state.revision, occurrence: self.state.occurrence, action, expectedOutput: self.state.personal.output?.connectionId ?? null, ...fields });
    ws.send(press);
    return press;
  };
  return self;
}

(async () => {
  const accounts = Array.from({ length: 24 }, () => identity());
  const fixture = await startQueueFixture(accounts);
  const open = [];
  const join = async (base, account, name) => { const one = await device(base, account, name); open.push(one); return one; };
  try {
    const pairs = [];
    for (const account of accounts) pairs.push({ account, a: await join(fixture.bases[0], account, 'a'), b: await join(fixture.bases[1], account, 'b') });

    // more changes than one read of the stream holds
    for (let round = 0; round < 8; round++) for (const { a } of pairs) a.send(`add-${round}`, 'enqueue', { entry: { ...a.track, key: `pick-${round}` } });
    for (const { a, b } of pairs) {
      await until(() => a.results.size === 8, 'every change answered');
      assert.ok([...a.results.values()].every(outcome => outcome === 'applied'));
      await until(() => a.state.queue.length === 9 && b.state.revision === a.state.revision, 'the other machine catching up');
      assert.deepEqual(b.state, a.state, 'both machines show one queue');
    }
    console.log(`${pairs.length * 8} changes at once: every device on the other machine reached the newest state`);

    // a queue nobody here is in, then somebody arrives
    const [mover] = pairs;
    mover.b.ws.close();
    await until(() => mover.a.state.personal.devices.length === 1, 'the first machine hearing the second device leave');
    mover.a.send('alone', 'setRepeat', { repeat: 'all' });
    await until(() => mover.a.results.get('alone') === 'applied', 'a change nobody on the second machine hears');
    mover.b = await join(fixture.bases[1], mover.account, 'b');
    assert.equal(mover.b.state.personal.repeat, 'all', 'a device that comes back starts from the change it missed');
    mover.a.send('together', 'setRepeat', { repeat: 'one' });
    await until(() => mover.b.state.personal.repeat === 'one', 'the device that came back hearing the next change');
    console.log('a device that left and came back missed nothing');

    // the first machine dies with changes on their way
    for (const pair of pairs) pair.press = pair.a.send('last', 'enqueue', { entry: { ...pair.a.track, key: 'last' } });
    await until(() => pairs.some(({ a }) => a.results.has('last')), 'the first of the last changes');
    fixture.kill(0);
    await until(() => pairs.every(({ a }) => a.closed), 'the dead machine dropping its sockets');
    let kept = 0;
    for (const pair of pairs) {
      const confirmed = pair.a.results.get('last') === 'applied';
      pair.a = await join(fixture.bases[1], pair.account, 'a');
      const landed = pair.a.state.queue.some(entry => entry.key === 'last');
      if (confirmed) { assert.ok(landed, 'a confirmed change outlives the machine that took it'); kept++; }
      // the apps send a press again after a reconnect
      pair.a.ws.send(pair.press);
      await until(() => pair.a.results.has('last'), 'the resent change answered');
      assert.equal(pair.a.results.get('last'), landed ? 'duplicate' : 'applied');
      await until(() => pair.b.state.queue.filter(entry => entry.key === 'last').length === 1 && pair.b.state.revision === pair.a.state.revision, 'both devices agreeing after the move');
    }
    console.log(`machine killed mid-change: ${kept} of ${pairs.length} changes were confirmed and all of them held; the rest landed once when resent`);
    for (const { account, a } of pairs) await until(() => { const saved = fixture.record(account); return saved?.revision === a.state.revision; }, 'the saved copy reaching the newest state', 15_000);
    console.log('every queue reached PostgreSQL');
    assert.equal(open.reduce((sum, one) => sum + one.strangers, 0), 0, 'nobody is shown another account’s queue');
  } finally {
    for (const { ws } of open) ws.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    await fixture.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

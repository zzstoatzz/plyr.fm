// Two servers, one Redis: a station's count is the same whichever one answers, through moves, restarts and an outage.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const redisUrl = new URL(process.env.RADIO_TEST_REDIS_URL || 'redis://127.0.0.1:6380/0');
assert.equal(redisUrl.hostname, '127.0.0.1');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = (server, port = 0) => new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server.address().port)));

/** Redis as the servers see it, so the test can take it away without stopping the real one. */
function redisDoor() {
  const sockets = new Set();
  const server = net.createServer(socket => {
    const real = net.connect(Number(redisUrl.port), '127.0.0.1');
    for (const [from, to] of [[socket, real], [real, socket]]) { sockets.add(from); from.on('error', () => to.destroy()).on('close', () => { sockets.delete(from); to.destroy(); }).pipe(to); }
  });
  return { server, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

async function main() {
  let door = redisDoor();
  const doorPort = await listen(door.server);
  const env = { ...process.env, MODE: 'jams', INDEX_MODE: 'disabled', JAM_REDIS_URL: `redis://127.0.0.1:${doorPort}${redisUrl.pathname}`,
    TRACK_COLLECTION_NSID: 'fm.plyr.track', LIST_COLLECTION_NSID: 'fm.plyr.list', PROFILE_COLLECTION_NSID: 'fm.plyr.actor.profile', LIKE_COLLECTION_NSID: 'fm.plyr.like', CORS_ALLOWED_ORIGINS: 'https://plyr.fm' };
  for (const key of ['DATABASE_URL', 'WORKER_DATABASE_URL', 'FLY_APP_NAME', 'FLY_PROCESS_GROUP', 'JAM_TEST_MODE', 'JAM_TEST_PDS_ORIGIN', 'UPLOAD_BASE_URL', 'UPLOAD_CAPABILITY_SECRET']) delete env[key];
  const children = [];
  async function start() {
    const probe = http.createServer(), port = await listen(probe);
    await new Promise(resolve => probe.close(resolve));
    const child = spawn(path.resolve(__dirname, '../zig-out/bin/plyr-backend'), [], { env: { ...env, PORT: String(port) }, stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'] });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    for (let n = 0; n < 100; n++) {
      if (await fetch(`${base}/health`, { signal: AbortSignal.timeout(500) }).then(r => r.ok, () => false)) break;
      await pause(50);
      assert.ok(n < 99, 'server did not start');
    }
    const ask = (station, init) => fetch(`${base}/v1/radio/${station}/listeners`, { headers: { 'content-type': 'application/json', origin: 'https://plyr.fm' }, signal: AbortSignal.timeout(5000), ...init });
    return { child, ask,
      async heard(station) { const response = await ask(station); assert.equal(response.status, 200); return (await response.json()).count; },
      async beat(station, session) {
        const response = await ask(station, { method: 'POST', body: JSON.stringify({ session }) });
        assert.equal(response.status, 200);
        return (await response.json()).count;
      } };
  }
  try {
    let [a, b] = await Promise.all([start(), start()]);
    const both = async (station, expected, message) => { for (const server of [a, b]) assert.equal(await server.heard(station), expected, message); };
    await both('loved', 0, 'needs an empty Redis');

    const phone = randomUUID(), laptop = randomUUID();
    assert.equal(await a.beat('loved', phone), 1);
    assert.equal(await b.beat('loved', phone), 1, 'one player heard by two servers is one listener');
    assert.equal(await b.beat('loved', laptop), 2);
    await both('loved', 2);

    assert.equal(await b.beat('fresh', laptop), 1);
    await both('loved', 1, 'changing station moves a player at once');
    await a.beat('fresh', phone);
    await both('loved', 0);
    await both('fresh', 2);

    const crowd = Array.from({ length: 60 }, () => randomUUID());
    for (let n = 0; n < crowd.length; n += 4) await Promise.all(crowd.slice(n, n + 4).map((session, index) => (index % 2 ? a : b).beat('deep-cuts', session)));
    await both('deep-cuts', 60, 'beats to two servers at once all count');

    for (const body of ['junk', '{"session":"short"}', JSON.stringify({ session: '*'.repeat(36) })]) assert.equal((await a.ask('loved', { method: 'POST', body })).status, 400);
    assert.equal((await a.ask('jazz')).status, 404);

    a.child.kill();
    a = await start();
    await both('fresh', 2, 'a restart forgets nobody');

    door.close();
    assert.equal((await a.ask('fresh')).status, 503);
    assert.equal((await b.ask('fresh', { method: 'POST', body: JSON.stringify({ session: laptop }) })).status, 503);
    door = redisDoor();
    await listen(door.server, doorPort);
    await both('fresh', 2, 'counts are back as soon as Redis is');

    await pause(25_000);
    await a.beat('fresh', phone);
    await pause(21_000);
    await both('fresh', 1, 'whoever went quiet has lapsed, whoever kept beating has not');
    await both('deep-cuts', 0, 'and a station nobody plays is empty');
    console.log('two servers give one count: moves, restarts, an outage and lapsed listeners passed');
  } finally {
    for (const child of children) child.kill();
    door.close();
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

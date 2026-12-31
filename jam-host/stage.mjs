// The app as it is, with a made-up account on this machine's own account server and jams service, and a wire to press its
// buttons and hear its state. usage: node stage.mjs, inside a checkout of the app
import fs from 'node:fs';
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
fs.writeFileSync('apps/ios/rig-only.js', `
const real = globalThis.fetch;
const here = 'http://localhost:5299';
const rigged = /^https:\\/\\/(plc\\.directory|pds\\.fixture\\.test|jams\\.next\\.plyr\\.fm|api\\.plyr\\.fm)(\\/.*)$/;
globalThis.fetch = async (input, init) => {
  const address = String(input?.url ?? input), [, host, rest] = rigged.exec(address) ?? [];
  if (address.startsWith(here) || address.startsWith('file:') || address.startsWith('data:')) return real(input, init);
  if (!host) return new Response('{"records":[],"data":[],"cursor":null}', { status: 200, headers: { 'content-type': 'application/json' } });
  const moved = here + '/at/' + host + rest;
  if (!(input instanceof Request)) return real(moved, init);
  const method = init?.method ?? input.method;
  const body = init?.body ?? (['GET', 'HEAD'].includes(method) ? undefined : await input.clone().text());
  return real(moved, { method, headers: init?.headers ?? input.headers, body, signal: init?.signal ?? input.signal });
};
const Socket = globalThis.WebSocket;
globalThis.WebSocket = function (url, ...rest) { return new Socket(String(url).replace('wss://jams.next.plyr.fm', 'ws://localhost:5299'), ...rest); };
Object.assign(globalThis.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, prototype: Socket.prototype });
`);
edit('apps/ios/index.js', [["import './src/runtime-polyfills';", "import './rig-only';\nimport './src/runtime-polyfills';"]]);
edit('apps/ios/src/auth.ts', [["	const did = readLocal(ACTIVE_KEY);\n	if (!did) return clearAuth();\n	// Restoring", `	if (Date.now() > 0) {
		if (getAuth().did) return;
		const made = await (await fetch('http://localhost:5299/session')).json() as { did: \`did:\${string}:\${string}\`; token: string };
		setAuth(made.did, { handle: (path: string, init?: RequestInit) => fetch('https://pds.fixture.test' + path, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), authorization: 'Bearer ' + made.token } }) }, scopeFor(false));
		return;
	}
	const did = readLocal(ACTIVE_KEY);
	if (!did) return clearAuth();
	// Restoring`]]);
fs.writeFileSync('apps/ios/src/RigWire.tsx', `
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { router } from 'expo-router';
import { api } from './api-client';
import { getAuth } from './auth-state';
import { usePlayback, usePlaybackClock } from './playback';
import { startJam } from './jam/session';
import { playerSheet } from './player-sheet';
const problems: string[] = [];
export function RigWire() {
  const player = usePlayback(), clock = usePlaybackClock();
  const now = useRef({ player, clock }); now.current = { player, clock };
  useEffect(() => {
    let stopped = false;
    const run = async (said: any) => {
      const { player, clock } = now.current;
      if (said.do === 'play') { const tracks = await Promise.all(said.ids.map((id: string) => api.track(id))); player.play(tracks[0], tracks); }
      if (said.do === 'jam') { await startJam(player, clock, said.key, { open: true }); router.push(('/jam/' + encodeURIComponent(getAuth().did + '~' + said.key)) as never); }
      if (said.do === 'open') router.push(said.path);
      if (said.do === 'pause') player.setPlaying(false);
      if (said.do === 'seek') player.seek(said.to);
      if (said.do === 'next') player.next();
      if (said.do === 'expand') playerSheet.expand?.();
      if (said.do === 'leave') player.leaveJam();
    };
    void (async () => {
      while (!stopped) {
        const { player, clock } = now.current, jam = player.jam;
        const state = { at: Date.now(), did: getAuth().did, app: AppState.currentState, title: player.current?.metadata.title, playing: player.isPlaying(), position: clock.get(), error: player.error,
          jam: jam && { key: jam.key, phase: jam.phase, error: jam.error, people: jam.here?.count, index: jam.state?.index, playing: jam.state?.playing, occurrence: jam.state?.occurrence, from: jam.state?.positionMs, since: jam.state?.updatedAtMs }, problems: problems.splice(0) };
        try {
          const answer = await fetch('http://localhost:5299/app', { method: 'POST', body: JSON.stringify(state) });
          for (const said of await answer.json()) await run(said).catch(error => { problems.push(said.do + ': ' + String(error?.message ?? error)); });
        } catch { /* the wire is only this machine's */ }
        await new Promise(done => setTimeout(done, 400));
      }
    })();
    return () => { stopped = true; };
  }, []);
  return null;
}
`);
edit('apps/ios/app/_layout.tsx', [['        <JamArrivals navigate={router.navigate} />', '        <JamArrivals navigate={router.navigate} />\n        <RigWire />'], ["import { JamArrivals, JamWatchHost }", "import { RigWire } from '../src/RigWire';\nimport { JamArrivals, JamWatchHost }"]]);

// signed in as a made-up host, with a jams service that lives in the app. for pictures, never for main
import fs from 'node:fs';
const edit = (file, pairs) => { let text = fs.readFileSync(file, 'utf8'); for (const [from, to] of pairs) { if (text.split(from).length !== 2) throw Error(file + ': ' + from); text = text.replace(from, () => to); } fs.writeFileSync(file, text); };
const ios = 'apps/ios/', room = ios + 'app/(main)/(home,search,library,publish,you)/jam/[room].tsx';
fs.writeFileSync(ios + 'src/stage.ts', `
import { useAuth as real } from './auth-state';
export const ME = 'did:plc:madeuphostmadeuphostmade' as const;
export function useAuth() { return { ...real(), ready: true, did: ME, jamSpace: true, jamRecords: true } as ReturnType<typeof real>; }
let state: any;
export const begin = (initial: any) => { state = { epoch: 'e', occurrence: 1, revision: 1, index: 0, playing: true, positionMs: 0, ...initial, updatedAtMs: Date.now() }; return { ticket: '', websocketUrl: 'ws://made-up' }; };
export function madeUp(): any {
  const say = (message: unknown) => wire.onmessage?.({ data: JSON.stringify(message) });
  const wire: any = { readyState: 1, close() {}, send(value: string) { const said = JSON.parse(value); if (said.type === 'ping') setTimeout(() => say({ type: 'pong', id: said.id, serverTimeMs: Date.now() }), 40); } };
  setTimeout(() => { wire.onopen?.({}); say({ type: 'state', serverTimeMs: Date.now(), state }); say({ type: 'people', people: [ME], count: 1, look: 'faces' }); }, 300);
  return wire;
}
export const slowly = () => new Promise(done => setTimeout(done, 2500));
`);
for (const [file, line, own] of [['src/jam/JamPanel.tsx', "import { login, signInCancelled, useAuth } from '../auth';", "import { login, signInCancelled } from '../auth';\nimport { useAuth } from '../stage';"],
  ['src/jam/JamSheet.tsx', "import { useAuth } from '../auth';", "import { useAuth } from '../stage';"],
  ['src/jam/JamArrivals.tsx', "import { useAuth } from '../auth';", "import { useAuth } from '../stage';"],
  ['src/jam/JamLive.tsx', "import { signInCancelled, useAuth } from '../auth';", "import { signInCancelled } from '../auth';\nimport { useAuth } from '../stage';"],
  ['src/QueueContent.tsx', "import { useAuth } from './auth';", "import { useAuth } from './stage';"],
  ['src/PlayerBar.tsx', "import { useAuth } from './auth';", "import { useAuth } from './stage';"]]) edit(ios + file, [[line, own]]);
edit(room, [["import { login, useAuth } from '../../../../src/auth';", "import { login } from '../../../../src/auth';\nimport { useAuth } from '../../../../src/stage';"]]);
edit(ios + 'src/use-jam-playback.ts', [["import { openCoordinatorSocket } from './coordinator-origin';", "import { madeUp } from './stage';"], ['socket: openCoordinatorSocket', 'socket: madeUp']]);
edit(ios + 'src/jam/session.ts', [
  ["import { updateApp } from '../update-app';", "import { updateApp } from '../update-app';\nimport { ME, begin, slowly } from '../stage';"],
  ["  const { did, agent } = getAuth();\n  if (!did || !agent) throw new PlainError('sign in to start a jam.');\n  return { did, check() { if (getAuth().agent !== agent) throw new PlainError('account changed. try again.'); } };", "  return { did: ME as Did, check() {} };"],
  ['  await openJamSpace(spaceFor(room), seed, { open, guest: guest?.did, check });', '  void openJamSpace; await slowly();'],
  ['admit: named => { check(); return joinJam(getAuth(), did, key, () => named(now), coordinatorHeaders); }', 'admit: async named => { check(); return begin(named(now)); }'],
  ['  await spaceFor(room).invite(guest.did);', '  await slowly();'],
  ['  await spaceFor(room).setOpen(open);', '  await slowly();'],
]);

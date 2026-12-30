// a made-up listener: signed in inside the app only. their account is a few records in memory, and every request that
// would name them, or change anything, is answered here instead of leaving the phone
import fs from 'node:fs';
fs.writeFileSync('apps/ios/src/made-up.ts', `
export const ME = 'did:plc:madeuplistenermadeuplist' as const;
const CID = 'bafyreict7licbp2awibeuzpimalyqr6m3f7uso3dn5mtrqtwhhjioajxem';
const json = (body: any, status = 200): any => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const LIST = 'at://' + ME + '/fm.plyr.list/3n5tgggst2s2l';
const records = new Map<string, any>([[LIST, { $type: 'fm.plyr.list', name: 'made up mix', listType: 'playlist', items: [], createdAt: '2026-12-29T19:50:05.823Z' }]]);
let made = 0;
export const agent = { async handle(path: string, init: any = {}): Promise<any> {
  const url = new URL(path, 'https://made.up'), name = url.pathname.split('/').pop()!, q = url.searchParams;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? JSON.parse(await new Response(init.body).text()) : {};
  const at = (from: any) => 'at://' + ME + '/' + from.collection + '/' + from.rkey;
  if (name === 'com.atproto.server.getServiceAuth') return json({ token: 'made-up' });
  if (name === 'com.atproto.repo.getRecord') {
    const uri = at(Object.fromEntries(q)); const value = records.get(uri);
    return value ? json({ uri, cid: CID, value }) : json({ error: 'RecordNotFound', message: 'none' }, 400);
  }
  if (name === 'com.atproto.repo.listRecords') return json({ records: [...records].filter(([uri]) => uri.split('/')[3] === q.get('collection')).map(([uri, value]) => ({ uri, cid: CID, value })) });
  if (name === 'com.atproto.repo.createRecord' || name === 'com.atproto.repo.putRecord') { const uri = at({ ...body, rkey: body.rkey ?? 'made' + ++made }); records.set(uri, body.record); return json({ uri, cid: CID }); }
  if (name === 'com.atproto.repo.deleteRecord') { records.delete(at(body)); return json({}); }
  return json({ error: 'MethodNotImplemented', message: name }, 501);
} };
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = decodeURIComponent(typeof input === 'string' ? input : input.url ?? String(input)), method = (init?.method ?? input?.method ?? 'GET').toUpperCase();
  if (url.includes('jams.')) return url.endsWith('/v1/terms') ? json({ current: '2026-12-17', accepted: '2026-12-17' }) : json({ error: 'made up' }, 404);
  if (url.includes('awaitRecord')) return json({ uri: new URL(url).searchParams.get('uri'), status: 'indexed', cid: CID });
  if (url.includes('listPlaylists') && url.includes(ME)) return json({ object: 'list', has_more: false, next_cursor: null, data: [{ object: 'playlist', id: 'pls_madeuplistenermadeuplist.3n5tgggst2s2l', record: { uri: LIST, cid: CID, collection: 'fm.plyr.list', rkey: '3n5tgggst2s2l' }, metadata: { name: 'made up mix', cover_blob_cid: null, created_at: '2026-12-29T19:50:05.823Z', updated_at: null }, owner: { did: ME, profile: null }, metrics: { member_count: 0, available_count: 0, total_plays: 0 }, media: { artwork: null } }] });
  if (url.includes(ME) || method !== 'GET') return json({ error: 'NotFound', message: 'made up' }, 404);
  return real(input, init);
}) as any;
const Socket = globalThis.WebSocket;
globalThis.WebSocket = new Proxy(Socket, { construct() { throw new Error('off in tests'); } });
`);
const edit = (file, from, to) => { const text = fs.readFileSync(file, 'utf8'); if (text.split(from).length !== 2) throw Error(file + ': ' + from); fs.writeFileSync(file, text.replace(from, () => to)); };
edit('apps/ios/index.js', "import './src/runtime-polyfills';\n", "import './src/runtime-polyfills';\nimport './src/made-up';\n");
edit('apps/ios/src/auth.ts', 'async function restoreActive() {\n', "async function restoreActive() {\n\treturn setAuth(ME, agent, GRANULAR_SCOPE_PARTS.join(' '));\n");
edit('apps/ios/src/auth.ts', "import { PlainError } from", "import { ME, agent } from './made-up';\nimport { PlainError } from");

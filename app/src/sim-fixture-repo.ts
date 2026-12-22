// simulator only, never merged: reads a public repo, keeps every write in memory
import type { createApi, ListDetail } from '@plyr/next-core/api';
import { playlistIdFromUri } from '@plyr/next-core/api';
export const DID = 'did:plc:xbtmt2zjwlrfegqvch7fboei' as const;
const PLC = 'https://plc.directory/' + DID;
let pds: Promise<string> | undefined;
const host = () => pds ??= fetch(PLC).then(r => r.json()).then(doc => doc.service.find((s: { id: string }) => s.id === '#atproto_pds').serviceEndpoint);
const records = new Map<string, { uri: string; cid: string; value: any } | null>();
let n = 0;
const cid = () => { const a = 'abcdefghijklmnopqrstuvwxyz234567'; let x = ++n, out = ''; for (let i = 0; i < 51; i++) { out += a[(x + i * 7) % 32]; } return 'bafyrei' + out + 'a'; };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
export async function handle(path: string, init?: RequestInit): Promise<Response> {
  const url = new URL(path, 'https://x.test');
  const method = url.pathname.replace('/xrpc/', '');
  const get = (init?.method ?? 'GET').toUpperCase() === 'GET';
  console.log('FIXTURE', init?.method ?? 'GET', method);
  if (get && method === 'com.atproto.repo.getRecord') {
    const uri = `at://${DID}/${url.searchParams.get('collection')}/${url.searchParams.get('rkey')}`;
    if (records.has(uri)) { const found = records.get(uri); return found ? json(found) : json({ error: 'RecordNotFound', message: 'gone' }, 400); }
  }
  if (get && method.startsWith('com.atproto.repo.')) return fetch(await host() + url.pathname + url.search);
  if (!get) {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body ? JSON.parse(await new Response(init.body).text()) : {};
    if (method === 'com.atproto.repo.createRecord' || method === 'com.atproto.repo.putRecord') {
      const uri = `at://${DID}/${body.collection}/${body.rkey ?? 'fixture' + ++n}`;
      const record = { uri, cid: cid(), value: body.record };
      records.set(uri, record);
      return json({ uri, cid: record.cid, validationStatus: 'valid', commit: { cid: cid(), rev: '3l' + n } });
    }
    if (method === 'com.atproto.repo.deleteRecord') { records.set(`at://${DID}/${body.collection}/${body.rkey}`, null); return json({}); }
  }
  return json({ error: 'MethodNotImplemented', message: 'simulator fixture' }, 501);
}
export function fixtureApi<T extends ReturnType<typeof createApi>>(api: T): T {
  return { ...api,
    awaitRecord: async () => { await new Promise(r => setTimeout(r, 900)); return 'indexed' as const; },
    playlist: async (id: string) => {
      const made = [...records.values()].find(item => item && playlistIdFromUri(item.uri) === id);
      if (!made) return api.playlist(id);
      const uris: string[] = made.value.items.map((item: any) => item.subject.uri);
      const tracks = uris.length ? (await api.resolveTracks(uris)).data : [];
      const artist = await api.artist(DID);
      return { object: 'playlist', id, owner: { did: DID, profile: { did: DID, handle: 'zzstoatzz.io', display_name: artist.display_name ?? 'nate', avatar_url: artist.avatar_url ?? null } },
        record: { uri: made.uri, cid: made.cid, rkey: made.uri.split('/').pop() }, metadata: { name: made.value.name, created_at: made.value.createdAt },
        metrics: { member_count: uris.length, available_count: uris.length, total_plays: 0 },
        members: uris.map((uri, position) => { const track = tracks.find((t: any) => t.record.uri === uri); return { position, subject: made.value.items[position].subject, availability: track ? 'available' : 'unavailable', track }; }) } as unknown as ListDetail;
    } } as T;
}

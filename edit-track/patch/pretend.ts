// test only: a made-up account on a made-up account server that lives in this file, with one made-up track whose audio plyr.fm stores and whose downloads are off. it writes nothing outside the phone.
import { File as LocalFile, Paths } from 'expo-file-system';

export const DID = 'did:plc:pretendpretendpretend22' as const;
const RKEY = '3mversions222', URI = `at://${DID}/fm.plyr.track/${RKEY}`;
// a public song, so there is something real to play and to download
const SONG = 'at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3mh5f3fvpeq22';
const API = 'https://api.plyr.fm/xrpc/fm.plyr.unspecced.';
const lines: string[] = [];
export function note(line: string) {
  lines.push(line);
  try { new LocalFile(Paths.document, 'asked.txt').write(lines.join('\n') + '\n'); } catch {}
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const kept = (n: number) => `https://media.plyr.fm/media/${'0'.repeat(64)}/01234567-89ab-4def-8123-456789abcde${n}`;
const blob = { $type: 'blob', ref: { $link: 'bafkreiegehiwbazkkpp5nucenajtdjwinxrrnz7ukawpqnudbr47f44zhq' }, mimeType: 'audio/mpeg', size: 1 };

let rev = 1;
let record: Record<string, unknown> = { $type: 'fm.plyr.track', title: 'late recording', artist: 'tester', fileType: 'flac', audioUrl: 'https://api.plyr.fm/audio/4bea85b132529ca3', downloadPolicy: 'off', duration: 830, createdAt: '2026-12-28T04:22:00Z' };
const versions = [
  { id: 4, since: Date.UTC(2026, 11, 29, 6, 25), audioUrl: kept(4), fileType: 'flac', contentType: 'audio/flac', sizeBytes: 138081176, durationSeconds: 830 },
  { id: 3, since: Date.UTC(2026, 11, 29, 5, 5), audioUrl: kept(3), fileType: 'flac', contentType: 'audio/flac', sizeBytes: 133741914, durationSeconds: 829 },
  { id: 2, since: Date.UTC(2026, 11, 28, 5, 5), audioUrl: kept(2), fileType: 'flac', contentType: 'audio/flac', sizeBytes: 133741914, durationSeconds: 831 },
  { id: 1, since: Date.UTC(2025, 5, 2, 18, 0), blobCid: blob.ref.$link, fileType: 'mp3', contentType: 'audio/mpeg', sizeBytes: 1500000, durationSeconds: 63 }
];

export const agent = {
  async handle(target: string, init?: RequestInit): Promise<Response> {
    const url = new URL(target, 'https://pretend.invalid'), method = (init?.method ?? 'GET').toUpperCase(), name = url.pathname.replace('/xrpc/', '');
    if (name === 'com.atproto.server.describeServer') return json({ did: 'did:web:pretend.invalid', availableUserDomains: [], blobUploadLimit: 100_000_000 });
    if (name === 'com.atproto.server.getServiceAuth') return json({ token: 'pretend' });
    if (name === 'com.atproto.repo.getRecord' && url.searchParams.get('rkey') === RKEY) return json({ uri: URI, cid: `bafy${rev}`, value: record });
    if (name === 'com.atproto.repo.listRecords') return json({ records: [] });
    if (name === 'com.atproto.repo.uploadBlob') {
      const body = init?.body as unknown as { size?: number; byteLength?: number } | undefined;
      note(`account server got a file (${body?.size ?? body?.byteLength ?? 'size unknown'})`);
      return json({ blob });
    }
    if (name === 'com.atproto.repo.putRecord') {
      const input = JSON.parse(String(init?.body));
      if (input.rkey !== RKEY) { note(`refused a write to ${input.collection}`); return json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400); }
      if (input.record.audioUrl === kept(3)) { note('refused version 3'); return json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400); }
      record = input.record; rev += 1;
      note(`saved: ${record.title} | ${record.audioUrl ? `kept ${String(record.audioUrl).slice(-1)}` : record.audioBlob ? 'blob' : 'NO AUDIO'} | ${record.duration} | downloads ${record.downloadPolicy}`);
      return json({ uri: URI, cid: `bafy${rev}` });
    }
    if (method === 'GET') return json({ error: 'RecordNotFound', message: 'not found' }, 400);
    note(`refused: ${name}`);
    return json({ error: 'InvalidRequest', message: 'pretend server stops here' }, 400);
  }
};

const real = globalThis.fetch;
const song = async (name: string) => (await real(`${API}${name}?uri=${encodeURIComponent(SONG)}`)).json();
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
  if (url === `https://plc.directory/${DID}`) return json({ '@context': ['https://www.w3.org/ns/did/v1'], id: DID, alsoKnownAs: ['at://tester.example.com'], verificationMethod: [], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pretend.invalid' }] });
  if (url.endsWith('/v1/tracks/versions')) {
    const at = (await song('getPlayback')).availability.delivery.url as string;
    return json({ usedBytes: 267483828, roomBytes: 10 * 1024 ** 3, versions: versions.map(it => ({ ...it, url: at, current: record.audioUrl ? it.audioUrl === record.audioUrl : !it.audioUrl })) });
  }
  if (url.startsWith(API) && decodeURIComponent(url).includes(DID)) {
    if (url.startsWith(`${API}getTrack?`)) {
      const one = await song('getTrack');
      return json({ ...one, id: `trk_${btoa(URI).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}`, record: { ...one.record, uri: URI, rkey: RKEY, cid: `bafy${rev}` },
        metadata: { ...one.metadata, title: record.title, duration_seconds: record.duration }, artist: { ...one.artist, did: DID, handle: 'tester.example.com' } });
    }
    if (url.startsWith(`${API}getPlayback?`)) {
      const one = await song('getPlayback');
      return json({ ...one, track_id: `trk_${btoa(URI).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')}`, record: { ...one.record, uri: URI, cid: `bafy${rev}` } });
    }
    if (url.startsWith(`${API}awaitRecord?`)) return json({ uri: URI, status: 'indexed', cid: `bafy${rev}` });
  }
  if (/^https?:/.test(url) && method !== 'GET' && method !== 'HEAD') { note(`blocked: ${method} ${url.split('?')[0]}`); throw new TypeError('off in tests'); }
  return real(input, init);
}) as typeof fetch;

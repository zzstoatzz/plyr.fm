import assert from 'node:assert/strict';
import test from 'node:test';
import { pointAtVersion, readTrackVersions, versionFile, type TrackVersion } from '../src/publishing/track-versions.ts';
import { pointedTrackAudio } from '../src/publishing/track-audio.ts';

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const uri = `at://${did}/fm.plyr.track/3m`;
const config = { UPLOAD_AUTHORIZE_METHOD: 'fm.plyr.upload.authorize', UPLOAD_COORDINATOR_URL: 'https://jams.example', UPLOAD_SERVICE_AUDIENCE: 'did:web:jams.example' };
type Agent = Parameters<typeof readTrackVersions>[1];
const agent = (answer: (path: string, init?: RequestInit) => Response) => ({ handle: async (path: string, init?: RequestInit) => answer(path, init) }) as unknown as Agent;

async function asked(answer: Response) {
  const real = globalThis.fetch, bodies: unknown[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return answer; }) as typeof fetch;
  try { return { result: await readTrackVersions(config, agent(() => Response.json({ token: 'signed' })), uri), bodies }; }
  finally { globalThis.fetch = real; }
}

test('versions come newest first and are numbered from the oldest', async () => {
  const { result, bodies } = await asked(Response.json({ usedBytes: 5, roomBytes: 100, versions: [
    { id: 9, current: true, since: 2, url: 'https://audio.example/v1/versions/b', audioUrl: null, blobCid: 'bafk', contentType: 'audio/mpeg', fileType: 'mp3', durationSeconds: 60, sizeBytes: 4 },
    // replaced before plyr.fm kept what the record said: the worker only knew what kind of file it is
    { id: 4, current: false, since: null, url: 'https://audio.example/v1/versions/a', audioUrl: 'https://media.plyr.fm/media/x/y', blobCid: null, contentType: 'audio/x-flac', fileType: null, durationSeconds: null, sizeBytes: 5 }
  ] }));
  assert.deepEqual(bodies, [{ serviceToken: 'signed', recordUri: uri }]);
  assert.deepEqual(result.versions.map(it => [it.number, it.current, it.fileType]), [[2, true, 'mp3'], [1, false, 'flac']]);
  assert.deepEqual([result.usedBytes, result.roomBytes], [5, 100]);
});

test('an answer that names a page to open instead of audio is refused', async () => {
  await assert.rejects(asked(Response.json({ versions: [{ id: 1, url: 'javascript:alert(1)' }] })));
  await assert.rejects(asked(new Response('{}', { status: 403 })), /earlier versions/);
});

const held: TrackVersion = { id: 1, number: 1, current: false, url: 'https://audio.example/v1/versions/a', audioUrl: 'https://media.plyr.fm/media/x/y', blobCid: 'bafk', contentType: 'audio/flac', fileType: 'flac', durationSeconds: 18000, sizeBytes: 90 };

test('audio plyr.fm holds goes back by its address, its original too while the PDS has it', async () => {
  const paths: string[] = [];
  const on = await pointAtVersion(held, agent((path, init) => { paths.push(`${init?.method} ${path}`); return new Response(null); }), did);
  assert.match(paths[0], /^HEAD \/xrpc\/com\.atproto\.sync\.getBlob\?/);
  const before = { title: 't', audioUrl: 'https://media.plyr.fm/media/x/z', audioBlob: { old: true }, fileType: 'mp3', duration: 1, tags: ['kept'] };
  assert.deepEqual(pointedTrackAudio(before, on!), { title: 't', tags: ['kept'], downloadPolicy: 'open', audioUrl: held.audioUrl, fileType: 'flac', duration: 18000,
    audioBlob: { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'audio/flac', size: 90 } });
  for (const answer of [() => new Response(null, { status: 404 }), () => { throw new Error('offline'); }]) {
    const gone = pointedTrackAudio(before, (await pointAtVersion(held, agent(answer), did))!);
    assert.equal('audioBlob' in gone, false, 'a blob the PDS dropped is not named');
    assert.equal(gone.audioUrl, held.audioUrl);
  }
});

test('audio that was a blob comes back as a file to upload', async () => {
  const blob = { ...held, audioUrl: undefined };
  assert.equal(await pointAtVersion(blob, agent(() => assert.fail('nothing to ask')), did), undefined);
  const file = await versionFile(blob, 'a/b', (async () => new Response(new Uint8Array([1, 2]))) as typeof fetch);
  assert.deepEqual([file.name, file.type, file.bytes.byteLength], ['a-b.flac', 'audio/flac', 2]);
  await assert.rejects(versionFile(blob, 'x', (async () => new Response(null, { status: 403 })) as typeof fetch), /read that version/);
});

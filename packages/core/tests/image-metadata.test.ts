import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { agentTrackMoves } from '../src/access/move-agent.ts';
import { createAuthConfig } from '../src/auth-config.ts';
import { pictureOnly } from '../src/publishing/image-metadata.ts';
import { imageUpload } from '../src/publishing/image-upload.ts';

// the plain and clean files were checked pixel by pixel, frame by frame, against the picked ones when they were made
const read = (name: string) => new Uint8Array(readFileSync(new URL(`fixtures/images/${name}`, import.meta.url)));
const names = readdirSync(new URL('fixtures/images', import.meta.url)).filter(name => name.includes('.'));
const holds = (bytes: Uint8Array, words: string) => Buffer.from(bytes).includes(words);

for (const name of names) test(`${name} keeps only what draws it`, () => {
  const clean = pictureOnly(read(name));
  assert.deepEqual(clean, read(`clean/${name}`));
  assert.deepEqual(pictureOnly(clean!), clean, 'a second pass changes nothing');
  for (const words of ['Made Up', 'made up', 'GPS', 'xmpmeta', '2001:02:03', 'after the end']) assert.ok(!holds(clean!, words), words);
  if (name.startsWith('plain')) assert.deepEqual(clean, read(name));
});

test('rotation and color stay with the picture', () => {
  for (const name of ['photo.jpg', 'photo.webp', 'shot.png']) {
    const clean = pictureOnly(read(name))!, at = Buffer.from(clean).indexOf(Buffer.from('MM\0*', 'latin1'));
    assert.equal(clean[at + 19], { 'photo.jpg': 6, 'photo.webp': 8, 'shot.png': 3 }[name], name);
  }
  assert.ok(holds(pictureOnly(read('photo.jpg'))!, 'ICC_PROFILE'));
  assert.ok(holds(pictureOnly(read('adobe-rgb.jpg'))!, 'R03'));
});

test('a file that ends early is still an image or a refusal, never a hang', () => {
  for (const name of names) for (let end = 0; end < read(name).length; end += 7) pictureOnly(read(name).subarray(0, end));
  assert.equal(pictureOnly(new TextEncoder().encode('not an image')), undefined);
  assert.throws(() => imageUpload(new ArrayBuffer(8)), /couldn't read that image/);
});

test('a cover brought along when a track moves is the picture alone', async t => {
  const sent: Uint8Array[] = [];
  t.mock.method(globalThis, 'fetch', async () => new Response(read('photo.jpg'), { headers: { 'content-type': 'image/jpeg' } }));
  const did = 'did:plc:fixture', config = createAuthConfig();
  const value = { $type: config.NSID.track, title: 'song', artist: 'me', imageUrl: 'https://images.fixture/cover.jpg', fileType: 'mp3', createdAt: '2026-12-16T00:00:00Z',
    audioBlob: { $type: 'blob', ref: { $link: 'bafkaudio' }, mimeType: 'audio/mpeg', size: 1 } };
  const agent = { async handle(path: string, init: { body?: unknown }) {
    if (path.includes('uploadBlob')) {
      sent.push(new Uint8Array(init.body as ArrayBuffer));
      return Response.json({ blob: { $type: 'blob', ref: { $link: 'bafkcover' }, mimeType: 'image/jpeg', size: 1 } });
    }
    if (path.includes('space.getRecord')) return Response.json({ value });
    if (path.includes('repo.getRecord')) return Response.json({ uri: `at://${did}/${config.NSID.track}/one`, cid: 'bafyone', value });
    if (path.includes('space.getSpace')) return Response.json({ policy: { $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false } });
    return Response.json({ uri: 'at://x', cid: 'bafytwo', members: [], records: [] });
  } };
  await agentTrackMoves(config, agent as never, did).move('one', 'everyone', 'only-you');
  assert.deepEqual(sent, [read('clean/photo.jpg')]);
});

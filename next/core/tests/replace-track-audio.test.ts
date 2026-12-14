import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackEditor } from '../src/publishing/track-pds.ts';
import { assertPublicUploadRecord } from '../src/publishing/upload-model.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:fixture';
const uri = `at://${did}/fm.plyr.track/3track`;

function editor(revisions: Record<string, unknown>[], refuseFirst: boolean) {
  let cid = 0, refused = !refuseFirst;
  const written: Record<string, unknown>[] = [];
  const rpc = {
    get: async () => ({ ok: true, data: { uri, cid: `bafy${cid}`, value: revisions[Math.min(cid, revisions.length - 1)] } }),
    post: async (_method: string, { input }: { input: { record: Record<string, unknown>; swapRecord: string } }) => {
      if (!refused) { refused = true; cid++; return { ok: false, status: 400, data: { error: 'InvalidSwap', message: 'Record was at bafy1' } }; }
      assert.equal(input.swapRecord, `bafy${cid}`, 'each try swaps against the revision it read');
      written.push(input.record);
      return { ok: true, data: { uri, cid: 'bafynew' } };
    },
  } as unknown as RepoRpc;
  const tracks = trackEditor({
    session: () => ({ rpc, did }), assertSession: () => {}, trackCollection: 'fm.plyr.track',
    readPublicTrack: (async () => ({ record: { uri }, artist: { did }, access: { visibility: 'public' } })) as never,
    ownedRkey: () => '3track', uploadArtwork: async () => ({ imageBlob: {}, imageUrl: '' }), settle: async () => 'indexed',
  });
  return { tracks, written };
}

test('new audio from plyr.fm storage lands on the latest revision, keeping a title edited meanwhile', async () => {
  const old = { $type: 'fm.plyr.track', title: 'song', audioBlob: { ref: 'old' }, fileType: 'mp3', duration: 10 };
  const { tracks, written } = editor([old, { ...old, title: 'song (renamed)' }], true);
  const original = { $type: 'blob', ref: { $link: 'flac' }, mimeType: 'audio/flac', size: 1 };
  assert.equal(await tracks.replaceTrackAudio(uri, { audioUrl: 'https://audio.invalid/media/x', original, fileType: 'mp3', duration: 61.4 }), 'indexed');
  assert.deepEqual(written, [{ $type: 'fm.plyr.track', title: 'song (renamed)', audioUrl: 'https://audio.invalid/media/x', downloadPolicy: 'open', audioBlob: original, fileType: 'mp3', duration: 61 }]);
  // what the audio service checks before it serves the copy: an open, public record naming it
  assertPublicUploadRecord(written[0]);
});

test('new audio as a PDS blob drops a storage copy the track pointed at before', async () => {
  const old = { $type: 'fm.plyr.track', title: 'song', audioUrl: 'https://audio.invalid/media/old', fileType: 'mp3' };
  const { tracks, written } = editor([old], false);
  const blob = { $type: 'blob', ref: { $link: 'new' }, mimeType: 'audio/mpeg', size: 1 };
  await tracks.replaceTrackAudio(uri, { blob, file: { name: 'take2.mp3', type: 'audio/mpeg', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }, fileType: 'mp3' });
  assert.equal(written[0].audioUrl, undefined);
  assert.deepEqual(written[0].audioBlob, blob);
});

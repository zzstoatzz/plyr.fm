import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitLabel, pdsAudioLimit, refusedAsTooBig } from '../src/publishing/pds-limit.ts';
import { RepoResponseError, type RepoRpc } from '../src/publishing/repo-rpc.ts';
import { MAX_AUDIO_BYTES } from '../src/publishing/track-audio.ts';

function host(answers: unknown[]) {
  let asked = 0;
  return { rpc: { get: async () => answers[Math.min(asked++, answers.length - 1)] } as unknown as RepoRpc, asked: () => asked };
}

test("the PDS's own limit counts up to what a track record may hold", async () => {
  for (const [advertised, limit] of [[100_000_000, 100_000_000], [5_242_880, 5_242_880], [314_572_800, MAX_AUDIO_BYTES], [undefined, MAX_AUDIO_BYTES], [0, MAX_AUDIO_BYTES], ['big', MAX_AUDIO_BYTES]] as const)
    assert.equal(await pdsAudioLimit(host([{ ok: true, data: { blobUploadLimit: advertised } }]).rpc), limit);
});

test('it is asked once per session, and again after it could not answer', async () => {
  const known = host([{ ok: true, data: { blobUploadLimit: 7 } }]);
  await Promise.all([pdsAudioLimit(known.rpc), pdsAudioLimit(known.rpc)]);
  assert.equal(known.asked(), 1);
  const down = host([{ ok: false, status: 502, data: { error: 'BadGateway' } }, { ok: true, data: { blobUploadLimit: 7 } }]);
  assert.equal(await pdsAudioLimit(down.rpc), MAX_AUDIO_BYTES);
  assert.equal(await pdsAudioLimit(down.rpc), 7);
});

test('limits read as whole megabytes', () => {
  assert.deepEqual([MAX_AUDIO_BYTES, 100_000_000, 5_242_880, 10].map(limitLabel), ['100 MB', '100 MB', '5 MB', '1 MB']);
});

test('only a refusal for size counts as too big', () => {
  const refusal = (status: number, error: string) => refusedAsTooBig(new RepoResponseError({ ok: false, status, data: { error } }));
  assert.ok(refusal(413, 'InvalidRequest') && refusal(400, 'BlobTooLarge'));
  assert.ok(!refusal(400, 'InvalidRequest') && !refusal(500, 'InternalServerError') && !refusedAsTooBig(new TypeError('Failed to fetch')));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickAlone } from '../src/access/audience.ts';
import { createTrackMoves, privateRecordFrom, rulesPlan, type MovePorts } from '../src/access/move.ts';
import type { Policy, Rule } from '../src/access/policy.ts';
import { choiceChanged, choiceDownloads, settleMove, trackChoice } from '../src/access/track-choice.ts';
import { downloadsFor } from '../src/publishing/upload-access.ts';

const DID = 'did:plc:artist';
const config = { NSID: { track: 'fm.plyr.track' }, AUDIO_SPACE_TYPE: 'fm.plyr.audio', SPACE_MANAGING_APP: 'did:web:plyr.fm#space', PRIVATE_SPACE_TYPE: 'fm.plyr.privateMedia' };
const PRIVATE = `at://${DID}/space/fm.plyr.privateMedia/self`;
const MANAGED = `at://${DID}/space/fm.plyr.audio/r1`;
const blob = { $type: 'blob', ref: { $link: 'bafkaudio' }, mimeType: 'audio/mpeg', size: 10 };
const open = { $type: 'fm.plyr.track', title: 'song', artist: 'me', createdAt: '2026-11-29T00:00:00Z', audioBlob: blob, fileType: 'mp3', visibility: 'unlisted' };

function fakePds(initial: { public?: Record<string, unknown>; spaces?: Record<string, Record<string, unknown>>; policies?: Policy[] }) {
  const state = {
    public: initial.public as Record<string, unknown> | undefined,
    spaces: new Map<string, { policy: unknown; records: Map<string, Record<string, unknown>> }>(),
    policies: [...(initial.policies ?? [])],
    log: [] as string[],
    lostBlobs: false,
  };
  for (const [space, records] of Object.entries(initial.spaces ?? {})) {
    state.spaces.set(space, { policy: space === PRIVATE ? { $type: 'com.atproto.memberspace.policy', publicRead: false } : { $type: 'com.atproto.managedspace.policy', managingApp: config.SPACE_MANAGING_APP }, records: new Map(Object.entries(records)) });
  }
  const fail = (name: string) => Object.assign(new Error(name), { code: name });
  const ports: MovePorts = {
    did: DID,
    async getPublic() { return state.public ? { cid: 'cid', value: state.public } : undefined; },
    async createPublic(_rkey, record) { if (state.public) throw fail('RecordAlreadyExists'); state.public = record; state.log.push('createPublic'); return 'cid-new'; },
    async putPublic(_rkey, record) { state.public = record; state.log.push('putPublic'); return 'cid-new'; },
    async deletePublic() { state.public = undefined; state.log.push('deletePublic'); },
    async space(method, params, body) {
      const input = { ...params, ...(body as Record<string, unknown>) } as Record<string, any>;
      const space = input.space ?? `at://${DID}/space/${input.spaceType}/${input.skey}`;
      const found = state.spaces.get(space);
      if (method.endsWith('createSpace')) { if (found) throw fail('SpaceAlreadyExists'); state.spaces.set(space, { policy: input.policy, records: new Map() }); return {}; }
      if (!found) throw fail('SpaceNotFound');
      if (method.endsWith('getSpace')) return { space, policy: found.policy };
      if (method.endsWith('getRecord')) { const value = found.records.get(input.rkey); if (!value) throw fail('RecordNotFound'); return { value }; }
      if (method.endsWith('createRecord')) { if (found.records.has(input.rkey)) throw fail('RecordAlreadyExists'); found.records.set(input.rkey, input.record); state.log.push(`create ${space}`); return {}; }
      if (method.endsWith('deleteRecord')) { if (!found.records.delete(input.rkey)) throw fail('RecordNotFound'); state.log.push(`delete ${space}`); return {}; }
      throw new Error(method);
    },
    async openSpaceBlob(space, cid) { state.log.push(`open ${space} ${cid}`); if (state.lostBlobs) throw fail('BlobUnavailable'); },
    async uploadBlob() { return { $type: 'blob', ref: { $link: 'bafkcover' }, mimeType: 'image/jpeg', size: 1 }; },
    async fetchBytes() { return { bytes: new ArrayBuffer(1), type: 'image/jpeg' }; },
    async listPolicies(space) { return state.policies.filter(policy => policy.spaces.includes(space)); },
    async addPolicy(space, rule) { state.policies.push({ uri: `at://${DID}/fm.plyr.policy/${state.policies.length}`, cid: 'c', rkey: String(state.policies.length), spaces: [space], rule }); },
    async removePolicy(policy) { state.policies = state.policies.filter(item => item !== policy); },
  };
  return { state, moves: createTrackMoves(config, ports) };
}
const policy = (rule: Rule, space = MANAGED): Policy => ({ uri: `at://${DID}/fm.plyr.policy/${rule.kind}`, cid: 'c', rkey: rule.kind, spaces: [space], rule });

test('making a public track only-you writes the private copy before taking the public record down', async () => {
  const { state, moves } = fakePds({ public: open });
  await moves.move('r1', 'everyone', 'only-you');
  assert.equal(state.public, undefined);
  const copy = state.spaces.get(PRIVATE)!.records.get('r1')!;
  assert.deepEqual(copy.audioBlob, blob);
  assert.deepEqual(state.log, [`create ${PRIVATE}`, `open ${PRIVATE} bafkaudio`, 'deletePublic']);
});

test('a track whose audio can’t be opened in its new place stays public', async () => {
  for (const to of ['only-you', 'supporters'] as const) {
    const { state, moves } = fakePds({ public: open });
    state.lostBlobs = true;
    await assert.rejects(moves.move('r1', 'everyone', to, [{ kind: 'supporter' }]));
    assert.equal(state.public, open);
  }
});

test('a supporters track going only-you takes its audio back from the managed space and clears its ways in', async () => {
  const closed = { ...open, audioSpace: `${MANAGED}/${DID}/fm.plyr.track/r1` };
  delete (closed as Record<string, unknown>).audioBlob;
  const { state, moves } = fakePds({ public: closed, spaces: { [MANAGED]: { r1: { $type: 'fm.plyr.track', audioBlob: blob } } }, policies: [policy({ kind: 'supporter' })] });
  await moves.move('r1', 'supporters', 'only-you');
  assert.deepEqual(state.spaces.get(PRIVATE)!.records.get('r1')!.audioBlob, blob);
  assert.equal('audioSpace' in state.spaces.get(PRIVATE)!.records.get('r1')!, false);
  assert.equal(state.spaces.get(MANAGED)!.records.size, 0);
  assert.equal(state.policies.length, 0);
});

test('an only-you track opened to supporters gets a public listing with no audio on it', async () => {
  const { state, moves } = fakePds({ spaces: { [PRIVATE]: { r1: privateRecordFrom(open, 'fm.plyr.track') } } });
  await moves.move('r1', 'only-you', 'supporters', [{ kind: 'purchase', amount: 500, currency: 'USD' }]);
  assert.equal('audioBlob' in state.public!, false);
  assert.equal(state.public!.audioSpace, `${MANAGED}/${DID}/fm.plyr.track/r1`);
  assert.deepEqual(state.spaces.get(MANAGED)!.records.get('r1')!.audioBlob, blob);
  assert.deepEqual(state.policies.map(item => item.rule.kind), ['purchase']);
  assert.equal(state.spaces.get(PRIVATE)!.records.size, 0);
  assert.equal(state.log.indexOf('createPublic') > state.log.indexOf(`create ${MANAGED}`), true);
});

test('an only-you track made public keeps its key and leaves the private space', async () => {
  const { state, moves } = fakePds({ spaces: { [PRIVATE]: { r1: privateRecordFrom(open, 'fm.plyr.track') } } });
  assert.equal(await moves.move('r1', 'only-you', 'everyone'), 'cid-new');
  assert.deepEqual(state.public!.audioBlob, blob);
  assert.equal(state.spaces.get(PRIVATE)!.records.size, 0);
});

test('opening a supporters track to everyone clears its old ways in, so closing it again starts empty', async () => {
  const closed = { ...open, audioSpace: `${MANAGED}/${DID}/fm.plyr.track/r1` };
  const members = policy({ kind: 'members', members: ['did:plc:friend'] });
  const { state, moves } = fakePds({ public: closed, spaces: { [MANAGED]: { r1: { $type: 'fm.plyr.track', audioBlob: blob } } }, policies: [policy({ kind: 'supporter' }), members] });
  await moves.move('r1', 'supporters', 'everyone');
  assert.equal('audioSpace' in state.public!, false);
  assert.deepEqual(state.public!.audioBlob, blob);
  assert.deepEqual(state.policies, [members]);
});

test('an only-you track that went public but kept its private copy finishes by removing the copy', async () => {
  const { state, moves } = fakePds({ public: open, spaces: { [PRIVATE]: { r1: privateRecordFrom(open, 'fm.plyr.track') } } });
  await moves.move('r1', 'only-you', 'everyone');
  assert.equal(state.spaces.get(PRIVATE)!.records.size, 0);
  assert.deepEqual(state.log, [`delete ${PRIVATE}`]);
});

test('a cover that couldn’t be copied keeps its link on the private copy', () => {
  assert.equal(privateRecordFrom({ ...open, imageUrl: 'https://cdn/cover.jpg' }, 'fm.plyr.track').imageUrl, 'https://cdn/cover.jpg');
  assert.equal('imageUrl' in privateRecordFrom({ ...open, imageUrl: 'https://cdn/cover.jpg', imageBlob: blob }, 'fm.plyr.track'), false);
});

test('saving a supporters track without touching its ways in needs no move, even when only album ways let people in', async () => {
  const shared = `at://${DID}/space/fm.plyr.audio/album1`;
  const track = { id: 't', artist: { did: DID }, record: { rkey: 'r1', uri: `at://${DID}/fm.plyr.track/r1` }, access: { visibility: 'public', space_uri: shared }, metrics: { like_count: 0 } } as never;
  const titled = { ...policy({ kind: 'purchase', amount: 500, currency: 'USD' }, shared), title: 'album' };
  const choice = await trackChoice(track, {}, 'fm.plyr.audio', async () => [titled]);
  assert.equal(choice.shared, true);
  assert.deepEqual(choice.others, [titled]);
  assert.equal(choiceChanged(choice, choice.access), false);
  assert.equal(choiceChanged(choice, pickAlone('everyone')), true);
});

test('a space shared with an album keeps its ways in when one track opens', async () => {
  const shared = `at://${DID}/space/fm.plyr.audio/album1`;
  const closed = { ...open, audioSpace: `${shared}/${DID}/fm.plyr.track/r1` };
  const { state, moves } = fakePds({ public: closed, spaces: { [shared]: { r1: { $type: 'fm.plyr.track', audioBlob: blob } } }, policies: [policy({ kind: 'supporter' }, shared)] });
  await moves.move('r1', 'supporters', 'everyone');
  assert.equal(state.policies.length, 1);
});

test('changing ways in leaves people picked by name alone', () => {
  const members = policy({ kind: 'members', members: ['did:plc:friend'] });
  const plan = rulesPlan([policy({ kind: 'supporter' }), members], [{ kind: 'signedIn' }]);
  assert.deepEqual(plan.add, [{ kind: 'signedIn' }]);
  assert.deepEqual(plan.remove.map(item => item.rule.kind), ['supporter']);
});

test('a store sale is a way in like the others: kept while it is picked, removed once it is not', () => {
  const rule = { kind: 'receipt' as const, format: 'com.example.receipt', issuer: 'did:web:shop.example', good: `at://${DID}/com.example.product/3rx` };
  const sold = policy(rule);
  const kept = rulesPlan([policy({ kind: 'supporter' }), sold], [{ kind: 'signedIn' }, rule]);
  assert.deepEqual(kept.remove.map(item => item.rule.kind), ['supporter']);
  assert.deepEqual(kept.add.map(item => item.kind), ['signedIn']);
  const dropped = rulesPlan([policy({ kind: 'supporter' }), sold], [{ kind: 'supporter' }]);
  assert.deepEqual(dropped.remove.map(item => item.rule.kind), ['receipt']);
});

test('a store rule in the shape written before 2026-12-10 is rewritten on the next save, even when it names the same good', () => {
  const current = { kind: 'receipt' as const, format: 'com.example.receipt', issuer: 'did:web:shop.example', good: `at://${DID}/com.example.product/3rx` };
  const plan = rulesPlan([policy({ ...current, legacy: true })], [current]);
  assert.deepEqual(plan.add, [current]);
  assert.deepEqual(plan.remove.map(item => item.rule.kind), ['receipt']);
  assert.deepEqual(rulesPlan([policy(current)], [current]), { add: [], remove: [] });
});

test('a track with audio elsewhere can’t be made private', () => {
  assert.throws(() => privateRecordFrom({ $type: 'fm.plyr.track', audioUrl: 'https://x' }, 'fm.plyr.track'), /audio on your PDS/);
});

test('waiting for a moved track asks for its cid again while the catalog is catching up', async () => {
  const asked: (string | undefined)[] = [];
  const answers = ['pending', 'pending', 'indexed'] as const;
  const status = await settleMove(async (_uri, cid) => { asked.push(cid); return { status: answers[asked.length - 1] }; }, 'at://x', 'cid-new');
  assert.equal(status, 'indexed');
  assert.deepEqual(asked, ['cid-new', 'cid-new', 'cid-new']);
});

const legacy = { $type: 'fm.plyr.track', title: 'part 1', artist: 'me', createdAt: '2025-11-20T00:00:00Z', audioUrl: 'https://api.plyr.fm/audio/abc', fileType: 'mp3', supportGate: { type: 'signed_in' }, likes: 'kept' };
const oldAudio = { bytes: new ArrayBuffer(4), type: 'audio/mpeg', fileType: 'mp3' };

test('an old signed-in gate comes over to anyone signed in, with its audio only in the space', async () => {
  const { state, moves } = fakePds({ public: legacy });
  await moves.bringOver('r1', oldAudio, 'supporters', [{ kind: 'signedIn' } as Rule]);
  const listing = state.public!;
  assert.equal(listing.audioSpace, `${MANAGED}/${DID}/fm.plyr.track/r1`);
  for (const key of ['supportGate', 'audioUrl', 'audioBlob']) assert.equal(key in listing, false, key);
  assert.equal(listing.likes, 'kept');
  assert.ok(state.spaces.get(MANAGED)!.records.get('r1')!.audioBlob);
  assert.deepEqual(state.policies.map(item => item.rule.kind), ['signedIn']);
  assert.deepEqual(state.log, [`create ${MANAGED}`, `open ${MANAGED} bafkcover`, 'putPublic']);
});

test('an old owner gate comes over to only you and leaves the public repo', async () => {
  const { state, moves } = fakePds({ public: { ...legacy, supportGate: { type: 'owner' } } });
  await moves.bringOver('r1', oldAudio, 'only-you');
  assert.equal(state.public, undefined);
  const copy = state.spaces.get(PRIVATE)!.records.get('r1')!;
  assert.ok(copy.audioBlob);
  assert.equal('supportGate' in copy || 'audioUrl' in copy, false);
});

test('a track already brought over is left alone', async () => {
  const done = { ...legacy, audioSpace: `${MANAGED}/${DID}/fm.plyr.track/r1` };
  const { state, moves } = fakePds({ public: done });
  await moves.bringOver('r1', oldAudio, 'supporters', [{ kind: 'signedIn' } as Rule]);
  assert.deepEqual(state.log, []);
});

test('a track moved to only you and back is the track it was', async () => {
  const full = { ...open, album: 'demos', description: 'notes', tags: ['jazz'], downloadPolicy: 'off', duration: 61, imageBlob: blob, features: [{ did: 'did:plc:friend' }],
    labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'explicit' }] }, somethingNewer: { kept: true } };
  const { state, moves } = fakePds({ public: full });
  await moves.move('r1', 'everyone', 'only-you');
  assert.equal(state.public, undefined);
  const hidden = state.spaces.get(PRIVATE)!.records.get('r1')!;
  const choice = await trackChoice({ record: { uri: `${PRIVATE}/${DID}/fm.plyr.track/r1` }, access: { visibility: 'private' } } as never, hidden, 'fm.plyr.audio', async () => []);
  assert.deepEqual(choice.options, { listed: false, downloads: 'off' });
  await moves.move('r1', 'only-you', 'everyone');
  assert.deepEqual(state.public, full);
});

test('a saved track in plyr.fm storage shows and keeps the download setting it has', async () => {
  const track = { record: { uri: `at://${DID}/fm.plyr.track/r1` }, access: { visibility: 'public' } } as never;
  for (const downloadPolicy of ['open', 'ask', 'supporters', 'off'] as const) {
    const choice = await trackChoice(track, { audioUrl: 'https://api.plyr.fm/audio/1', downloadPolicy }, 'fm.plyr.audio', async () => []);
    assert.equal(downloadsFor(choice.access, choice.options.downloads), downloadPolicy);
    assert.equal(choiceDownloads(choice.access, choice.options), downloadPolicy);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Policy } from '../src/access/policy.ts';
import { createNotes, isNoteSpace, noteSkey, type NotePorts } from '../src/notes/notes.ts';

const DID = 'did:plc:sender';
const FRIEND = 'did:plc:friend';
const config = { NSID: { track: 'fm.plyr.track' }, AUDIO_SPACE_TYPE: 'fm.plyr.audio', SPACE_MANAGING_APP: 'did:web:plyr.fm#space' };
const SPACE = `at://${DID}/space/fm.plyr.audio/note-3lnote`;
const blob = { $type: 'blob', ref: { $link: 'bafkvoice' }, mimeType: 'audio/mp4', size: 10 };
const note = { rkey: '3lnote', recipient: FRIEND, sender: 'nate', audioBlob: blob, fileType: 'm4a', duration: 12, createdAt: '2026-11-30T00:00:00Z' };

function fakePds(spacePolicy: unknown = { $type: 'com.atproto.managedspace.policy', managingApp: config.SPACE_MANAGING_APP }) {
  const state = { spaces: new Map<string, { policy: unknown; records: Map<string, Record<string, unknown>> }>(), policies: [] as Policy[], log: [] as string[] };
  const fail = (name: string) => Object.assign(new Error(name), { code: name });
  const ports: NotePorts = {
    did: DID,
    async space(method, params, body) {
      const input = { ...params, ...(body as Record<string, unknown>) } as Record<string, any>;
      const space = input.space ?? `at://${DID}/space/${input.spaceType}/${input.skey}`;
      const found = state.spaces.get(space);
      if (method.endsWith('createSpace')) { if (found) throw fail('SpaceAlreadyExists'); state.spaces.set(space, { policy: spacePolicy, records: new Map() }); state.log.push('createSpace'); return {}; }
      if (!found) throw fail('SpaceNotFound');
      if (method.endsWith('getSpace')) return { space, policy: found.policy };
      if (method.endsWith('createRecord')) { if (found.records.has(input.rkey)) throw fail('RecordAlreadyExists'); found.records.set(input.rkey, input.record); state.log.push('createRecord'); return {}; }
      if (method.endsWith('deleteRecord')) { if (!found.records.delete(input.rkey)) throw fail('RecordNotFound'); state.log.push('deleteRecord'); return {}; }
      throw new Error(method);
    },
    async listPolicies(space) { return state.policies.filter(policy => policy.spaces.includes(space)); },
    async addPolicy(space, rule) { state.policies.push({ uri: `at://${DID}/fm.plyr.policy/${state.policies.length}`, cid: 'c', rkey: String(state.policies.length), spaces: [space], rule }); state.log.push('addPolicy'); },
    async removePolicy(policy) { state.policies = state.policies.filter(item => item !== policy); state.log.push('removePolicy'); },
  };
  return { state, notes: createNotes(config, ports) };
}

test('sending writes the note into its own space before letting the recipient in', async () => {
  const { state, notes } = fakePds();
  assert.equal(await notes.send(note), SPACE);
  assert.deepEqual(state.log, ['createSpace', 'createRecord', 'addPolicy']);
  const record = state.spaces.get(SPACE)!.records.get('3lnote')!;
  assert.deepEqual(record, { $type: 'fm.plyr.track', title: 'voice note', artist: 'nate', fileType: 'm4a', duration: 12, audioBlob: blob, createdAt: '2026-11-30T00:00:00Z' });
  assert.deepEqual(state.policies.map(policy => policy.rule), [{ kind: 'members', members: [FRIEND] }]);
});

test('sending again after a send that stopped part way finishes it without a second key', async () => {
  const { state, notes } = fakePds();
  await notes.send(note);
  await notes.send(note);
  assert.equal(state.spaces.get(SPACE)!.records.size, 1);
  assert.equal(state.policies.length, 1);
});

test('a note space someone else manages is refused before anything is written into it', async () => {
  const { state, notes } = fakePds({ $type: 'com.atproto.managedspace.policy', managingApp: 'did:web:other' });
  await assert.rejects(notes.send(note), /another app manages/);
  assert.equal(state.spaces.get(SPACE)!.records.size, 0);
  assert.equal(state.policies.length, 0);
});

test('a note needs someone else to send it to and real audio', async () => {
  const { notes } = fakePds();
  await assert.rejects(notes.send({ ...note, recipient: 'stellz' }), /pick who/);
  await assert.rejects(notes.send({ ...note, recipient: DID }), /other than yourself/);
  await assert.rejects(notes.send({ ...note, duration: 1.5 }), /length/);
});

test('unsending takes the way in away before the note, and survives a second try', async () => {
  const { state, notes } = fakePds();
  await notes.send(note);
  state.log.length = 0;
  await notes.unsend('3lnote');
  assert.deepEqual(state.log, ['removePolicy', 'deleteRecord']);
  assert.equal(state.policies.length, 0);
  await notes.unsend('3lnote');
});

test('note spaces are told apart from track spaces by their key', () => {
  assert.equal(noteSkey('3lnote'), 'note-3lnote');
  assert.throws(() => noteSkey('a/b'));
  assert.equal(isNoteSpace(SPACE, 'fm.plyr.audio'), true);
  assert.equal(isNoteSpace(`at://${DID}/space/fm.plyr.audio/3ltrack`, 'fm.plyr.audio'), false);
  assert.equal(isNoteSpace(SPACE, 'fm.plyr.privateMedia'), false);
});

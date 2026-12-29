import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editableTrack, type EditableTrackPorts } from '../src/publishing/editable-track.ts';

const did = 'did:plc:artist', edits = { title: 'a', album: '', description: '' };
function ports(removed: 'deleted' | 'present' = 'deleted') {
  const calls: string[] = [];
  const revision = (uri: string) => ({ uri, cid: 'c', value: {} });
  const track = (owner: string, uri: string) => ({ artist: { did: owner }, record: { uri } }) as never;
  const made: EditableTrackPorts = {
    did,
    listed: async id => { calls.push(`listed ${id}`); return track(id === 'theirs' ? 'did:plc:other' : did, 'at://mine'); },
    repo: {
      myTrack: async uri => { calls.push(`read ${uri}`); return revision(uri); },
      editTrack: async uri => { calls.push(`edit ${uri}`); return 'pending'; },
      deleteTrack: async uri => { calls.push(`delete ${uri}`); return 'deleted'; },
    },
    hidden: {
      open: async rkey => { calls.push(`open ${rkey}`); return rkey === 'gone' ? undefined : { track: track(did, 'at://hidden'), revision: revision('at://hidden') }; },
      edit: async rkey => { calls.push(`hidden edit ${rkey}`); },
      deletion: { remove: async () => { calls.push('hidden delete'); return removed; } },
    },
  };
  return { calls, made };
}

test('a listed track is read and saved in the public repo', async () => {
  const { calls, made } = ports();
  const editing = editableTrack('trk_x', made);
  const found = (await editing.load())!;
  assert.equal(await editing.edit(edits, found.revision), 'pending');
  await editing.revision();
  await editing.remove(found.track);
  assert.deepEqual(calls, ['listed trk_x', 'read at://mine', 'edit at://mine', 'read at://mine', 'delete at://mine']);
  await assert.rejects(editableTrack('theirs', made).load(), /only the artist/);
});

test('an only-you track is read and saved in the private space, and never asks plyr.fm about it', async () => {
  const { calls, made } = ports();
  const editing = editableTrack(`${did}|r1`, made);
  const found = (await editing.load())!;
  assert.equal(await editing.edit(edits, found.revision), 'indexed');
  await editing.remove(found.track);
  assert.deepEqual(calls, ['open r1', 'hidden edit r1', 'hidden delete']);
  assert.equal(await editableTrack(`${did}|gone`, made).load(), undefined);
  await assert.rejects(editableTrack('did:plc:other|r1', made).load(), /only the artist/);
  await assert.rejects(editableTrack(`${did}|r1`, ports('present').made).remove(found.track), /still here/);
});

import type { AwaitStatus, Track } from '../api.ts';
import { catalogChanged } from '../catalog/changes.ts';
import { PlainError } from '../plain-error.ts';
import { ownerTrackAddress } from '../track-access.ts';
import type { PrivateDeletionResult } from './private-music.ts';
import type { TrackEdits, TrackRevision } from './track-edits.ts';

// edit track is one form for every track. an only-you track's record is in the account's private space and any other's is
// in its public repo, so what differs is only where the form reads and writes, and that is here.

export interface EditableTrack {
  /** undefined when nothing is at this address */
  load(): Promise<{ track: Track; revision: TrackRevision } | undefined>;
  /** the record as it is now, after a save */
  revision(): Promise<TrackRevision>;
  edit(edits: TrackEdits, revision: TrackRevision): Promise<AwaitStatus>;
  remove(track: Track): Promise<void>;
}

export interface EditableTrackPorts {
  did: string;
  listed(id: string): Promise<Track>;
  repo: {
    myTrack(uri: string): Promise<TrackRevision>;
    editTrack(uri: string, edits: TrackEdits, revision: TrackRevision): Promise<AwaitStatus>;
    deleteTrack(uri: string): Promise<AwaitStatus>;
  };
  hidden: {
    open(rkey: string): Promise<{ track: Track; revision: TrackRevision } | undefined>;
    edit(rkey: string, edits: TrackEdits, revision: TrackRevision): Promise<unknown>;
    deletion: { remove(track: Track): Promise<PrivateDeletionResult> };
  };
}

export function editableTrack(id: string, { did, listed, repo, hidden }: EditableTrackPorts): EditableTrack {
  const address = ownerTrackAddress(id);
  const own = (owner: string) => { if (owner !== did) throw new PlainError('only the artist can edit this track.'); };
  if (address) {
    const { owner, rkey } = address;
    return {
      async load() { own(owner); return hidden.open(rkey); },
      async revision() {
        const found = await hidden.open(rkey);
        if (!found) throw new PlainError('couldn’t find this track.');
        return found.revision;
      },
      async edit(edits, revision) {
        await hidden.edit(rkey, edits, revision);
        catalogChanged(did, 'tracks');
        return 'indexed';
      },
      async remove(track) {
        if (await hidden.deletion.remove(track) !== 'deleted') throw new PlainError('this track is still here. try deleting it again.');
        catalogChanged(did, 'tracks');
      },
    };
  }
  let uri: string;
  return {
    async load() {
      const track = await listed(id);
      own(track.artist.did);
      uri = track.record.uri;
      return { track, revision: await repo.myTrack(uri) };
    },
    revision: () => repo.myTrack(uri),
    edit: (edits, revision) => repo.editTrack(revision.uri, edits, revision),
    async remove(track) { await repo.deleteTrack(track.record.uri); },
  };
}

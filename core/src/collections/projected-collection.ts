import type { ListDetail, Track } from '../api.ts';
import { coverBlobCid, type CollectionRevision } from './collection-order.ts';

export function applyCollectionRevision(indexed: ListDetail, revision: CollectionRevision, additions: Track[] = []): ListDetail {
  if (revision.uri !== indexed.record.uri) return indexed;
  const tracks = new Map<string, Map<string, Track>>();
  for (const track of [...indexed.members.flatMap(member => member.track ? [member.track] : []), ...additions]) {
    const { uri, cid } = track.record;
    if (!cid) continue;
    const versions = tracks.get(uri) ?? new Map<string, Track>();
    versions.set(cid, track);
    tracks.set(uri, versions);
  }
  const members = revision.value.items.map(({ subject }, position): ListDetail['members'][number] => {
    // a new album cover rewrites its tracks, so until the catalog catches up the version we hold is the older one
    const versions = tracks.get(subject.uri);
    const track = versions?.get(subject.cid) ?? (versions ? [...versions.values()].at(-1) : undefined) ?? null;
    return { position, subject, track, availability: track ? 'available' : 'unavailable' };
  });
  const available = members.flatMap(member => member.track ? [member.track] : []);
  return {
    ...indexed, members,
    metadata: {
      ...indexed.metadata,
      name: typeof revision.value.name === 'string' ? revision.value.name : indexed.metadata.name,
      cover_blob_cid: coverBlobCid(revision.value.imageBlob),
    },
    metrics: { member_count: members.length, available_count: available.length, total_plays: available.reduce((sum, track) => sum + track.metrics.play_count, 0) }
  };
}

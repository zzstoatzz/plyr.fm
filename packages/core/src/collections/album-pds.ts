import { noAnswer, PlainError } from '../plain-error.ts';
import { publicTrackReference } from '../publishing/track-reference.ts';
import { RepoResponseError, repoOk as ok, getRecord, putRecord, type RepoRpc } from '../publishing/repo-rpc.ts';
import type { CreateHandoff } from '../publishing/create-operation';
import type { MediaFile } from '../publishing/private-music';
import type { Track, AwaitStatus } from '../api';
import { CollectionOrderConflict, coverBlobCid, type CollectionItem, type CollectionRevision } from './collection-order.ts';
import type { collectionOrdering } from './collection-order-pds';
import { albumName, albumMembership, type AlbumEntry } from './album-membership.ts';

type AlbumHandoff = CreateHandoff & { reservedRkey: string };

export function albumPublishing({ rpc, did, trackCollection, assertSession, ordering, publish, uploadCover, trackCover }: {
  rpc: RepoRpc;
  did: `did:${string}:${string}`;
  trackCollection: `${string}.${string}.${string}`;
  assertSession: () => void;
  ordering: ReturnType<typeof collectionOrdering>;
  uploadCover: (file: MediaFile) => Promise<{ imageBlob: unknown }>;
  /** the cover fields a track record carries for this blob (imageBlob + imageUrl) */
  trackCover: (imageBlob: unknown) => Promise<Record<string, unknown>>;
  publish: (name: string, items: CollectionItem[], cover?: { imageBlob: unknown }, draft?: AlbumHandoff) => Promise<{ uri: string; status: AwaitStatus }>;
}) {
  async function readTrack(uri: string) {
    assertSession();
    const prefix = `at://${did}/${trackCollection}/`;
    const rkey = uri.startsWith(prefix) ? uri.slice(prefix.length) : '';
    if (!/^(?!\.{1,2}$)[a-zA-Z0-9._~:-]{1,512}$/.test(rkey)) throw new PlainError('choose one of your published tracks.');
    const response = await getRecord(rpc, { params: { repo: did, collection: trackCollection, rkey } });
    assertSession();
    if (!response.ok && response.data.error === 'RecordNotFound') return null;
    const result = ok(response);
    if (result.uri !== uri || !result.cid) throw new PlainError('could not read your track revision.');
    return { uri: result.uri, cid: result.cid, value: result.value };
  }
  async function readUpload(uri: string) {
    const result = await readTrack(uri);
    if (!result) return null;
    const { value, cid } = result;
    if (value.$type !== trackCollection || (value.visibility !== undefined && value.visibility !== 'public' && value.visibility !== 'unlisted')
      // a closed track belongs in an album as long as its audio is in the artist's own space
      || (value.audioSpace !== undefined && !(typeof value.audioSpace === 'string' && value.audioSpace.startsWith(`at://${did}/space/`))) || value.supportGate) {
      throw new PlainError('choose one of your published tracks.');
    }
    return { uri, cid };
  }
  async function verify(tracks: Track[]) {
    const items = new Map<Track, CollectionItem>();
    for (const track of tracks) {
      publicTrackReference(track);
      if (track.artist.did !== did) throw new PlainError('choose one of your published tracks.');
      const result = await readTrack(track.record.uri);
      if (!result) throw new PlainError('a selected track is gone. remove it and try again.');
      items.set(track, { subject: { uri: result.uri, cid: result.cid } });
    }
    return items;
  }
  async function prepareCover(artwork?: MediaFile) {
    if (!artwork) return;
    try { return await uploadCover(artwork); }
    catch {
      assertSession();
      throw new PlainError('could not upload the cover. try saving again.');
    }
  }

  /**
   * The album cover written onto its tracks, so a track names its cover wherever it's read, not only on plyr.fm.
   * Only a track with no cover (or, with `replacing`, the album's previous cover) changes, and only the cover fields;
   * a track edited meanwhile keeps its revision. Returns the items pointing at each track's new revision.
   */
  async function coverTracks(items: CollectionItem[], imageBlob: unknown, replacing?: string): Promise<CollectionItem[]> {
    const fields = await trackCover(imageBlob);
    const covered: CollectionItem[] = [];
    const prefix = `at://${did}/${trackCollection}/`;
    for (const item of items) {
      const current = item.subject.uri.startsWith(prefix) ? await readTrack(item.subject.uri) : null;
      const value = current?.value as Record<string, unknown> | undefined;
      const worn = coverBlobCid(value?.imageBlob);
      if (!current || (worn !== undefined && worn !== replacing) || (worn === undefined && replacing)) { covered.push(item); continue; }
      const rkey = item.subject.uri.slice(prefix.length);
      try {
        const result = await ok(putRecord(rpc, { input: { repo: did, collection: trackCollection, rkey, record: { ...value, ...fields }, swapRecord: current.cid } }));
        assertSession();
        covered.push(result.uri === item.subject.uri && result.cid ? { ...item, subject: { uri: result.uri, cid: result.cid } } : item);
      } catch (failure) {
        assertSession();
        // edited meanwhile, or the host never answered: the album still gets made. the track is read again so
        // the album names whatever revision it ended up at; plyr.fm draws the album cover for one without it
        if (failure instanceof RepoResponseError ? failure.error !== 'InvalidSwap' : !noAnswer(failure)) throw failure;
        const now = await readTrack(item.subject.uri).catch(() => null);
        covered.push(now?.cid ? { ...item, subject: { uri: item.subject.uri, cid: now.cid } } : item);
      }
    }
    return covered;
  }
  function assertTrackCount(uris: readonly string[]) {
    if (!uris.length || uris.length > 500 || new Set(uris).size !== uris.length) throw new PlainError('choose between 1 and 500 of your tracks.');
  }
  async function create(name: string, tracks: Track[], artwork?: MediaFile) {
    const title = albumName(name);
    assertTrackCount(tracks.map(track => track.record.uri));
    const cover = await prepareCover(artwork);
    const items = await verify(tracks);
    assertSession();
    return publish(title, [...items.values()], cover);
  }
  async function createFromUploads(name: string, tracks: readonly { uri: string; cid: string }[], artwork: MediaFile | undefined, draft: AlbumHandoff) {
    const title = albumName(name);
    assertTrackCount(tracks.map(track => track.uri));
    const cover = await prepareCover(artwork);
    const items: CollectionItem[] = [];
    for (const track of tracks) {
      const subject = await readUpload(track.uri);
      if (!subject) throw new PlainError('a song is gone. refresh the album before trying again.');
      items.push({ subject });
    }
    assertSession();
    return publish(title, cover ? await coverTracks(items, cover.imageBlob) : items, cover, draft);
  }
  async function save(revision: CollectionRevision, entries: AlbumEntry[], name?: string, artwork?: MediaFile) {
    if (revision.value.listType !== 'album') throw new Error('not an album.');
    const cover = await prepareCover(artwork);
    const additions = await verify(entries.filter((entry): entry is Track => typeof entry !== 'number'));
    const items = albumMembership(revision, entries, additions);
    // tracks wearing the old album cover move to the new one; a track's own cover stays
    const previous = coverBlobCid(revision.value.imageBlob);
    return ordering.write(revision, cover && previous ? await coverTracks(items, cover.imageBlob, previous) : items, name, cover);
  }
  /** put a just-published track at the end of one of the artist's albums; a second call changes nothing */
  async function appendUpload(albumUri: string, trackUri: string) {
    for (let attempt = 0; ; attempt++) {
      const revision = await ordering.read(albumUri);
      if (revision.value.items.some(item => item.subject.uri === trackUri)) return;
      if (revision.value.items.length >= 500) throw new PlainError('albums hold at most 500 tracks.');
      const subject = await readUpload(trackUri);
      if (!subject) throw new PlainError('could not find the new track.');
      try { return await ordering.write(revision, [...revision.value.items, { subject }]); }
      catch (failure) { if (!(failure instanceof CollectionOrderConflict) || attempt) throw failure; }
    }
  }
  return { ...ordering, create, createFromUploads, readUpload, save, appendUpload };
}

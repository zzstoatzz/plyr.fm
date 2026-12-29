import type { Track } from '../api.ts';
import type { AuthConfig } from '../auth-config.ts';
import type { Auth } from '../auth-state.ts';
import * as queue from '../queue-state.ts';
import { isPrivateTrack } from '../track-access.ts';
import { sameRecord } from './create-operation.ts';
import { normalizeTrackTags } from './track-tags.ts';
import { editedRecord, TrackRevisionConflict, type TrackEdits, type TrackRevision } from './track-edits.ts';
import { fromSpaceWireDeep, spaceXrpcBody, spaceXrpcPath } from '../space-address.ts';
import { ARTWORK_TYPES, MAX_ARTWORK_BYTES } from './artwork-model.ts';
import { imageUpload } from './image-upload.ts';
import { sniffAudioLabel } from '../audio-format.ts';
import { unsupportedErrors } from '../listen-blocked.ts';
import { PlainError } from '../plain-error.ts';

export interface MediaFile {
  name: string;
  uri?: string;
  type: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type PrivateCreate = { owner: string; rkey: string; uri: string; record: Record<string, unknown>; archived?: boolean };
export interface PrivateCreateStorage {
  load(owner: string): Promise<PrivateCreate[]>;
  put(operation: PrivateCreate): Promise<void>;
  archive(operation: PrivateCreate, archived: boolean): Promise<void>;
  delete(operation: PrivateCreate): Promise<void>;
}
export type PrivateDeletionResult = 'deleted' | 'present';
class PrivateRequestError extends PlainError {
  readonly code: string;
  constructor(code: string) { super('could not load all your tracks. try again.'); this.code = code; }
}
export type PrivateResult = { state: 'accepted' | 'different' | 'missing'; uri: string; cid?: string };
/** The cover blob of a private track, read back only through the owner's space credential. */
export type PrivateArtwork = { space: string; repo: string; cid: string; mimeType: string };
export type PrivateArtworkUrl = (artwork: PrivateArtwork) => Promise<string>;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function editPrivateQueue(tracks: Track[], index: number, edit: { action: 'remove'; at: number } | { action: 'move'; from: number; to: number } | { action: 'clear' | 'shuffle' }): Track[] {
  const state = { entries: tracks.map((track, at) => ({ key: String(at), track })), index };
  const next = edit.action === 'remove' ? queue.removeEntry(state, edit.at)
    : edit.action === 'move' ? queue.moveEntry(state, edit.from, edit.to)
      : edit.action === 'clear' ? queue.clearPicks(state) : queue.shuffleChosen(state);
  return next.entries.map(entry => entry.track);
}

export function withoutPrivateTrack(tracks: Track[], index: number, uri: string) {
  const currentRemoved = tracks[index]?.record.uri === uri;
  const before = tracks.slice(0, index).filter(track => track.record.uri === uri).length;
  const queue = tracks.filter(track => track.record.uri !== uri);
  return { queue, index: queue.length ? Math.min(Math.max(0, index - before), queue.length - 1) : -1, currentRemoved };
}

/** Covers read at once: each has 5 seconds, which a whole library read together would run out of on a phone's connection. */
const COVERS_AT_ONCE = 8;

type PrivatePage = { tracks: Track[]; cursor: string | undefined; covered: Promise<Track[]> };

/**
 * Every private track, resolved as soon as the records are in; `covered` follows once each
 * cover has been read, so a slow cover never holds the list back.
 */
export async function loadPrivateTracks(list: (cursor?: string) => Promise<PrivatePage>, maxPages = 40): Promise<{ tracks: Track[]; covered: Promise<Track[]> }> {
  const tracks: Track[] = [], covers: Promise<Track[]>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await list(cursor);
    tracks.push(...result.tracks);
    covers.push(result.covered);
    cursor = result.cursor;
    if (!cursor) break;
  }
  return { tracks, covered: Promise.all(covers).then(pages => pages.flat()) };
}

/** Carries covers already drawn onto a fresh list of the same records, so a reload doesn't blink them out. */
export function keepPrivateCovers(next: Track[], shown: Track[]): Track[] {
  const covers = new Map(shown.filter(track => track.media.artwork).map(track => [track.record.cid, track.media.artwork]));
  return next.map(track => {
    const artwork = track.media.artwork ?? covers.get(track.record.cid);
    return artwork === track.media.artwork ? track : { ...track, media: { ...track.media, artwork } };
  });
}

/** The list on screen with these covers drawn in; a track deleted or edited since they were asked for stays as it is. */
export function drawPrivateCovers(shown: Track[], covered: Track[]): Track[] {
  const found = new Map(keepPrivateCovers(covered, shown).map(track => [track.record.cid, track]));
  return shown.map(track => found.get(track.record.cid) ?? track);
}

export function createPrivateLibrary({ NSID, PRIVATE_SPACE_TYPE }: Pick<AuthConfig, 'NSID' | 'PRIVATE_SPACE_TYPE'>) {
  function privateSpace(owner: string) { return `at://${owner}/space/${PRIVATE_SPACE_TYPE}/self`; }

  function privateTrack(owner: string, rkey: string, cid: string, value: unknown): Track {
    if (!/^did:(plc|web):[^/?#]+$/.test(owner) || !/^[a-zA-Z0-9._~:-]{1,512}$/.test(rkey) || rkey === '.' || rkey === '..' || !cid || !value || typeof value !== 'object'
      || !('$type' in value) || value.$type !== NSID.track || !('title' in value) || typeof value.title !== 'string'
      || !('artist' in value) || typeof value.artist !== 'string' || !('createdAt' in value) || typeof value.createdAt !== 'string') {
      throw new PlainError('could not read this track.');
    }
    const uri = `${privateSpace(owner)}/${owner}/${NSID.track}/${rkey}`;
    return {
      object: 'track', id: `${owner}|${rkey}`,
      record: { uri, cid, revision: cid, collection: NSID.track, rkey },
      metadata: { title: value.title, artist_name: value.artist, created_at: value.createdAt,
        album: 'album' in value && typeof value.album === 'string' ? value.album : null,
        description: 'description' in value && typeof value.description === 'string' ? value.description : null,
        duration_seconds: 'duration' in value && typeof value.duration === 'number' && Number.isFinite(value.duration) && value.duration >= 0 ? value.duration : null },
      artist: { did: owner, profile: { handle: '', display_name: value.artist, avatar_url: null } },
      media: {}, access: { visibility: 'private' }, metrics: { play_count: 0, like_count: 0 },
    };
  }

  function privateArtwork(owner: string, value: unknown): PrivateArtwork | undefined {
    if (!object(value) || !object(value.imageBlob)) return;
    const blob = value.imageBlob, ref = object(blob.ref) ? blob.ref.$link : undefined;
    if (typeof ref !== 'string' || !/^b[a-z2-7]{20,}$/.test(ref) || typeof blob.mimeType !== 'string' || !blob.mimeType.startsWith('image/')) return;
    return { space: privateSpace(owner), repo: owner, cid: ref, mimeType: blob.mimeType };
  }

  function privateCreate(value: unknown, owner: string): PrivateCreate {
    if (!value || typeof value !== 'object' || !('owner' in value) || value.owner !== owner
      || !('rkey' in value) || typeof value.rkey !== 'string' || !/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(value.rkey)
      || !('uri' in value) || value.uri !== `${privateSpace(owner)}/${owner}/${NSID.track}/${value.rkey}`
      || !('record' in value) || !value.record || typeof value.record !== 'object' || Array.isArray(value.record)
      || !('$type' in value.record) || value.record.$type !== NSID.track
      || 'audioUrl' in value.record || 'audioSpace' in value.record || 'supportGate' in value.record || 'imageUrl' in value.record
      || !('audioBlob' in value.record) || !value.record.audioBlob || typeof value.record.audioBlob !== 'object'
      || ('archived' in value && typeof value.archived !== 'boolean')) throw new PlainError('could not read an earlier upload.');
    return { owner, rkey: value.rkey, uri: value.uri, record: value.record as Record<string, unknown>, ...('archived' in value ? { archived: value.archived as boolean } : {}) };
  }
  function samePrivateCreate(left: PrivateCreate, right: PrivateCreate) {
    return left.owner === right.owner && left.uri === right.uri && left.rkey === right.rkey && sameRecord(left.record, right.record);
  }
  function requirePrivatePolicy(value: unknown, owner: string): void {
    if (!value || typeof value !== 'object' || !('space' in value) || value.space !== privateSpace(owner)
      || !('policy' in value) || !value.policy || typeof value.policy !== 'object' || !('$type' in value.policy)
      || value.policy.$type !== 'com.atproto.memberspace.policy') throw new PlainError('this account can’t use the selected visibility setting.');
    const policy = value.policy;
    for (const key of ['publicRead', 'publicWrite', 'publishPolicy', 'publishMembers']) {
      if (key in policy && Reflect.get(policy, key) !== false) throw new PlainError('this account can’t save tracks with this visibility setting.');
    }
    if ('allowedApps' in policy) throw new PlainError('this account doesn’t allow plyr.fm to use this visibility setting.');
  }

  function privateDeletion({ owner, current, policy, allowed, pending, read, send }: {
    owner: string | null; current: () => string; policy: () => Promise<void>; allowed: boolean;
    pending: () => Promise<{ uri: string }[]>; read: (rkey: string) => Promise<unknown>; send: (rkey: string) => Promise<unknown>;
  }) {
    function owned(track: Track) {
      const did = current();
      if (did !== owner || !ownsPrivateTrack(track, did)) throw new PlainError('this track belongs to another account.');
      return track.record.rkey;
    }
    async function check(track: Track): Promise<PrivateDeletionResult> {
      const rkey = owned(track);
      await policy();
      const record = await read(rkey);
      current();
      if (record === undefined) return 'deleted';
      if (!record || typeof record !== 'object' || !('uri' in record) || record.uri !== track.record.uri
        || !('cid' in record) || typeof record.cid !== 'string') throw new PlainError('could not confirm deletion. check again.');
      return 'present';
    }
    return {
      check,
      async remove(track: Track): Promise<PrivateDeletionResult> {
        const rkey = owned(track);
        if (!allowed) throw new PlainError('sign in again to delete this track.');
        if ((await pending()).some(operation => operation.uri === track.record.uri)) throw new PlainError('finish this upload before deleting the track.');
        current();
        await policy();
        current();
        try { await send(rkey); } catch { current(); }
        try { return await check(track); }
        catch { current(); throw new PlainError('could not confirm deletion. check again before retrying.'); }
      },
    };
  }

  function privatePds(auth: Auth<unknown>, getAuth: () => Auth<unknown>, privateCreateStorage: PrivateCreateStorage, nextRecordKey: () => string, artworkUrl?: PrivateArtworkUrl,
    /** the account's name today, for tracks saved under an older one */
    accountName?: (did: string) => Promise<string | undefined>) {
    const owner = auth.did;
    async function within<T>(work: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), 5_000); });
      try { return await Promise.race([work, late]); }
      finally { clearTimeout(timer); }
    }
    /** The track with its cover and the account's current name; whichever can't be read is left as the record has it. */
    async function dressed(track: Track, value: unknown): Promise<Track> {
      const [covered, name] = await Promise.all([withArtwork(track, value),
        accountName ? within(accountName(track.artist.did)).catch(() => undefined) : undefined]);
      return name ? { ...covered, artist: { ...covered.artist, profile: { ...covered.artist.profile, display_name: name } } } : covered;
    }
    // a cover that can't be read leaves the track without art rather than hiding the track
    async function withArtwork(track: Track, value: unknown): Promise<Track> {
      const artwork = artworkUrl && privateArtwork(track.artist.did, value);
      if (!artwork) return track;
      try { return { ...track, media: { ...track.media, artwork: { url: await within(artworkUrl(artwork)) } } }; }
      catch { return track; }
    }
    function current() {
      if (!owner || !auth.agent || getAuth().did !== owner || getAuth().rpc !== auth.rpc) throw new PlainError('account changed. return to the original account.');
      return owner;
    }
    async function request(method: string, params?: Record<string, string>, body?: object | ArrayBuffer, mimeType?: string) {
      current();
      const { agent } = auth;
      if (!agent) throw new PlainError('sign in to access this track.');
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await agent.handle(spaceXrpcPath(method, params), {
          method: body ? 'POST' : 'GET', signal: controller.signal,
          ...(body ? { headers: { 'content-type': mimeType ?? 'application/json' }, body: body instanceof ArrayBuffer ? body : JSON.stringify(spaceXrpcBody(body)) } : {}),
        });
        const value: unknown = fromSpaceWireDeep(await response.json());
        current();
        if (!response.ok) throw new PrivateRequestError(object(value) && typeof value.error === 'string' ? value.error : 'Unavailable');
        return value;
      } finally { clearTimeout(timer); }
    }
    async function policy(create = false) {
      const did = current(), space = privateSpace(did);
      if (create) {
        try { await request('com.atproto.space.createSpace', undefined, { spaceType: PRIVATE_SPACE_TYPE, skey: 'self', policy: {
          $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false,
        } }); } catch (error) { if (!(error instanceof PrivateRequestError) || error.code !== 'SpaceAlreadyExists') throw error; }
      }
      requirePrivatePolicy(await request('com.atproto.space.getSpace', { space }), did);
    }
    function owned(operation: PrivateCreate) { return privateCreate(operation, current()); }
    async function check(operation: PrivateCreate): Promise<PrivateResult> {
      const intent = owned(operation);
      try {
        const value = await request('com.atproto.space.getRecord', { space: privateSpace(intent.owner), repo: intent.owner, collection: NSID.track, rkey: intent.rkey });
        if (!object(value) || value.uri !== intent.uri || typeof value.cid !== 'string') throw new PlainError('could not check whether the track was saved.');
        return { state: sameRecord(value.value, intent.record) ? 'accepted' : 'different', uri: intent.uri, cid: value.cid };
      } catch (error) {
        if (error instanceof PrivateRequestError && error.code === 'RecordNotFound') return { state: 'missing', uri: intent.uri };
        throw error;
      }
    }
    async function recover(operation: PrivateCreate, retry = false): Promise<PrivateResult> {
      const intent = owned(operation);
      await policy();
      const found = await check(intent);
      if (found.state !== 'missing' || !retry) return found;
      if (!auth.privatePublishing) throw new PlainError('sign in again to upload with this setting.');
      const stored = (await privateCreateStorage.load(intent.owner)).find(item => item.rkey === intent.rkey);
      current();
      if (!stored || !sameRecord(stored.record, intent.record)) throw new PlainError('this upload has changed. reopen Upload and try again.');
      try {
        const result = await request('com.atproto.space.createRecord', undefined, {
          space: privateSpace(intent.owner), repo: intent.owner, collection: NSID.track, rkey: intent.rkey, record: intent.record,
        });
        if (!object(result) || result.uri !== intent.uri || typeof result.cid !== 'string') throw new PlainError('could not check whether the track was saved.');
        return { state: 'accepted', uri: intent.uri, cid: result.cid };
      } catch {
        current();
        const result = await check(intent).catch(() => undefined);
        if (result && result.state !== 'missing') return result;
        throw new PlainError('could not check whether the track was saved. check its status before trying again.');
      }
    }
    async function upload(input: { file: MediaFile; artwork?: MediaFile | null; title: string; artist: string; description: string; tags: string[]; duration?: number }, prepared: (operation: PrivateCreate) => void) {
      const did = current();
      if (!auth.privatePublishing) throw new PlainError('sign in again to upload with this setting.');
      if (!input.title.trim() || !input.artist.trim()) throw new PlainError('a track needs a title and artist.');
      for (const [value, limit] of [[input.title.trim(), 256], [input.artist.trim(), 256], [input.description.trim(), 5000]] as const) {
        if (new TextEncoder().encode(value).length > limit) throw new PlainError('that text is too long. try a shorter version.');
      }
      if (!/^audio\/[a-z0-9.+-]+$/i.test(input.file.type) || !Number.isSafeInteger(input.file.size) || input.file.size <= 0 || input.file.size > 104_857_600) throw new PlainError('choose audio up to 100 MiB.');
      const claimedType = (input.file.name.includes('.') ? input.file.name.split('.').at(-1) : input.file.type.slice(6))?.toLowerCase();
      if (!claimedType || new TextEncoder().encode(claimedType).length > 16) throw new PlainError('choose a file with a supported audio extension.');
      const tags = normalizeTrackTags(input.tags);
      const artwork = input.artwork ?? undefined;
      if (artwork && (!(ARTWORK_TYPES as readonly string[]).includes(artwork.type) || !Number.isSafeInteger(artwork.size) || artwork.size <= 0 || artwork.size > MAX_ARTWORK_BYTES)) throw new PlainError('choose a PNG, JPEG, WebP, or GIF cover up to 10 MB.');
      if ((await privateCreateStorage.load(did)).some(item => !item.archived)) throw new PlainError('finish or set aside your earlier upload first.');
      await policy(true);
      const bytes = await input.file.arrayBuffer();
      current();
      if (bytes.byteLength !== input.file.size) throw new PlainError('the selected audio changed. choose it again.');
      // the name and picker type are claims; a WAV renamed .m4a must still be labeled WAV or Safari and iOS won't play it
      const sniffed = sniffAudioLabel(new Uint8Array(bytes));
      const fileType = sniffed?.fileType ?? claimedType;
      const uploaded = await request('com.atproto.repo.uploadBlob', undefined, bytes, sniffed?.contentType ?? input.file.type);
      if (!object(uploaded) || !object(uploaded.blob)) throw new PlainError('could not confirm the audio upload.');
      let imageBlob: Record<string, unknown> | undefined;
      if (artwork) {
        const image = await artwork.arrayBuffer();
        current();
        if (image.byteLength !== artwork.size) throw new PlainError('the selected cover changed. choose it again.');
        const cover = await request('com.atproto.repo.uploadBlob', undefined, imageUpload(image), artwork.type);
        if (!object(cover) || !object(cover.blob)) throw new PlainError('could not confirm the cover upload.');
        imageBlob = cover.blob;
      }
      const rkey = nextRecordKey();
      const record = { $type: NSID.track, title: input.title.trim(), artist: input.artist.trim(), description: input.description.trim(), tags,
        fileType, audioBlob: uploaded.blob, ...(imageBlob ? { imageBlob } : {}),
        createdAt: new Date().toISOString(), ...(input.duration && Number.isFinite(input.duration) ? { duration: Math.round(input.duration) } : {}) };
      const operation = privateCreate({ owner: did, rkey, uri: `${privateSpace(did)}/${did}/${NSID.track}/${rkey}`, record }, did);
      await privateCreateStorage.put(operation);
      current();
      prepared(operation);
      return { operation, result: await recover(operation, true) };
    }
    async function dressAll(page: { track: Track; value: unknown }[], onCovers?: (some: Track[]) => void): Promise<Track[]> {
      const done: Track[] = [];
      for (let at = 0; at < page.length; at += COVERS_AT_ONCE) {
        const some = await Promise.all(page.slice(at, at + COVERS_AT_ONCE).map(item => dressed(item.track, item.value)));
        done.push(...some);
        onCovers?.(some);
      }
      return done;
    }
    /**
     * One page of your private tracks, drawn without waiting on covers; `covered` is the same page once its covers are
     * read, and `onCovers` hears of them a few at a time as they arrive.
     */
    async function list(cursor?: string, onCovers?: (some: Track[]) => void): Promise<PrivatePage> {
      const did = current();
      try {
        // a cursor only comes from a first page that already passed the policy check
        if (!cursor) await policy();
        const result = await request('com.atproto.space.listRecords', { space: privateSpace(did), repo: did, collection: NSID.track, limit: '100', ...(cursor ? { cursor } : {}) });
        if (!object(result) || !Array.isArray(result.records) || (result.cursor !== undefined && typeof result.cursor !== 'string')) throw new PlainError('could not load all your tracks.');
        const page = result.records.map((item: unknown) => {
          if (!object(item) || item.collection !== NSID.track || typeof item.rkey !== 'string' || typeof item.cid !== 'string') throw new Error('invalid private record.');
          return { track: privateTrack(did, item.rkey, item.cid, item.value), value: item.value };
        });
        const tracks = page.map(item => item.track);
        return { tracks, cursor: result.cursor, covered: dressAll(page, onCovers) };
      } catch (error) {
        if (error instanceof PrivateRequestError && ['SpaceNotFound', 'RepoNotFound'].includes(error.code)) return { tracks: [], cursor: undefined, covered: Promise.resolve([]) };
        throw error;
      }
    }
    async function read(rkey: string) {
      const did = current();
      try {
        return await request('com.atproto.space.getRecord', { space: privateSpace(did), repo: did, collection: NSID.track, rkey });
      } catch (error) {
        if (error instanceof PrivateRequestError && ['RecordNotFound', 'SpaceNotFound', 'RepoNotFound'].includes(error.code)) return undefined;
        throw error;
      }
    }
    /** The track with the record it was read from. */
    async function open(rkey: string): Promise<{ track: Track; revision: TrackRevision } | undefined> {
      const did = current();
      const uri = `${privateSpace(did)}/${did}/${NSID.track}/${rkey}`;
      try {
        await policy();
        const record = await read(rkey);
        if (record === undefined) return;
        if (!object(record) || record.uri !== uri || typeof record.cid !== 'string') throw new PlainError('could not load this track.');
        return { track: await dressed(privateTrack(did, rkey, record.cid, record.value), record.value), revision: { uri, cid: record.cid, value: record.value } };
      } catch (error) {
        // a PDS without spaces holds no only-you tracks
        if (error instanceof PrivateRequestError && (['SpaceNotFound', 'RepoNotFound'].includes(error.code) || unsupportedErrors.has(error.code))) return;
        throw error;
      }
    }
    const track = async (rkey: string) => (await open(rkey))?.track;
    /**
     * Rewrites an only-you track in place, keeping every field the edits don't name. Nothing is written when they change nothing.
     */
    async function edit(rkey: string, edits: TrackEdits, revision: TrackRevision): Promise<TrackRevision> {
      const did = current();
      const uri = `${privateSpace(did)}/${did}/${NSID.track}/${rkey}`;
      const record = editedRecord(revision.value, edits);
      const { artwork } = edits;
      if (!artwork && sameRecord(record, revision.value)) return revision;
      if (!auth.privateEditing) throw new PlainError('sign in again to edit this track.');
      for (const [text, limit] of [[edits.title, 256], [edits.album, 256], [edits.description, 5000]] as const) {
        if (new TextEncoder().encode(text.trim()).length > limit) throw new PlainError('that text is too long. try a shorter version.');
      }
      if (artwork && (!(ARTWORK_TYPES as readonly string[]).includes(artwork.type) || !Number.isSafeInteger(artwork.size) || artwork.size <= 0 || artwork.size > MAX_ARTWORK_BYTES)) throw new PlainError('choose a PNG, JPEG, WebP, or GIF cover up to 10 MB.');
      await policy();
      if (artwork) {
        const image = await artwork.arrayBuffer();
        current();
        if (image.byteLength !== artwork.size) throw new PlainError('the selected cover changed. choose it again.');
        const cover = await request('com.atproto.repo.uploadBlob', undefined, imageUpload(image), artwork.type);
        if (!object(cover) || !object(cover.blob)) throw new PlainError('could not confirm the cover upload.');
        record.imageBlob = cover.blob;
        delete record.imageUrl;
      }
      // space putRecord has no swap, so look right before writing
      const found = await read(rkey);
      if (found === undefined) throw new PlainError('couldn’t find this track.');
      if (!object(found) || found.uri !== uri || revision.uri !== uri) throw new PlainError('could not load this track.');
      if (found.cid !== revision.cid) throw new TrackRevisionConflict();
      const saved = await request('com.atproto.space.putRecord', undefined, { space: privateSpace(did), repo: did, collection: NSID.track, rkey, record });
      if (!object(saved) || saved.uri !== uri || typeof saved.cid !== 'string') throw new PlainError('could not confirm the change. check the track before trying again.');
      return { uri, cid: saved.cid, value: record };
    }
    const deletion = privateDeletion({ owner, current, policy, allowed: auth.privateDeleting,
      pending: () => privateCreateStorage.load(current()),
      read,
      send: rkey => request('com.atproto.space.deleteRecord', undefined, { space: privateSpace(current()), repo: current(), collection: NSID.track, rkey }),
    });
    return { upload, recover, list, track, open, edit, deletion,
      pending: async () => privateCreateStorage.load(current()),
      archive: async (operation: PrivateCreate, archived: boolean) => { owned(operation); await privateCreateStorage.archive(operation, archived); },
      dismiss: async (operation: PrivateCreate, keepExisting = false) => {
        const result = await recover(operation);
        if (result.state !== 'accepted' && !(keepExisting && result.state === 'different')) throw new PlainError('check this attempt before dismissing it.');
        current(); await privateCreateStorage.delete(operation);
      },
    };
  }

  function ownsPrivateTrack(track: Track, did: string | null) {
    return !!did && track.artist.did === did && isPrivateTrack(track)
      && track.record.uri === `${privateSpace(did)}/${did}/${NSID.track}/${track.record.rkey}`;
  }

  return { privateSpace, privateTrack, privateArtwork, ownsPrivateTrack, privateCreate, samePrivateCreate, requirePrivatePolicy, privateDeletion, privatePds };
}

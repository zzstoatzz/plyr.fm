import type { ListDetail, ListSummary, Track } from '../api.ts';
import type { AuthConfig } from '../auth-config.ts';
import type { Auth } from '../auth-state.ts';
import { PlainError, sayFailure } from '../plain-error.ts';
import { CollectionOrderConflict } from './collection-order.ts';
import type { AlbumEntry } from './album-membership.ts';
import { fromSpaceWireDeep, spaceXrpcBody, spaceXrpcPath } from '../space-address.ts';
import { ownerTrackAddress } from '../track-access.ts';

// an only-you playlist is a list record in its own space, one space per playlist, managed
// by plyr.fm from the start so sharing it later is one invite, not a move. plyr.fm admits
// nobody into these spaces and never syncs them: only the owner's own client reads them,
// and nothing here ever tells plyr.fm a space address (no awaitRecord, no catalog change).

export const MAX_SPACE_PLAYLIST_ITEMS = 500;

type Subject = { uri: string; cid: string };
export type SpacePlaylistRecord = { $type: string; name: string; listType: 'playlist'; items: { subject: Subject }[]; createdAt: string; updatedAt?: string };
/** `raw` is the record as stored, so a write keeps fields other apps added */
type Found = { rkey: string; cid: string; value: SpacePlaylistRecord; raw?: Record<string, unknown> };

class SpaceRequestError extends PlainError {
  readonly code: string;
  constructor(code: string) { super('could not reach your playlists. try again.'); this.code = code; }
}
const missing = (error: unknown) => error instanceof SpaceRequestError && ['RecordNotFound', 'SpaceNotFound', 'RepoNotFound'].includes(error.code);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const RKEY = /^(?!\.{1,2}$)[a-zA-Z0-9._~:-]{1,512}$/;

export function createSpacePlaylists({ NSID, PLAYLIST_SPACE_TYPE, SPACE_MANAGING_APP }: Pick<AuthConfig, 'NSID' | 'PLAYLIST_SPACE_TYPE' | 'SPACE_MANAGING_APP'>) {
  const spaceOf = (owner: string, rkey: string) => `at://${owner}/space/${PLAYLIST_SPACE_TYPE}/${rkey}`;
  const uriOf = (owner: string, rkey: string) => `${spaceOf(owner, rkey)}/${owner}/${NSID.list}/${rkey}`;

  /** the playlist page's id for an only-you playlist: `did|rkey`, never a public `pls_` id */
  const idOf = (owner: string, rkey: string) => `${owner}|${rkey}`;
  const parseId = (id: string) => ownerTrackAddress(id);
  const isOnlyYou = (list: { record: { uri: string } }) => list.record.uri.includes(`/space/${PLAYLIST_SPACE_TYPE}/`);

  function record(value: unknown): SpacePlaylistRecord {
    if (!object(value) || value.$type !== NSID.list || value.listType !== 'playlist' || typeof value.name !== 'string'
      || typeof value.createdAt !== 'string' || !Array.isArray(value.items)) throw new PlainError('could not read this playlist.');
    const items = value.items.flatMap(item => object(item) && object(item.subject) && typeof item.subject.uri === 'string' && typeof item.subject.cid === 'string'
      ? [{ subject: { uri: item.subject.uri, cid: item.subject.cid } }] : []);
    return { $type: NSID.list, name: value.name, listType: 'playlist', items, createdAt: value.createdAt,
      ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}) };
  }

  function summary(owner: string, { rkey, cid, value }: Found, available = value.items.length): ListSummary {
    return {
      object: 'playlist', id: idOf(owner, rkey),
      record: { uri: uriOf(owner, rkey), cid, collection: NSID.list, rkey },
      metadata: { name: value.name, created_at: value.createdAt, updated_at: value.updatedAt ?? null },
      owner: { did: owner, profile: null },
      metrics: { member_count: value.items.length, available_count: available, total_plays: 0 },
    };
  }

  /** the detail page, its tracks resolved by the caller (public ones through the appview, only-you ones from the owner's space) */
  async function detail(owner: string, found: Found, resolve: (subjects: Subject[]) => Promise<Map<string, Track>>): Promise<ListDetail> {
    const tracks = found.value.items.length ? await resolve(found.value.items.map(item => item.subject)) : new Map<string, Track>();
    const members = found.value.items.map((item, position) => {
      const track = tracks.get(item.subject.uri) ?? null;
      return { position, subject: item.subject, availability: track ? 'available' as const : 'unavailable' as const, track };
    });
    const cover = members.find(member => member.track?.media?.artwork?.url)?.track?.media?.artwork?.url;
    return { ...summary(owner, found, members.filter(member => member.track).length), ...(cover ? { media: { artwork: { url: cover } } } : {}), members };
  }

  /** the signed-in owner's only-you playlists, read and written with their own space credential */
  function pds(auth: Auth<unknown>, getAuth: () => Auth<unknown>, newRkey: () => string) {
    const owner = auth.did;
    function current() {
      if (!owner || !auth.agent || getAuth().did !== owner || getAuth().rpc !== auth.rpc) throw new PlainError('account changed. return to the original account.');
      return owner;
    }
    function allowed() {
      if (!auth.playlistSpaces) throw new PlainError('sign in again to keep playlists only you can see.');
      return current();
    }
    async function request(method: string, params?: Record<string, string>, body?: object): Promise<unknown> {
      current();
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await auth.agent!.handle(spaceXrpcPath(method, params), {
          method: body ? 'POST' : 'GET', signal: controller.signal,
          ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(spaceXrpcBody(body)) } : {}),
        });
        const text = await response.text();
        const value: unknown = text ? fromSpaceWireDeep(JSON.parse(text)) : undefined;
        current();
        if (!response.ok) throw new SpaceRequestError(object(value) && typeof value.error === 'string' ? value.error : 'Unavailable');
        return value;
      } finally { clearTimeout(timer); }
    }
    function checkedRkey(rkey: string) {
      if (!RKEY.test(rkey)) throw new PlainError('could not find this playlist.');
      return rkey;
    }

    async function read(rkey: string): Promise<Found | undefined> {
      const did = allowed();
      try {
        const value = await request('com.atproto.space.getRecord', { space: spaceOf(did, checkedRkey(rkey)), repo: did, collection: NSID.list, rkey });
        if (!object(value) || value.uri !== uriOf(did, rkey) || typeof value.cid !== 'string') throw new PlainError('could not read this playlist.');
        return { rkey, cid: value.cid, value: record(value.value), raw: object(value.value) ? value.value : undefined };
      } catch (error) {
        if (missing(error)) return undefined;
        throw error;
      }
    }

    /** every only-you playlist, newest first; one that can't be read is left out rather than hiding the rest */
    async function spaces(): Promise<string[]> {
      const did = allowed();
      const rkeys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await request('com.atproto.space.listSpaces', { spaceDid: did, spaceType: PLAYLIST_SPACE_TYPE, limit: '100', ...(cursor ? { cursor } : {}) });
        if (!object(page) || !Array.isArray(page.spaces)) throw new PlainError('could not load your playlists.');
        for (const item of page.spaces) {
          const space = object(item) && typeof item.space === 'string' ? item.space : '';
          const prefix = `at://${did}/space/${PLAYLIST_SPACE_TYPE}/`;
          const rkey = space.startsWith(prefix) ? space.slice(prefix.length) : '';
          if (RKEY.test(rkey)) rkeys.push(rkey);
        }
        cursor = typeof page.cursor === 'string' && page.cursor !== cursor && page.spaces.length ? page.cursor : undefined;
      } while (cursor);
      return rkeys;
    }

    async function listed(): Promise<ListSummary[]> {
      const did = allowed(), rkeys = await spaces();
      const found: (Found | undefined)[] = [];
      for (let at = 0; at < rkeys.length; at += 8) {
        found.push(...await Promise.all(rkeys.slice(at, at + 8).map(rkey => read(rkey).catch(() => undefined))));
      }
      return found.flatMap(item => item ? [summary(did, item)] : [])
        .sort((a, b) => b.metadata.created_at.localeCompare(a.metadata.created_at));
    }

    /** deletes the playlist and its space; a space already gone counts as deleted */
    async function drop(rkey: string): Promise<void> {
      const did = allowed(), space = spaceOf(did, checkedRkey(rkey));
      try { await request('com.atproto.space.deleteSpace', undefined, { space }); }
      catch (error) { if (!missing(error)) throw error; }
    }

    async function create(name: string, first?: Track): Promise<ListSummary> {
      const did = allowed();
      const title = name.trim().slice(0, 64);
      if (!title) throw new PlainError('a playlist needs a name.');
      const rkey = newRkey(), space = spaceOf(did, rkey);
      await request('com.atproto.space.createSpace', undefined, { spaceType: PLAYLIST_SPACE_TYPE, skey: rkey, policy: { $type: 'com.atproto.managedspace.policy', managingApp: SPACE_MANAGING_APP } });
      const value: SpacePlaylistRecord = { $type: NSID.list, name: title, listType: 'playlist', items: first ? [{ subject: subjectOf(first) }] : [], createdAt: new Date().toISOString() };
      try {
        const result = await request('com.atproto.space.createRecord', undefined, { space, repo: did, collection: NSID.list, rkey, record: value });
        if (!object(result) || result.uri !== uriOf(did, rkey) || typeof result.cid !== 'string') throw new PlainError('could not confirm the playlist was saved.');
        return summary(did, { rkey, cid: result.cid, value });
      } catch (error) {
        // an empty space would never show anywhere, so it goes too
        await drop(rkey).catch(() => undefined);
        throw error;
      }
    }

    async function write(rkey: string, change: (value: SpacePlaylistRecord) => SpacePlaylistRecord | undefined): Promise<'saved' | 'present'> {
      const did = allowed();
      const found = await read(rkey);
      if (!found) throw new PlainError('this playlist is gone.');
      const next = change(found.value);
      if (!next) return 'present';
      if (next.items.length > MAX_SPACE_PLAYLIST_ITEMS) throw new PlainError(`playlists hold at most ${MAX_SPACE_PLAYLIST_ITEMS} tracks`);
      // space putRecord has no swap: the last write wins, as only the owner writes here
      const stored = Array.isArray(found.raw?.items) ? found.raw.items : [];
      const items = next.items.map(item => stored.find(entry => object(entry) && object(entry.subject) && entry.subject.uri === item.subject.uri) ?? item);
      await request('com.atproto.space.putRecord', undefined, { space: spaceOf(did, rkey), repo: did, collection: NSID.list, rkey,
        record: { ...found.raw, ...next, items, updatedAt: new Date().toISOString() } });
      return 'saved';
    }

    return {
      list: listed,
      read,
      create,
      add: (rkey: string, ...tracks: Track[]) => write(rkey, value => {
        const added = tracks.map(subjectOf).filter(subject => !value.items.some(item => item.subject.uri === subject.uri));
        return added.length ? { ...value, items: [...value.items, ...added.map(subject => ({ subject }))] } : undefined;
      }),
      remove: (rkey: string, trackUri: string) => write(rkey, value => ({ ...value, items: value.items.filter(item => item.subject.uri !== trackUri) })),
      reorder: (rkey: string, uris: string[]) => write(rkey, value => {
        const byUri = new Map(value.items.map(item => [item.subject.uri, item]));
        if (uris.length !== value.items.length || uris.some(uri => !byUri.has(uri))) throw new PlainError('this playlist changed elsewhere. reload it and try again.');
        return { ...value, items: uris.map(uri => byUri.get(uri)!) };
      }),
      /** a whole edit in one write: its name and what it holds, where a number is a place in `held`, the uris it held when the edit began */
      edit: (rkey: string, { name, held, entries }: { name: string; held: readonly string[]; entries: readonly AlbumEntry[] }) => write(rkey, value => {
        const title = name.trim().slice(0, 64);
        if (!title) throw new PlainError('a playlist needs a name.');
        if (held.length !== value.items.length || held.some((uri, at) => uri !== value.items[at].subject.uri)) throw new CollectionOrderConflict();
        return { ...value, name: title, items: entries.map(entry => typeof entry === 'number' ? value.items[entry] : { subject: subjectOf(entry) }) };
      }),
      rename: (rkey: string, name: string) => write(rkey, value => {
        const title = name.trim().slice(0, 64);
        if (!title) throw new PlainError('a playlist needs a name.');
        return { ...value, name: title };
      }),
      delete: drop,
      /** every only-you playlist and its space, for deleting the account */
      async deleteAll(): Promise<void> {
        for (const rkey of await spaces()) await drop(rkey);
      },
    };
  }

  function subjectOf(track: Track): Subject {
    if (!track.record.cid) throw new PlainError('this track can’t be added yet. try again in a moment.');
    return { uri: track.record.uri, cid: track.record.cid };
  }

  return { spaceOf, uriOf, idOf, parseId, isOnlyYou, record, summary, detail, pds };
}

/**
 * a playlist's tracks: public ones from the appview (it sees which tracks, never that they
 * make a playlist), the owner's only-you ones from their own space. a track neither answers
 * is left out, and the playlist shows it as unavailable.
 *
 * `own`: the owner's tracks in both places. one that went in or out of only you after it was added is found in the other
 * place, under the address the playlist holds.
 */
export async function resolveSubjects(subjects: Subject[], { tracks, privateTrack, own }: {
  tracks: (uris: string[]) => Promise<Track[]>;
  privateTrack?: (uri: string) => Promise<Track | undefined>;
  own?: { listed: string; hidden: string };
}): Promise<Map<string, Track>> {
  const found = new Map<string, Track>();
  const open = [...new Set(subjects.filter(subject => !subject.uri.includes('/space/')).map(subject => subject.uri))];
  const closed = [...new Set(subjects.filter(subject => subject.uri.includes('/space/')).map(subject => subject.uri))];
  for (let at = 0; at < open.length; at += 100) {
    for (const track of await tracks(open.slice(at, at + 100))) found.set(track.record.uri, track);
  }
  if (privateTrack) {
    await Promise.all(closed.map(async uri => { const track = await privateTrack(uri).catch(() => undefined); if (track) found.set(uri, track); }));
  }
  if (own && privateTrack) {
    const other = (from: string, to: string) => (uri: string) => !found.has(uri) && uri.startsWith(from) ? [{ uri, now: to + uri.slice(from.length) }] : [];
    await Promise.all(open.flatMap(other(own.listed, own.hidden)).map(async ({ uri, now }) => {
      const track = await privateTrack(now).catch(() => undefined);
      if (track) found.set(uri, track);
    }));
    const listed = closed.flatMap(other(own.hidden, own.listed));
    for (let at = 0; at < listed.length; at += 100) {
      const part = listed.slice(at, at + 100);
      const byUri = new Map((await tracks(part.map(item => item.now)).catch(() => [])).map(track => [track.record.uri, track]));
      for (const { uri, now } of part) { const track = byUri.get(now); if (track) found.set(uri, track); }
    }
  }
  return found;
}

export interface OnlyYouPlaylistsView { did?: string; data: readonly ListSummary[]; loading: boolean; error?: string }
const WAITING: OnlyYouPlaylistsView = { data: [], loading: true };
const SIGNED_OUT: OnlyYouPlaylistsView = { data: [], loading: false };

/**
 * the signed-in account's only-you playlists, read once per account and kept in memory
 * only: a sign-out or switch drops them, and they never go to disk.
 */
export function createOnlyYouPlaylists(load: (did: string) => Promise<ListSummary[]>) {
  let view: OnlyYouPlaylistsView = { data: [], loading: false };
  let request = 0;
  const listeners = new Set<() => void>();
  const set = (next: OnlyYouPlaylistsView) => { view = next; for (const listener of listeners) listener(); };
  return {
    // the same object until something changes, so React's external-store hooks don't loop
    // `enabled` false: the account can't keep them, so there is nothing to wait for
    snapshot: (did: string | null | undefined, enabled = true): OnlyYouPlaylistsView => !enabled ? SIGNED_OUT : did && view.did === did ? view : did ? WAITING : SIGNED_OUT,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** reads the list for `did`, or again when `fresh` */
    async open(did: string, fresh = false) {
      if (view.did === did && !fresh && (view.loading || !view.error)) return;
      const mine = ++request;
      set({ did, data: view.did === did ? view.data : [], loading: true });
      try {
        const data = await load(did);
        if (mine === request) set({ did, data, loading: false });
      } catch (failure) {
        if (mine === request) set({ did, data: view.did === did ? view.data : [], loading: false, error: sayFailure(failure, 'could not load your only-you playlists.') });
      }
    },
    put(did: string, list: ListSummary) {
      if (view.did !== did) return;
      set({ ...view, data: [list, ...view.data.filter(item => item.id !== list.id)] });
    },
    drop(did: string, id: string) {
      if (view.did !== did) return;
      set({ ...view, data: view.data.filter(item => item.id !== id) });
    },
    clear() { request++; set({ data: [], loading: false }); },
  };
}

export type SpacePlaylists = ReturnType<typeof createSpacePlaylists>;
export type SpacePlaylistPds = ReturnType<SpacePlaylists['pds']>;

import { playlistIdFromUri, type createApi, type ListDetail, type ListSummary, type Track } from '../api.ts';
import { readFollows } from '../home-network.ts';
import { createKeyedCache } from '../keyed-cache.ts';
import { sayFailure } from '../plain-error.ts';
import type { createPublicPds } from '../pds.ts';
import { createPlaylistMaker, type PlaylistMaker, type PlaylistWriter } from './playlist-maker.ts';
import { createPlaylistPicks, startingPicks, type People } from './playlist-picks.ts';
import type { SpacePlaylistPds } from './space-playlists.ts';

type Account = { did: string | null; rpc: unknown };
type PublicPds = Pick<ReturnType<typeof createPublicPds>, 'createPlaylist' | 'addToPlaylist' | 'renameCollection' | 'pendingCreates' | 'dismissCreate'>;
const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

/** Playlists being made or added to this session: saved through the client's own writers, started over on a sign-out or switch. */
export function createPlaylistMaking<A extends Account>({ getAuth, subscribeAuth, api, pds, space, onlyYou, onlyYouDetail, parseId, sayError, followed, popular }: {
  getAuth: () => A;
  subscribeAuth: (listener: () => void) => unknown;
  api: Pick<ReturnType<typeof createApi>, 'playlist' | 'playlistSuggestions' | 'actorLikes'>;
  pds: (account: A) => PublicPds | Promise<PublicPds>;
  space: (account: A) => Pick<SpacePlaylistPds, 'create' | 'add' | 'rename'>;
  onlyYou: { open(did: string, fresh?: boolean): unknown; put(did: string, list: ListSummary): void };
  onlyYouDetail: (account: A, rkey: string) => Promise<ListDetail | undefined>;
  parseId: (id: string) => { owner: string; rkey: string } | undefined;
  sayError: (message: string) => void;
  /** the newest from people someone follows */
  followed: (did: string) => Promise<Track[]>;
  popular: () => Promise<Track[]>;
}) {
  function publicWriter(account: A): PlaylistWriter {
    return {
      async create(name, first) {
        const open = await pds(account);
        const { uri } = await open.createPlaylist(name, first);
        void open.pendingCreates('playlist').then(operations => {
          const accepted = operations.find(operation => operation.uri === uri && operation.cid);
          return accepted && open.dismissCreate(accepted);
        }).catch(() => {});
        return { uri, id: playlistIdFromUri(uri) };
      },
      add: async (uri, tracks) => (await pds(account)).addToPlaylist(uri, ...tracks),
      rename: async (uri, name) => (await pds(account)).renameCollection(uri, name, 'playlist')
    };
  }
  function onlyYouWriter(account: A): PlaylistWriter {
    const own = space(account);
    const reread = () => { if (account.did) void onlyYou.open(account.did, true); };
    return {
      async create(name, first) {
        const list = await own.create(name, first);
        if (account.did) onlyYou.put(account.did, list);
        return { uri: list.record.uri, id: list.id };
      },
      add: (uri, tracks) => own.add(rkeyOf(uri), ...tracks).then(reread),
      rename: (uri, name) => own.rename(rkeyOf(uri), name).then(reread)
    };
  }

  // One of each, so the atlas and the playlist's own page add to the same one,
  // and a look at another playlist doesn't lose a name typed for a new one.
  let draft: PlaylistMaker | undefined;
  let filling: PlaylistMaker | undefined;
  let signedIn = getAuth().rpc;
  subscribeAuth(() => {
    if (getAuth().rpc === signedIn) return;
    signedIn = getAuth().rpc;
    draft = filling = undefined;
  });

  function start(from?: Parameters<typeof createPlaylistMaker>[0]['start']) {
    const account = getAuth();
    return createPlaylistMaker({
      writer: hidden => hidden ? onlyYouWriter(account) : publicWriter(account),
      failed: (failure, doing) => {
        if (getAuth().rpc === account.rpc) sayError(sayFailure(failure, doing === 'add' ? 'could not add that track. try again.' : 'could not save the name. try again.'));
      },
      start: from
    });
  }
  const open = (key: 'uri' | 'id', value: string) => [draft, filling].find(maker => maker?.snapshot().made?.[key] === value);

  /** The new playlist, picked up where it was left until its first track is saved. */
  const newPlaylist = (): PlaylistMaker => draft && !draft.snapshot().made ? draft : draft = start();

  function addingTo(list: ListDetail, hidden: boolean): PlaylistMaker {
    const { uri } = list.record;
    return open('uri', uri) ?? (filling = start({ name: list.metadata.name ?? '', onlyYou: hidden, made: { uri, id: list.id } }));
  }

  /** The playlist an atlas link names, if it is this account's to add to. */
  async function playlistFor(id: string): Promise<PlaylistMaker | undefined> {
    if (id === 'new') return newPlaylist();
    const known = open('id', id);
    if (known) return known;
    const account = getAuth();
    const address = parseId(id);
    if (address && address.owner !== account.did) return;
    const list = address ? await onlyYouDetail(account, address.rkey) : await api.playlist(id);
    if (list && list.owner.did === account.did && getAuth().rpc === account.rpc) return addingTo(list, !!address);
  }

  /** An edit changed the list, so what was added before it no longer says what's in it. */
  function doneAdding(uri: string) {
    if (draft?.snapshot().made?.uri === uri) draft = undefined;
    if (filling?.snapshot().made?.uri === uri) filling = undefined;
  }

  const people = createKeyedCache((did): Promise<People> =>
    readFollows(did, new AbortController().signal).then(follows => new Map(follows.map(follow => [follow.did, follow]))), { max: 2, freshFor: 600_000 });
  const playlistPicks = (did: string) => createPlaylistPicks({
    viewer: did,
    people: () => people.load(did),
    suggest: (query, signal) => api.playlistSuggestions({ ...query, limit: 14 }, signal).then(found => found.data),
    start: async () => startingPicks(...await Promise.all([
      api.actorLikes(did, { limit: 30 }).then(page => page.data, () => []),
      followed(did).catch(() => []),
      popular().catch(() => [])
    ]))
  });

  return { newPlaylist, addingTo, playlistFor, doneAdding, playlistPicks };
}

/** An owner's playlist with what was just added to it, until the catalog has those tracks too. */
export function withAdded(list: ListDetail, added: readonly Track[]): ListDetail {
  const held = new Set(list.members.map(member => member.subject.uri));
  const fresh = added.filter(track => !held.has(track.record.uri));
  return !fresh.length ? list : { ...list, members: [...list.members, ...fresh.map((track, at) => ({
    position: list.members.length + at, subject: { uri: track.record.uri, cid: track.record.cid ?? '' }, availability: 'available' as const, track
  }))] };
}

import { sayFailure } from '../plain-error.ts';
import type { ListSummary, Page, Track } from '../api.ts';
import { playlistIdFromUri } from '../record-ids.ts';

export interface OwnPlaylistsView { data: readonly ListSummary[]; cursor?: string; loading: boolean; error?: string }

type Edit = (data: readonly ListSummary[]) => ListSummary[];
/** `edits` are those made while a read is on its way: its answer is from before them. */
type Entry = OwnPlaylistsView & { at: number; revision: number; request: number; busy: boolean; edits: readonly Edit[] };
let requests = 0;

const empty: OwnPlaylistsView = { data: [], loading: true };

/** What the catalog would show as the cover: the track's own image, never its artist's avatar. */
const cover = (track: Track) => track.media?.artwork?.url ? { url: track.media.artwork.url } : null;

/**
 * The signed-in account's playlists, for the "add to playlist" picker, kept for the session so the
 * picker opens on its list instead of loading it every time. The picker's own adds and creates
 * update it in place; any other change to the account's collections (seen through the catalog
 * revision) or ten minutes going by makes the next open check again, quietly, behind the list it has.
 */
export function createOwnPlaylists(options: {
  fetch: (did: string, cursor?: string) => Promise<Page<ListSummary>>;
  revision: (did: string) => number;
  now?: () => number;
  freshFor?: number;
}) {
  const now = options.now ?? Date.now;
  const freshFor = options.freshFor ?? 10 * 60_000;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const patch = (did: string, change: Partial<Entry>) => {
    const entry = entries.get(did);
    if (entry) { entries.set(did, { ...entry, ...change }); emit(); }
  };

  async function load(did: string, cursor?: string) {
    const entry = entries.get(did)!;
    const request = ++requests;
    const revision = options.revision(did);
    // A first load shows that it is loading; checking again behind a list it already has does not.
    patch(did, { request, busy: true, edits: [], loading: !entry.data.length || !!cursor, error: undefined });
    try {
      const page = await options.fetch(did, cursor);
      if (entries.get(did)?.request !== request) return;
      const { data: had, edits, revision: latest } = entries.get(did)!;
      // A playlist made here can come back on a later page too (its date is the device's), so it is never listed twice.
      const data = cursor ? [...had, ...page.data.filter(list => !had.some(item => item.record.uri === list.record.uri))] : edits.reduce<readonly ListSummary[]>((data, edit) => edit(data), page.data);
      patch(did, { data, cursor: page.has_more ? page.next_cursor ?? undefined : undefined, loading: false, busy: false, at: cursor ? entries.get(did)!.at : now(), revision: edits.length ? latest : revision });
    } catch (failure) {
      if (entries.get(did)?.request !== request) return;
      patch(did, { loading: false, busy: false, error: entries.get(did)!.data.length && !cursor ? undefined : sayFailure(failure, 'could not load your playlists.') });
    }
  }

  function edit(did: string, change: Edit) {
    const entry = entries.get(did);
    if (!entry) return;
    // This was the account's latest change, and it is already applied here.
    patch(did, { data: change(entry.data), revision: options.revision(did), ...(entry.busy ? { edits: [...entry.edits, change] } : {}) });
  }

  return {
    snapshot: (did: string | null | undefined): OwnPlaylistsView => (did && entries.get(did)) || empty,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },

    /** The picker opened. */
    open(did: string) {
      const entry = entries.get(did);
      if (!entry) { entries.set(did, { ...empty, at: 0, revision: 0, request: 0, busy: false, edits: [] }); void load(did); return; }
      if (entry.busy) return;
      if (entry.error || options.revision(did) !== entry.revision || now() - entry.at > freshFor) void load(did);
    },
    more(did: string) {
      const entry = entries.get(did);
      if (entry?.cursor && !entry.busy) void load(did, entry.cursor);
    },
    /** After an error: a failed "more" asks for that page again, a failed first load starts over. */
    retry(did: string) {
      const entry = entries.get(did);
      if (entry && !entry.busy) void load(did, entry.data.length ? entry.cursor : undefined);
    },

    /** The track went into `uri`; 'present' changes nothing. */
    added(did: string, uri: string, track: Track) {
      const before = entries.get(did)?.data.find(list => list.record.uri === uri)?.metrics.member_count;
      edit(did, data => data.map(list => list.record.uri !== uri || before !== undefined && list.metrics.member_count > before ? list : {
        ...list,
        media: list.media?.artwork ? list.media : { artwork: cover(track) },
        metrics: { ...list.metrics, member_count: list.metrics.member_count + 1, available_count: list.metrics.available_count + 1 }
      }));
    },
    /** A new playlist with this track in it goes to the top. */
    created(did: string, uri: string, name: string, track: Track) {
      const [, , collection = '', rkey = ''] = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri) ?? [];
      const list: ListSummary = {
        object: 'playlist', id: playlistIdFromUri(uri), record: { uri, cid: '', collection, rkey },
        metadata: { name, created_at: new Date(now()).toISOString(), updated_at: null },
        owner: { did, profile: null }, media: { artwork: cover(track) },
        metrics: { member_count: 1, available_count: 1, total_plays: 0 }
      };
      edit(did, data => [list, ...data.filter(item => item.record.uri !== uri)]);
    },
    /** Sign-out or an account switch. */
    forget() { entries.clear(); emit(); }
  };
}

export type OwnPlaylists = ReturnType<typeof createOwnPlaylists>;

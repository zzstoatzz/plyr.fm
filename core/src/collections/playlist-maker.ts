import type { Track } from '../api.ts';

/** Where a playlist's changes are saved: a public list on the account's PDS, or a space only its owner reads. */
export interface PlaylistWriter {
  create(name: string, first: Track): Promise<MadePlaylist>;
  add(uri: string, tracks: Track[]): Promise<unknown>;
  rename(uri: string, name: string): Promise<unknown>;
}
export interface MadePlaylist { uri: string; id: string }

export interface PlaylistMakerView {
  name: string;
  onlyYou: boolean;
  /** undefined until its first track is saved */
  made?: MadePlaylist;
  /** what was added here, saved or on its way; for a playlist that already existed, not what it held before */
  tracks: readonly Track[];
  saving: boolean;
}

export const UNTITLED_PLAYLIST = 'untitled playlist';

/**
 * A playlist being filled, on whichever screen that happens. A track shows as added at once and is saved behind it;
 * the first one creates the playlist, so an idea that goes nowhere leaves nothing behind. Writes go one at a time
 * (each rewrites the whole list) and take everything added meanwhile with them. A track that can't be saved comes back out.
 */
export function createPlaylistMaker({ writer, failed, start }: {
  writer: (onlyYou: boolean) => PlaylistWriter;
  failed: (failure: unknown, doing: 'add' | 'rename') => void;
  start?: Partial<Pick<PlaylistMakerView, 'name' | 'onlyYou' | 'made'>>;
}) {
  let view: PlaylistMakerView = { name: '', onlyYou: false, tracks: [], saving: false, ...start };
  const saved = new Set<string>();
  let savedName = view.name;
  let wantedName = view.name;
  const listeners = new Set<() => void>();
  const set = (change: Partial<PlaylistMakerView>) => { view = { ...view, ...change }; for (const listener of listeners) listener(); };
  const has = (uri: string) => view.tracks.some(track => track.record.uri === uri);

  async function save() {
    if (view.saving) return;
    set({ saving: true });
    for (;;) {
      const waiting = view.tracks.filter(track => !saved.has(track.record.uri));
      const { made } = view;
      if (!waiting.length && (!made || wantedName === savedName)) break;
      const target = writer(view.onlyYou);
      try {
        if (!made) {
          const name = view.name.trim() || UNTITLED_PLAYLIST;
          savedName = wantedName = name;
          const created = await target.create(name, waiting[0]);
          saved.add(waiting[0].record.uri);
          set({ made: created });
        } else if (waiting.length) {
          await target.add(made.uri, waiting);
          for (const track of waiting) saved.add(track.record.uri);
        } else {
          const name = wantedName;
          await target.rename(made.uri, name);
          savedName = name;
        }
      } catch (failure) {
        if (waiting.length) set({ tracks: view.tracks.filter(track => !waiting.includes(track)) });
        else wantedName = savedName;
        failed(failure, waiting.length ? 'add' : 'rename');
      }
    }
    set({ saving: false });
  }

  return {
    snapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    has,
    add(track: Track) {
      if (has(track.record.uri)) return;
      set({ tracks: [...view.tracks, track] });
      void save();
    },
    /** What the name field holds; `keepName` saves it. */
    rename(name: string) { set({ name }); },
    keepName() {
      const name = view.name.trim();
      if (!name || (!view.made && !view.saving)) return;
      wantedName = name;
      void save();
    },
    /** Who can see it, while there is still nothing to move. */
    choose(onlyYou: boolean) { if (!view.made && !view.tracks.length) set({ onlyYou }); }
  };
}

export type PlaylistMaker = ReturnType<typeof createPlaylistMaker>;

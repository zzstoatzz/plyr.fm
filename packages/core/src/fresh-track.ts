import type { Track } from './api.ts';
import { isPrivateTrack } from './track-access.ts';

/** A read this long ago is read again the next time the track is shown. */
const FRESH_FOR = 30_000;
const KEEP = 64;

/** `at`: when the read this copy came from started. `asked`: when the newest read did. */
type Read = { track?: Track; at: number; asked: number; pending?: Promise<Track> };

/**
 * The track as the appview has it now. The queue keeps each track as it was when it was queued, across restarts too,
 * so now playing shows its counts and details through this instead of the queued copy.
 */
export function createFreshTracks({ fetchTrack, now = Date.now }: { fetchTrack(track: Track): Promise<Track>; now?(): number }) {
  const reads = new Map<string, Read>();
  const listeners = new Set<() => void>();
  function emit() { for (const listener of listeners) listener(); }
  /** The newest read of this track, or the copy given when there is none yet. */
  function fresh(track: Track): Track {
    const found = reads.get(track.id)?.track;
    return found && found.record.uri === track.record.uri ? found : track;
  }
  /** Reads the track again unless it was read in the last FRESH_FOR and no earlier than `since`; resolves to the newest copy either way. */
  function load(track: Track, since = -Infinity): Promise<Track> {
    if (isPrivateTrack(track)) return Promise.resolve(track);
    const read = reads.get(track.id);
    if (read?.pending && read.asked >= since) return read.pending;
    if (read?.track && read.at >= since && now() - read.at < FRESH_FOR) return Promise.resolve(fresh(track));
    const asked = now();
    const entry: Read = read ?? { at: 0, asked };
    entry.asked = asked;
    const pending = fetchTrack(track).then(next => {
      if (next.id === track.id && next.record.uri === track.record.uri && asked >= entry.at) { entry.track = next; entry.at = asked; emit(); }
      return fresh(track);
    }).finally(() => { if (entry.pending === pending) entry.pending = undefined; });
    entry.pending = pending;
    reads.delete(track.id);
    reads.set(track.id, entry);
    if (reads.size > KEEP) reads.delete(reads.keys().next().value!);
    return pending;
  }
  return { fresh, load, subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; } };
}

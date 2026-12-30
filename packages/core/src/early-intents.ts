import type { Track } from './api.ts';
import { recordPlayback, type DiagnosticFields } from './playback-diagnostics.ts';
import { MAX_QUEUE_TRACKS } from './queue-state.ts';
import { isPrivateTrack } from './track-access.ts';

export type EarlyIntent = { kind: 'play'; track: Track; collection?: Track[]; label?: string }
  | { kind: 'enqueue'; track: Track } | { kind: 'enqueueCollection'; tracks: Track[]; label?: string; owner?: string };
type EarlyPlay = Extract<EarlyIntent, { kind: 'play' }>;

/** How long a play waits for the account queue to start before it plays on this device instead. */
export const EARLY_PLAY_LIMIT_MS = 6_000;

/**
 * Intents made before the account's queue session has started. A play holds the
 * player in its loading state, so it carries a deadline: if the session hasn't
 * started by then (a stalled sign-in restore, or a session that failed to start),
 * the play is handed to `expire` and leaves the queue instead of spinning forever.
 */
export class EarlyIntents {
  private intents: EarlyIntent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly expire: (intent: EarlyPlay) => void;
  private readonly limit: number;
  private readonly context: () => DiagnosticFields;

  constructor(expire: (intent: EarlyPlay) => void, limit = EARLY_PLAY_LIMIT_MS, context: () => DiagnosticFields = () => ({})) {
    this.expire = expire;
    this.limit = limit;
    this.context = context;
  }

  get length() { return this.intents.length; }
  hasPlay() { return this.intents.some(intent => intent.kind === 'play'); }

  /** Replaces any earlier play, and restarts the deadline. */
  play(intent: Omit<EarlyPlay, 'kind'>) {
    this.intents = this.intents.filter(item => item.kind !== 'play');
    const play: EarlyPlay = { kind: 'play', ...intent };
    this.intents.push(play);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.intents.includes(play)) return;
      this.intents = this.intents.filter(item => item !== play);
      recordPlayback('early play expired', { track: isPrivateTrack(play.track) ? 'private' : play.track.id, ...this.context() });
      this.expire(play);
    }, this.limit);
  }

  enqueue(track: Track, cap = 64) {
    if (this.intents.length < cap && this.queuedTracks() < MAX_QUEUE_TRACKS) this.intents.push({ kind: 'enqueue', track });
  }

  hasCollection(owner: string) {
    return this.intents.some(intent => intent.kind === 'enqueueCollection' && (intent.owner === undefined || intent.owner === owner));
  }

  retainCollectionsFor(owner: string) {
    this.intents = this.intents.filter(intent => intent.kind !== 'enqueueCollection' || intent.owner === undefined || intent.owner === owner);
  }

  enqueueCollection(tracks: Track[], owner?: string, label?: string): boolean {
    if (this.queuedTracks() + tracks.length > MAX_QUEUE_TRACKS) return false;
    this.intents.push({ kind: 'enqueueCollection', tracks, ...(label ? { label } : {}), ...(owner === undefined ? {} : { owner }) });
    return true;
  }

  private queuedTracks() {
    return this.intents.reduce((count, intent) => count + (intent.kind === 'enqueueCollection' ? intent.tracks.length : Number(intent.kind === 'enqueue')), 0);
  }

  /** Every pending intent, in order; the queue is empty afterwards. */
  drain(): EarlyIntent[] {
    clearTimeout(this.timer);
    this.timer = undefined;
    return this.intents.splice(0);
  }
}

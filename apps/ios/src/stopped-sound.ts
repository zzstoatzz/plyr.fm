/** A slow connection usually catches up sooner than this. */
export const STOPPED_MS = 4_000;
export const ASK_AGAIN_MS = 10_000;

/**
 * Notices sound that should be playing but isn't getting anywhere. When a track's audio stops being served partway, iOS plays
 * what it has and then waits for the rest: no error, no event, for as long as it's left alone. True when that has gone on long
 * enough to ask whether the track is still there, and again now and then for as long as it lasts.
 */
export class StoppedSound {
  private place: { source: number; position: number; askAt: number } | undefined;

  /** Call about once a second: `sounding` is false while it's paused, loading or over. */
  tick(now: number, { source, position, sounding }: { source: number; position: number; sounding: boolean }): boolean {
    if (!sounding) { this.place = undefined; return false; }
    if (this.place?.source !== source || Math.abs(this.place.position - position) > 0.05) {
      this.place = { source, position, askAt: now + STOPPED_MS };
      return false;
    }
    if (now < this.place.askAt) return false;
    this.place.askAt = now + ASK_AGAIN_MS;
    return true;
  }
}

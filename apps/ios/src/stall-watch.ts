// A JS thread that is busy can't notice it while it's busy, but its timers come back late. A 1s tick that keeps
// arriving late means taps are queueing behind work; the app reports that, with the playback trail, once it answers again.

export interface Stall { busyMs: number; windowMs: number; longestMs: number }

const tickMs = 1_000;
const windowMs = 10_000;
/** Half the window spent late reads as "frozen" to a person tapping. */
const busyLimit = windowMs / 2;
const longLimit = 3_000;

export class StallWatch {
  private last: number | undefined;
  private lags: { at: number; lag: number }[] = [];
  private reportedAt = -Infinity;
  private readonly quietMs: number;

  constructor(quietMs = 5 * 60_000) { this.quietMs = quietMs; }

  /** Call on every tick with the time and whether the app stayed in the foreground since the last one. */
  tick(now: number, foreground: boolean): Stall | undefined {
    const previous = this.last;
    this.last = now;
    // a suspended or backgrounded app's timers stop on purpose; that gap isn't a stall
    if (!foreground || previous === undefined) { this.lags = []; return; }
    const lag = Math.max(0, now - previous - tickMs);
    this.lags = this.lags.filter(entry => now - entry.at < windowMs);
    this.lags.push({ at: now, lag });
    const busyMs = this.lags.reduce((sum, entry) => sum + entry.lag, 0);
    const longestMs = Math.max(...this.lags.map(entry => entry.lag));
    if (busyMs < busyLimit && longestMs < longLimit) return;
    if (now - this.reportedAt < this.quietMs) return;
    this.reportedAt = now;
    this.lags = [];
    return { busyMs, windowMs, longestMs };
  }

  static get tickMs() { return tickMs; }
}

export function describeStall(stall: Stall) {
  return `app busy ${(stall.busyMs / 1000).toFixed(1)}s of ${stall.windowMs / 1000}s, longest ${(stall.longestMs / 1000).toFixed(1)}s`;
}

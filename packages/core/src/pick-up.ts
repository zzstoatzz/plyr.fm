/** Waits before each try at a song whose audio stopped coming, about 40 s in all. */
export const PICK_UP_DELAYS_MS = [500, 1500, 3000, 6000, 10_000, 20_000] as const;
/** Sound that got this far past the last break was fine again: the next break gets every try. */
const HEARD_AGAIN_S = 5;

/** `failed` is worth another try; `said` and `superseded` are not. */
export type PickUpLoad = 'ready' | 'failed' | 'said' | 'superseded';

export interface PickUpPlayer {
  /** Still the song that broke, still meant to be playing on this device. */
  wanted(): boolean;
  /** Shows it loading. Called before every wait and every try. */
  waiting(): void;
  /** Loads the song again without starting it. The last try says what went wrong itself. */
  load(last: boolean): Promise<PickUpLoad>;
  /** The audio is back: goes to the place it broke off, or where it was dragged since, and plays. */
  resume(): Promise<void>;
  /** No tries left. */
  giveUp(): void;
  /** Nobody wants it any more: shows it paused. */
  dropped(): void;
}

/**
 * Gets a song going again after its audio broke off partway, usually because the connection dropped. It only ever goes on
 * with what the listener left playing: `stop` it when they pause, and it ends by itself once `wanted` says no.
 */
export class PickUp {
  private tries = 0;
  private broke: { id: string; seconds: number } | undefined;
  private run: object | undefined;
  private wake: (() => void) | undefined;

  /** Between the break and the sound coming back, when the song still counts as playing. */
  get active() { return this.run !== undefined; }

  async start(id: string, seconds: number, player: PickUpPlayer): Promise<void> {
    this.stop();
    if (this.broke?.id !== id || Math.abs(seconds - this.broke.seconds) > HEARD_AGAIN_S) this.tries = 0;
    this.broke = { id, seconds };
    const run = this.run = {};
    const on = () => this.run === run && player.wanted();
    try {
      while (this.tries < PICK_UP_DELAYS_MS.length) {
        const delay = PICK_UP_DELAYS_MS[this.tries++];
        player.waiting();
        await this.wait(delay);
        if (!on()) { player.dropped(); return; }
        player.waiting();
        const loaded = await player.load(this.tries === PICK_UP_DELAYS_MS.length);
        if (loaded === 'superseded' || loaded === 'said') return;
        if (!on()) { player.dropped(); return; }
        if (loaded === 'ready') { await player.resume(); return; }
      }
      player.giveUp();
    } finally { if (this.run === run) this.run = undefined; }
  }

  stop() {
    this.run = undefined;
    this.wake?.();
  }

  /** The connection is back: tries now instead of at the end of the wait. */
  now() { if (this.active) this.wake?.(); }

  private wait(ms: number) {
    return new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); if (this.wake === done) this.wake = undefined; resolve(); };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }
}

/** How long a song gets to make its first sound after play. */
export const SILENT_MS = 15_000;
/** A wait this much over `SILENT_MS` means the phone was asleep, and the listener may be back hours later. */
const ASLEEP_MS = 5_000;

/**
 * What to do about a song that was asked to play and made no sound. `again` loads it fresh and plays it. `stop` says so
 * and waits for a press: nothing may start by itself after the phone slept, or once it was paused outside the app.
 */
export function afterSilence({ waitedMs, paused }: { waitedMs: number; paused: boolean }): 'again' | 'stop' {
  return paused || waitedMs > SILENT_MS + ASLEEP_MS ? 'stop' : 'again';
}

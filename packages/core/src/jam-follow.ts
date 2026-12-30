/** Further off than this is worth a jump. Two devices in one room echo sooner, but a jump is always heard. */
export const CLOSE = 0.35;
/** The sound has to move on its own this long before it says anything: a jump reads as perfect until the sound really starts. */
const STEADY_MS = 1_000;
const MOST_LEAD = 2;

/**
 * Keeps one player in step with a jam. Every jump stops the sound for a moment, and how long depends on the browser, the
 * network and the speaker, so each landing teaches the next jump how far ahead to aim. Jumps that don't help come less and
 * less often: being a little behind is better than sound that keeps cutting out.
 */
export function createJamFollower() {
  let lead = 0;
  let jumps = 0;
  let jumpedAt = -Infinity;
  let learning = false;
  let last: { position: number; at: number } | undefined;
  let steadySince: number | undefined;

  /** The sound was moved, or stopped: what it reads next says nothing yet. */
  function unsettle() { last = undefined; steadySince = undefined; }

  return {
    /** How many seconds ahead to aim, for the sound to come out in step. */
    lead: () => lead,
    unsettle,
    jumped() { unsettle(); learning = true; },
    /** Where the sound is and where the jam is, in seconds, at a time in ms. True when it should jump. */
    judge(position: number, room: number, at: number): boolean {
      const before = last;
      if (before && at - before.at < 20) return false;
      last = { position, at };
      if (!before) return false;
      const moved = position - before.position, passed = (at - before.at) / 1000;
      if (moved < passed * 0.5 - 0.1 || moved <= 0 || moved > passed * 1.5 + 0.1) { steadySince = undefined; return false; }
      steadySince ??= before.at;
      if (at - steadySince < STEADY_MS) return false;
      const late = room - position;
      if (learning) { learning = false; lead = Math.min(MOST_LEAD, Math.max(0, lead + late)); }
      if (Math.abs(late) <= CLOSE) { if (at - jumpedAt > 30_000) jumps = 0; return false; }
      if (at - jumpedAt < (jumps < 2 ? 0 : Math.min(60_000, 5_000 * 2 ** (jumps - 2)))) return false;
      jumps++;
      jumpedAt = at;
      return true;
    },
  };
}

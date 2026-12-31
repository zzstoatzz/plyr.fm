// How far a thumb moves the chapters in the pill, counted in chapters. ChapterWheel draws it.

/** Points of thumb per chapter at an easy pace, whatever the text size: a long mix shouldn't need a longer thumb. */
export const STEP = 30;

/** A slow thumb goes chapter by chapter; a quick one covers up to three times the ground, so a long mix fits in one drag. */
export function pace(velocity: number) {
  return 1 + 2 * Math.max(0, Math.min(1, (Math.abs(velocity) - 250) / 1000));
}

/** Where the chapters are drawn for a thumb at `at`: each one holds on a little before giving way to the next, and past
 *  either end they stretch without going anywhere. */
export function drawnAt(at: number, count: number) {
  const last = count - 1;
  if (at < 0) return -stretch(-at);
  if (at > last) return last + stretch(at - last);
  const nearest = Math.round(at), off = at - nearest;
  return nearest + Math.sign(off) * (2 * Math.abs(off)) ** 1.7 / 2;
}
const stretch = (past: number) => 0.4 * past / (past + 1);

/** The chapter a flick comes to rest on. */
export function restsOn(at: number, velocity: number, count: number) {
  return clampTo(Math.round(at - velocity * 0.18 / STEP), count);
}

export const clampTo = (index: number, count: number) => Math.max(0, Math.min(count - 1, index));

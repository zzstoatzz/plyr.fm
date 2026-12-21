/** Now playing gives each name one line; a name wider than its line glides through it on a loop instead of wrapping. */
export type MarqueePlan = { gap: number; distance: number; holdMs: number; travelMs: number };

const gap = 40;
const pointsPerSecond = 32;
const holdMs = 2200;

/** null when the text fits (or motion is reduced): render it on one line with an ellipsis. */
export function marqueePlan(textWidth: number, boxWidth: number, reduceMotion = false): MarqueePlan | null {
  if (reduceMotion || boxWidth <= 0 || textWidth <= boxWidth + 1) return null;
  const distance = Math.ceil(textWidth + gap);
  return { gap, distance, holdMs, travelMs: Math.round(distance / pointsPerSecond * 1000) };
}

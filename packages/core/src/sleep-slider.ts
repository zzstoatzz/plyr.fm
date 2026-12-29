/** The shortest and longest sleep timer the slider sets. */
export const SLEEP_MIN = 5;
export const SLEEP_MAX = 360;

/** The slider's labelled stops. */
export const sleepMarks = [
  { minutes: 5, label: '5m' }, { minutes: 30, label: '30m' }, { minutes: 60, label: '1h' },
  { minutes: 120, label: '2h' }, { minutes: 240, label: '4h' }, { minutes: 360, label: '6h' },
] as const;

/** How far a slow finger moves for one minute. */
const POINTS_PER_MINUTE = 4;

// The app runs these on its UI thread, which the 'worklet' lines ask for; elsewhere they do nothing.
function clamp(value: number, low: number, high: number) {
  'worklet';
  return Math.max(low, Math.min(high, value));
}

function ease(value: number, low: number, high: number) {
  'worklet';
  const along = clamp((value - low) / (high - low), 0, 1);
  return along * along * (3 - 2 * along);
}

/** Where a length sits along the slider, 0 to 1. Short ones get more room: halfway is about an hour and a half. */
export function sleepPosition(minutes: number) {
  'worklet';
  return Math.sqrt((clamp(minutes, SLEEP_MIN, SLEEP_MAX) - SLEEP_MIN) / (SLEEP_MAX - SLEEP_MIN));
}

export function sleepMinutesAt(position: number) {
  'worklet';
  return SLEEP_MIN + (SLEEP_MAX - SLEEP_MIN) * clamp(position, 0, 1) ** 2;
}

/**
 * One step of a drag, in unrounded minutes. A quick finger carries the thumb with it; a slow one counts single minutes,
 * so the thumb falls behind and a quick move brings it back. `x` runs from 0 to `width`, `speed` is points per second,
 * and `grab` is how far from the thumb's middle the finger took hold.
 */
export function dragSleep(minutes: number, { x, dx, speed, grab, width }: { x: number; dx: number; speed: number; grab: number; width: number }) {
  'worklet';
  if (!dx || width <= 0) return minutes;
  const position = sleepPosition(minutes);
  const finger = clamp((x - grab) / width, 0, 1);
  const carried = clamp(position + dx / width, 0, 1);
  const quick = sleepMinutesAt(carried + (finger - carried) * ease(speed, 250, 600) * 0.5);
  const slow = minutes + dx / POINTS_PER_MINUTE;
  const steady = slow + (quick - slow) * ease(speed, 50, 160);
  // a thumb left behind still has to reach the end before the finger runs out of slider, without a jump
  const room = (dx > 0 ? width - x : x) + 8;
  const reach = sleepMinutesAt(position + dx * (dx > 0 ? 1 - position : position) / Math.max(room, 4));
  const next = steady + (reach - steady) * (1 - ease(room, 0, 30));
  return clamp(dx > 0 ? Math.max(next, minutes) : Math.min(next, minutes), SLEEP_MIN, SLEEP_MAX);
}

/** The lit part of the slider's moon as an SVG path around 0,0: a crescent at the shortest length, full at the longest. */
export function moonPath(minutes: number, radius: number) {
  const lit = 0.14 + 0.86 * sleepPosition(minutes);
  return `M0 ${-radius}A${radius} ${radius} 0 0 1 0 ${radius}A${Math.abs(1 - 2 * lit) * radius} ${radius} 0 0 ${lit < 0.5 ? 0 : 1} 0 ${-radius}Z`;
}

/** The length in words, for screen readers. */
export function sleepWords(minutes: number) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && `${hours} ${hours === 1 ? 'hour' : 'hours'}`, rest && `${rest} ${rest === 1 ? 'minute' : 'minutes'}`].filter(Boolean).join(' ');
}

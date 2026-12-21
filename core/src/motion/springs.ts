/**
 * The app's motion timing, shared by web and iOS. Every movement uses one of these springs and every
 * appearance one of these fades, so the two clients move on the same curves. `settle` is the default.
 *
 * A spring is described the way designers tune it: how long it takes to reach rest, and how much it
 * overshoots (0 = none). Each client turns that into its own engine's terms with the helpers below.
 */
export interface Spring { readonly duration: number; readonly bounce: number }

export const springs = {
  /** Toggles, hearts, play state: quick and flat. */
  snap: { duration: 0.25, bounce: 0 },
  /** Most morphs, sheets and reflows. The default. */
  settle: { duration: 0.42, bounce: 0.12 },
  /** Big cross-screen moves, like the player opening. */
  soft: { duration: 0.6, bounce: 0.2 },
} as const satisfies Record<string, Spring>;

export type SpringName = keyof typeof springs;

/** Opacity-only changes, in ms. `calm` is also what every morph becomes under reduced motion. */
export const fades = { quick: 120, calm: 220, slow: 400 } as const;

export type FadeName = keyof typeof fades;

/** Hover and press feedback, in ms. Not a movement, so it is a plain ease rather than a spring. */
export const feedback = { ms: 120, easing: 'ease' } as const;

const resolve = (spring: Spring | SpringName): Spring => typeof spring === 'string' ? springs[spring] : spring;

/** Mass-1 physics for engines that take stiffness and damping (React Native Animated.spring, Reanimated). */
export function springPhysics(spring: Spring | SpringName) {
  const { duration, bounce } = resolve(spring);
  const omega = 2 * Math.PI / duration;
  const ratio = 1 - Math.max(0, Math.min(0.95, bounce));
  return { mass: 1, stiffness: omega * omega, damping: 2 * ratio * omega, dampingRatio: ratio };
}

/** Progress (0 → 1, may overshoot) of a spring released from rest at 0 toward 1, `t` seconds in. */
export function springAt(spring: Spring | SpringName, t: number) {
  const { stiffness, dampingRatio: ratio } = springPhysics(spring);
  const omega = Math.sqrt(stiffness);
  if (t <= 0) return 0;
  if (ratio >= 1) return 1 - Math.exp(-omega * t) * (1 + omega * t);
  const damped = omega * Math.sqrt(1 - ratio * ratio);
  return 1 - Math.exp(-ratio * omega * t) * (Math.cos(damped * t) + (ratio * omega / damped) * Math.sin(damped * t));
}

/** Seconds until the spring is visually at rest (within 0.2% and no longer swinging past it). */
export function settleTime(spring: Spring | SpringName) {
  const { stiffness, dampingRatio: ratio } = springPhysics(spring);
  const decay = ratio * Math.sqrt(stiffness);
  let t = resolve(spring).duration * 0.5;
  while (t < 5 && Math.abs(1 - springAt(spring, t)) + Math.exp(-decay * t) > 0.002) t += 0.005;
  return t;
}

/** Duration (ms) and an easing over 0 → 1 of that duration: what Svelte transitions and timed animations take. */
export function springEase(spring: Spring | SpringName = 'settle') {
  const seconds = settleTime(spring);
  return { duration: Math.round(seconds * 1000), easing: (t: number) => t >= 1 ? 1 : springAt(spring, t * seconds) };
}

/** Duration (ms) and a CSS `linear()` easing sampled from the spring, for CSS transitions and WAAPI. */
export function springCss(spring: Spring | SpringName = 'settle', points = 40) {
  const { duration, easing } = springEase(spring);
  const stops = Array.from({ length: points + 1 }, (_, i) => Number(easing(i / points).toFixed(4)));
  return { duration, easing: `linear(${stops.join(', ')})` };
}

/**
 * CSS custom properties for the root element, so stylesheets use tokens instead of raw curves:
 * `transition: transform var(--spring-settle-ms) var(--spring-settle)`, `opacity var(--fade-quick)`.
 */
export function motionCssVars(): Record<string, string> {
  const vars: Record<string, string> = { '--feedback': `${feedback.ms}ms` };
  for (const name of Object.keys(springs) as SpringName[]) {
    const { duration, easing } = springCss(name);
    vars[`--spring-${name}`] = easing;
    vars[`--spring-${name}-ms`] = `${duration}ms`;
  }
  for (const name of Object.keys(fades) as FadeName[]) vars[`--fade-${name}`] = `${fades[name]}ms`;
  return vars;
}

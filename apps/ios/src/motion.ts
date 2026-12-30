// The iOS side of core/motion: every Animated run in the app goes through these, so it moves on the same springs
// and fades as the web app. Pass `reduce` (theme.reduceMotion) and movement lands at once.
import { Animated, Easing, LayoutAnimation } from 'react-native';
import { fades, springEase, springPhysics, type FadeName, type SpringName } from '@plyr/next-core/motion/springs';

export { fades };

type Options = { reduce?: boolean; useNativeDriver?: boolean; isInteraction?: boolean };

/** Animated.spring config for a core spring, for callers that add their own options (velocity, clamping). */
export function springConfig(name: SpringName = 'settle') {
  const { stiffness, damping, mass } = springPhysics(name);
  return { stiffness, damping, mass };
}

/** Moves `value` to `toValue` on a core spring. */
export function spring(value: Animated.Value, toValue: number, name: SpringName = 'settle', { reduce, useNativeDriver = true, isInteraction }: Options = {}) {
  if (reduce) return Animated.timing(value, { toValue, duration: 0, useNativeDriver, isInteraction });
  return Animated.spring(value, { toValue, ...springConfig(name), useNativeDriver, isInteraction });
}

/**
 * The same spring as a timed run along its curve (exactly the curve the web gets). For values the native driver
 * can't move, like a height or width, where a physics spring would run on the JS thread anyway.
 */
export function springTiming(value: Animated.Value, toValue: number, name: SpringName = 'settle', { reduce, useNativeDriver = true, isInteraction }: Options = {}) {
  const { duration, easing } = springEase(name);
  return Animated.timing(value, { toValue, duration: reduce ? 0 : duration, easing, useNativeDriver, isInteraction });
}

/** Opacity-only changes. */
export function fade(value: Animated.Value, toValue: number, name: FadeName = 'calm', { reduce, useNativeDriver = true, isInteraction }: Options = {}) {
  return Animated.timing(value, { toValue, duration: reduce ? 0 : fades[name], easing: Easing.out(Easing.quad), useNativeDriver, isInteraction });
}

/** Something on its way out (a swiped row, a dismissed toast): it speeds up as it goes. */
export function leave(value: Animated.Value, toValue: number, duration: number = fades.calm, { reduce, useNativeDriver = true, isInteraction }: Options = {}) {
  return Animated.timing(value, { toValue, duration: reduce ? 0 : duration, easing: Easing.in(Easing.quad), useNativeDriver, isInteraction });
}

/** A choreographed timeline (keyframes laid out over 0 → 1 with interpolate): a flat ease, never a spring, so beats land on time. */
export function timeline(value: Animated.Value, toValue: number, duration: number, { reduce, useNativeDriver = true, isInteraction }: Options = {}) {
  return Animated.timing(value, { toValue, duration: reduce ? 0 : duration, easing: Easing.inOut(Easing.quad), useNativeDriver, isInteraction });
}

/** Call right before a state change that moves things: they ease to their new places instead of jumping. */
export function easeLayout({ reduce }: { reduce?: boolean } = {}) {
  if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.create(springEase('settle').duration, 'easeInEaseOut', 'opacity'));
}

/** The back-and-forth of a looping loader. */
export const wave = Easing.inOut(Easing.sin);

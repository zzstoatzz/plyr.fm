import { fades, springEase, type Spring, type SpringName } from './springs.ts';

/** A measured shape: its rect in one coordinate space, and its corner radius. */
export interface Box { x: number; y: number; width: number; height: number; radius?: number }

/** How to draw the end shape so it looks like `p` of the way from the start shape (p = 0 start, 1 end). */
export interface MorphFrame { translateX: number; translateY: number; scaleX: number; scaleY: number; radiusX: number; radiusY: number }

const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

export function lerpBox(from: Box, to: Box, p: number): Box {
  return { x: lerp(from.x, to.x, p), y: lerp(from.y, to.y, p), width: lerp(from.width, to.width, p),
    height: lerp(from.height, to.height, p), radius: lerp(from.radius ?? 0, to.radius ?? 0, p) };
}

/**
 * FLIP: the element sits at `to`; this transform (origin top left) draws it over the in-between box.
 * The corner radius is divided by the scale on each axis so rounded corners stay round while scaling.
 */
export function morphFrame(from: Box, to: Box, p: number): MorphFrame {
  const box = lerpBox(from, to, p);
  const scaleX = box.width / (to.width || 1), scaleY = box.height / (to.height || 1);
  const radius = box.radius ?? 0;
  return { translateX: box.x - to.x, translateY: box.y - to.y, scaleX, scaleY,
    radiusX: scaleX ? radius / scaleX : 0, radiusY: scaleY ? radius / scaleY : 0 };
}

export function frameTransform(frame: MorphFrame) {
  return `translate(${frame.translateX}px, ${frame.translateY}px) scale(${frame.scaleX}, ${frame.scaleY})`;
}

export function frameRadius(frame: MorphFrame) {
  return `${frame.radiusX}px / ${frame.radiusY}px`;
}

/**
 * Keyframes that morph an element now laid out at `to` from where `from` was, timed by a spring.
 * The spring is baked into the keyframe offsets, so play them with linear easing. Matched parts morph;
 * parts only in one state should fade with `crossfadeTiming`.
 */
export function morphKeyframes(from: Box, to: Box, spring: Spring | SpringName = 'settle', steps = 30) {
  const { duration, easing } = springEase(spring);
  const frames = Array.from({ length: steps + 1 }, (_, i) => {
    const frame = morphFrame(from, to, easing(i / steps));
    return { offset: i / steps, transform: frameTransform(frame), borderRadius: frameRadius(frame), transformOrigin: '0 0' };
  });
  return { duration, frames };
}

/**
 * When the parts that exist in only one state fade, as fractions of the morph's duration: leaving parts
 * go early, arriving parts come in once the shape is mostly there.
 */
export function crossfadeTiming(duration: number) {
  return {
    leave: { delay: 0, duration: Math.round(duration * 0.3) },
    arrive: { delay: Math.round(duration * 0.35), duration: Math.round(duration * 0.55) },
  };
}

/** Under reduced motion every morph becomes this plain crossfade. */
export const reducedMorph = { duration: fades.calm } as const;

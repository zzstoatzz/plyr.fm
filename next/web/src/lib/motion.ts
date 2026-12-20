// The web side of core/motion. CSS uses the custom properties from motion.css; script uses these.
import { fades, springCss, springEase, type SpringName } from '@plyr/next-core/motion/springs';
import { crossfadeTiming, morphKeyframes, reducedMorph, type Box } from '@plyr/next-core/motion/morph';
import { fly as svelteFly, fade as svelteFade, type FlyParams, type FadeParams } from 'svelte/transition';
import { flip as svelteFlip, type FlipParams } from 'svelte/animate';

export { fades };

export const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

export function reducedMotion() {
	return typeof matchMedia === 'function' && matchMedia(reducedMotionQuery).matches;
}

/** Duration + easing for a Svelte transition or animation; instant under reduced motion. */
export function spring(name: SpringName = 'settle') {
	const timing = springEase(name);
	return reducedMotion() ? { ...timing, duration: 0 } : timing;
}

/** Duration + CSS easing for element.animate(); instant under reduced motion. */
export function springAnimation(name: SpringName = 'settle'): KeyframeAnimationOptions {
	const { duration, easing } = springCss(name);
	// element.animate() throws on an easing the browser can't parse; linear() needs Safari 17.2+.
	return { duration: reducedMotion() ? 0 : duration, easing: supportsLinear() ? easing : 'ease-out' };
}

let linearSupport: boolean | undefined;
function supportsLinear() {
	return linearSupport ??= typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)');
}

/** Svelte transitions on core timing: movement rides a spring, opacity a fade. Use them in place of svelte/transition's. */
export const fly = (node: Element, params: FlyParams & { spring?: SpringName } = {}) =>
	svelteFly(node, { ...spring(params.spring), ...params });
export const fade = (node: Element, params: FadeParams & { fade?: keyof typeof fades } = {}) =>
	svelteFade(node, { duration: fades[params.fade ?? 'calm'], ...params });
export const flip = (node: Element, fromTo: { from: DOMRect; to: DOMRect }, params: FlipParams & { spring?: SpringName } = {}) =>
	svelteFlip(node, fromTo, { ...spring(params.spring), ...params });

// Mid-morph, the computed radius is the scale-corrected one; the drawn radius is kept here instead.
const drawnRadius = new WeakMap<Element, number>();

export function measure(element: Element, within?: DOMRect): Box {
	const rect = element.getBoundingClientRect();
	const moving = element.getAnimations().some(animation => animation.playState === 'running');
	return { x: rect.left - (within?.left ?? 0), y: rect.top - (within?.top ?? 0), width: rect.width, height: rect.height,
		radius: (moving ? drawnRadius.get(element) : undefined) ?? (parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0) };
}

/**
 * Keyed morph: call with the element's old box after the DOM has changed, and it is drawn moving from there to
 * where it is now. Under reduced motion it fades in instead. Interrupting is safe: measure first, so the next
 * morph starts from where the shape was drawn mid-flight.
 */
export function morphFrom(element: HTMLElement, from: Box, name: SpringName = 'settle') {
	if (reducedMotion()) return element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMorph.duration, easing: 'ease-out' });
	for (const running of element.getAnimations()) running.cancel();
	const to = measure(element);
	const { duration, frames } = morphKeyframes(from, to, name);
	const animation = element.animate(frames, { duration, easing: 'linear' });
	drawnRadius.set(element, to.radius ?? 0);
	return animation;
}

/** Fades for the parts of a morph that exist in only one of its two states. */
export function morphCrossfade(name: SpringName = 'settle') {
	return crossfadeTiming(springEase(name).duration);
}

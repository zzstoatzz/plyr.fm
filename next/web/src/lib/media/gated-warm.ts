import type { Track } from '@plyr/next-core/api';
import { createGatedWarmer, isGatedTrack } from '@plyr/next-core/gated-warm';
import { api } from '$lib/api';
import { auth } from '$lib/auth';

const warmer = createGatedWarmer({
	signedIn: () => !!auth.getAuth().agent,
	playback: id => api.playback(id),
	warm: async record => (await import('./gated-audio')).warmProtectedAudio(record)
});

let agent = auth.getAuth().agent;
auth.subscribe(() => {
	const next = auth.getAuth().agent;
	if (next !== agent) { agent = next; warmer.forget(); }
});

/** resolves a gated track before it is pressed; true when this account can play it, null when not gated or signed out */
export const warmTrack = (track: Track) => warmer.warm(track);
export { isGatedTrack };

/** Svelte action: warms a gated track's audio once its row comes into view or a pointer reaches it */
export function warmOnSight(node: Element, track: Track) {
	let current = track;
	if (!isGatedTrack(current)) return { update(next: Track) { current = next; } };
	const observer = new IntersectionObserver(entries => {
		if (entries.some(entry => entry.isIntersecting)) { void warmTrack(current); observer.disconnect(); }
	}, { rootMargin: '200px' });
	observer.observe(node);
	const near = () => void warmTrack(current);
	node.addEventListener('pointerenter', near);
	node.addEventListener('pointerdown', near);
	return {
		update(next: Track) { current = next; },
		destroy() { observer.disconnect(); node.removeEventListener('pointerenter', near); node.removeEventListener('pointerdown', near); }
	};
}
